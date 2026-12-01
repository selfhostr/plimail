import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

/** What one screen of the tour left behind. */
export type ScreenResult = {
  screen: string;
  status: 'ok' | 'warn' | 'fail' | 'error';
  /** `/api` answers of 500 and above: always a failure. */
  api5xx: string[];
  /** `/api` answers of 400 to 499 that no `Expected` entry explains: a warning. */
  api4xx: string[];
  /** Error answers an `Expected` entry explains (V1.1-empty, removed features, the old backend's own codes). */
  explained: string[];
  /** Uncaught exceptions of the page. */
  pageErrors: string[];
  /** `console.error` lines (the browser's own "Failed to load resource" lines are left out). */
  consoleErrors: string[];
  /** Error screens and error toasts that were visible. */
  errorUi: string[];
  /** The step itself failed (a button or a text never showed up). */
  error?: string;
  screenshot?: string;
};

/** An `/api` answer seen while a screen was open. */
export type ApiCall = {
  method: string;
  url: string;
  status: number /** Start of an error body. */;
  detail?: string;
};

/**
 * An error answer that is wanted: `route` is `METHOD /api/path`, matched as a prefix of the call's method
 * and path, `why` says where it is written down (a spec anchor, usually).
 */
export type Expected = { status: number; route: string; why: string };

/** The texts that mean the app shows an error screen instead of what was asked. */
export const ERROR_SCREENS = ['Plimail hit an error and stopped', 'Plimail has been updated'];

/**
 * The verdict for one screen: `fail` on an unexplained 5xx, an uncaught exception, a visible error screen
 * or toast, or a step that broke; `warn` when there was only an unexplained 4xx or a console error; `ok`
 * otherwise. Error answers matched by `expected` (same status, route prefix) are listed apart.
 */
export function verdict(
  r: Pick<ScreenResult, 'pageErrors' | 'consoleErrors' | 'errorUi' | 'error'>,
  calls: ApiCall[],
  expected: Expected[] = [],
): Pick<ScreenResult, 'status' | 'api4xx' | 'api5xx' | 'explained'> {
  const route = (c: ApiCall) => `${c.method} ${new URL(c.url).pathname}`;
  const line = (c: ApiCall) => `${c.status} ${route(c)}${c.detail ? ` ${c.detail}` : ''}`;
  const errors = calls.filter((c) => c.status >= 400);
  const why = (c: ApiCall) =>
    expected.find((e) => e.status === c.status && route(c).startsWith(e.route))?.why;
  const unexplained = errors.filter((c) => why(c) === undefined);
  const api5xx = unexplained.filter((c) => c.status >= 500).map(line);
  const api4xx = unexplained.filter((c) => c.status < 500).map(line);
  const explained = [
    ...new Set(errors.filter((c) => why(c) !== undefined).map((c) => `${line(c)} (${why(c)})`)),
  ];
  const failed =
    api5xx.length > 0 || r.pageErrors.length > 0 || r.errorUi.length > 0 || r.error !== undefined;
  const warned = api4xx.length > 0 || r.consoleErrors.length > 0;
  return { status: failed ? 'fail' : warned ? 'warn' : 'ok', api4xx, api5xx, explained };
}

/** Records the `/api` traffic, exceptions and console errors of a page, screen by screen. */
export class ScreenRecorder {
  readonly results: ScreenResult[] = [];
  private calls: ApiCall[] = [];
  private pageErrors: string[] = [];
  private consoleErrors: string[] = [];

  private readonly page: Page;
  private readonly outDir: string;
  private readonly expected: Expected[];

  constructor(page: Page, outDir: string, expected: Expected[] = []) {
    this.page = page;
    this.outDir = outDir;
    this.expected = expected;
    fs.mkdirSync(outDir, { recursive: true });
    page.on('response', (res) => {
      if (!/\/api\//.test(res.url())) return;
      const call: ApiCall = { method: res.request().method(), url: res.url(), status: res.status() };
      this.calls.push(call);
      if (call.status >= 400) {
        res.text().then(
          (t) => {
            call.detail = t.replace(/\s+/g, ' ').slice(0, 160);
          },
          () => {},
        );
      }
    });
    page.on('pageerror', (err) =>
      this.pageErrors.push(err.stack?.split('\n').slice(0, 3).join(' | ') ?? String(err)),
    );
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
        this.consoleErrors.push(msg.text().slice(0, 300));
      }
    });
  }

  /**
   * Runs one screen: `open` gets there, then the page settles, the screen is captured and judged. A
   * screen that fails does not stop the tour; `opts.expected` adds the error answers this screen causes
   * on purpose to the tour's own list.
   */
  async screen(name: string, open: () => Promise<void>, opts: { expected?: Expected[] } = {}): Promise<void> {
    this.calls = [];
    this.pageErrors = [];
    this.consoleErrors = [];
    let error: string | undefined;
    try {
      await open();
    } catch (e) {
      error = (e as Error).message.split('\n').slice(0, 4).join(' ');
    }
    if (error) {
      // A menu or dialog left open would block the next screen.
      // Not every menu closes on Escape: a click on a blank strip of the sidebar does.
      await this.page.keyboard.press('Escape').catch(() => {});
      await this.page.mouse.click(2, 700).catch(() => {});
    }
    await this.page.waitForTimeout(1200);
    const errorUi = await this.visibleErrors();
    const file = `${String(this.results.length + 1).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`;
    let screenshot: string | undefined;
    try {
      await this.page.screenshot({ path: path.join(this.outDir, file) });
      screenshot = file;
    } catch {
      // A page that closed or crashed has no screenshot; the result says why.
    }
    const partial = { pageErrors: this.pageErrors, consoleErrors: this.consoleErrors, errorUi, error };
    this.results.push({
      screen: name,
      ...partial,
      ...verdict(partial, this.calls, [...this.expected, ...(opts.expected ?? [])]),
      screenshot,
    });
  }

  /** Error screens, and the toasts drawn with the error icon. */
  private async visibleErrors(): Promise<string[]> {
    const found: string[] = [];
    for (const text of ERROR_SCREENS) {
      if (
        await this.page
          .getByText(text)
          .first()
          .isVisible()
          .catch(() => false)
      )
        found.push(text);
    }
    const toasts = await this.page
      .locator('.toast-enter, .toast-enter-mobile')
      .evaluateAll((nodes) =>
        nodes
          .filter(
            (n) =>
              (n.querySelector('div') as { style: { color: string } } | null)?.style.color === 'var(--red)',
          )
          .map((n) => (n.textContent ?? '').trim().slice(0, 200)),
      )
      .catch(() => [] as string[]);
    for (const t of toasts) found.push(`error toast: ${t}`);
    return found;
  }

  /** Writes `report.json` and `report.md` (a table screen / status / cause) next to the screenshots. */
  write(): void {
    fs.writeFileSync(path.join(this.outDir, 'report.json'), `${JSON.stringify(this.results, null, 2)}\n`);
    fs.writeFileSync(path.join(this.outDir, 'report.md'), toMarkdown(this.results));
  }
}

/** One row per screen; the cause column holds whatever made it `warn` or `fail`. */
export function toMarkdown(results: ScreenResult[]): string {
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const rows = results.map((r) => {
    const cause = [
      r.error && `step: ${r.error}`,
      ...r.api5xx,
      ...r.pageErrors.map((e) => `exception: ${e}`),
      ...r.errorUi,
      ...r.api4xx,
      ...r.consoleErrors.map((e) => `console: ${e}`),
    ].filter(Boolean) as string[];
    if (r.explained.length) cause.push(`explained: ${r.explained.join('; ')}`);
    return `| ${cell(r.screen)} | ${r.status} | ${cell(cause.join('; '))} | ${r.screenshot ?? ''} |`;
  });
  const count = (s: ScreenResult['status']) => results.filter((r) => r.status === s).length;
  return [
    `# Screen tour: ${count('ok')} ok, ${count('warn')} warn, ${count('fail')} fail`,
    '',
    '| Screen | Status | Cause | Screenshot |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}
