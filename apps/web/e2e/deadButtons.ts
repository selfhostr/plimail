// Clicks every interactive element of a screen, one at a time from a fresh page, and records what the click
// did: a navigation, a request, a dialog, a change in the page. An element whose click does none of these is
// a dead button. Shared by dead-buttons.spec.ts (on the MSW fixtures) and the audit of the live demo.
import type { Page } from '@playwright/test';

export type Screen = {
  name: string;
  url: string;
  /** Brings the page into the state the screen is about: a message open, a menu shown. */
  prepare?: (page: Page) => Promise<void>;
  /** CSS selector of the part whose elements are clicked; the whole page if absent. */
  scope?: string;
  /** At most this many elements of one kind (the rows of a list) are clicked; all of them if absent. */
  sample?: number;
  /** Elements inside these selectors are left out (they belong to another screen of the audit). */
  exclude?: string[];
  /**
   * Elements matching these selectors show only when they have the focus (a drag handle for the keyboard):
   * they are focused and pressed with Enter, the way they are used, instead of clicked.
   */
  keyboard?: string[];
};

export type Effect =
  | 'close'
  | 'navigation'
  | 'request'
  | 'dom'
  | 'focus'
  | 'popup'
  | 'download'
  | 'clipboard'
  | 'print'
  | 'scroll';

export type Probe = {
  screen: string;
  key: string;
  label: string;
  role: string;
  disabled: boolean;
  /** For a disabled element: the explanation a pointer or keyboard user gets (title or tooltip). */
  hint: string;
  /** Already the current page or the selected choice: clicking it again rightly changes nothing. */
  current: boolean;
  effects: Effect[];
  requests: string[];
  failed: string[];
  errors: string[];
  url: string;
  /** The click itself failed (covered, detached, timed out). */
  clickError: string;
  /** The navigation landed on a "coming soon" placeholder. */
  placeholder: boolean;
};

export type Options = {
  /** A navigation that lands on a page with this text reached a placeholder, not a screen. */
  placeholderText?: RegExp;
  /** On a live server reads also come from polling: then only writes and page loads count as requests. */
  writesOnly?: boolean;
};

type Candidate = {
  key: string;
  label: string;
  role: string;
  disabled: boolean;
  hint: string;
  current: boolean;
  /** The element's place in the markup: rows of one list share it. */
  sig: string;
};

const SELECTOR = [
  'button',
  'a[href]',
  'summary',
  'select',
  'input[type="checkbox"]',
  'input[type="radio"]',
  '[role="button"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
  '[role="tab"]',
  '[role="option"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="gridcell"][tabindex]',
  '[role="row"][tabindex]',
].join(',');

/** Runs in the page: tags the candidates with `data-db-key` and describes them. */
function collect(args: { selector: string; scope?: string; exclude: string[] }): Candidate[] {
  const roots = args.scope ? [...document.querySelectorAll(args.scope)] : [document.body];
  const excluded = (el: Element) => args.exclude.some((sel) => el.closest(sel));
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (el.closest('[aria-hidden="true"], [inert]')) return false;
    const st = getComputedStyle(el);
    // Opacity is left out: buttons shown on hover (a row's star) are clicked too.
    return st.visibility !== 'hidden' && st.display !== 'none';
  };
  const textField = (el: Element) =>
    el.matches(
      'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, [contenteditable="true"]',
    );
  const found = new Set<Element>();
  for (const root of roots) {
    for (const el of root.querySelectorAll(args.selector)) found.add(el);
    // Anything else that looks clickable: the outermost element with a pointer cursor.
    for (const el of root.querySelectorAll('*')) {
      if (getComputedStyle(el).cursor !== 'pointer') continue;
      const parent = el.parentElement;
      if (parent && getComputedStyle(parent).cursor === 'pointer') continue;
      if (el.closest(args.selector)) continue;
      if (el.querySelector(args.selector)) continue;
      if (el.tagName === 'LABEL' || el.closest('label')) continue;
      found.add(el);
    }
  }
  const name = (el: Element): string => {
    const aria = el.getAttribute('aria-label');
    if (aria) return aria.trim();
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const text = by
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim();
      if (text) return text;
    }
    // What is hidden from a screen reader is not in the name: the extension on a file's icon goes once its first page
    // is drawn, and the button would not be found again under its first name.
    if (el.querySelector('[aria-hidden="true"]')) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const parts: string[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (parent?.checkVisibility() && !parent.closest('[aria-hidden="true"]'))
          parts.push(node.textContent ?? '');
      }
      const said = parts.join(' ').replace(/\s+/g, ' ').trim();
      if (said) return said.slice(0, 80);
    }
    // biome-ignore lint/performance/useDomNodeTextContent: the name a user reads is the rendered text, without hidden parts
    const text = (el as HTMLElement).innerText?.replace(/\s+/g, ' ').trim();
    if (text) return text.slice(0, 80);
    const title = el.getAttribute('title') ?? el.querySelector('title')?.textContent ?? '';
    if (title) return title.trim();
    if (el.id) {
      const label = document.querySelector(`label[for="${el.id}"]`)?.textContent?.trim();
      if (label) return label;
    }
    return el.closest('label')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  };
  for (const el of document.querySelectorAll('[data-db-key]')) el.removeAttribute('data-db-key');
  const seen = new Map<string, number>();
  const out: Candidate[] = [];
  for (const el of found) {
    if (excluded(el) || !visible(el) || textField(el)) continue;
    if (el.closest('[role="tooltip"]')) continue;
    // A link or button around another candidate: the inner one is what the user aims at.
    const role = el.getAttribute('role') ?? el.tagName.toLowerCase();
    const label = name(el);
    const base = `${role}|${label}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const key = `${base}|${n}`;
    el.setAttribute('data-db-key', key);
    const disabled =
      (el as HTMLButtonElement).disabled === true ||
      el.getAttribute('aria-disabled') === 'true' ||
      el.hasAttribute('data-disabled');
    const describedBy = el.getAttribute('aria-describedby');
    const hint =
      el.getAttribute('title') ??
      el.closest('[title]')?.getAttribute('title') ??
      (describedBy ? (document.getElementById(describedBy)?.textContent ?? '') : '');
    const current =
      el.hasAttribute('aria-current') ||
      el.getAttribute('aria-selected') === 'true' ||
      (el.getAttribute('aria-checked') === 'true' && /radio/.test(role)) ||
      ((el as HTMLInputElement).type === 'radio' && (el as HTMLInputElement).checked) ||
      el.hasAttribute('data-selected') ||
      el.hasAttribute('data-current') ||
      // The (i) opens on hover, so the pointer has already shown what the click then pins.
      el.hasAttribute('data-infotip') ||
      // A link to another site opens a tab of its own: the popup is the effect, and a noopener one is not always reported.
      el.matches('a[target="_blank"][href^="https://"]') ||
      el.getAttribute('data-active') === 'true';
    let sig = role;
    for (let x: Element | null = el, i = 0; x && i < 4; x = x.parentElement, i++)
      sig += `>${x.tagName}.${x.className}`;
    // A disabled element that says "Bientôt" in its own text explains itself.
    const said = /bientôt/i.test(label) ? label : '';
    out.push({ key, label, role, disabled, hint: hint.trim() || said, current, sig });
  }
  return out;
}

/** Runs in the page: the visible state, without what a pointer passing over it changes. */
function snapshot(skipOverlay = false): string {
  const transient = /^data-(hovered|pressed|focused|focus-visible|focus-within|db-key|hover|trigger)$/;
  const overlayMarks =
    /^(aria-hidden|inert|aria-expanded|aria-controls|aria-owns|data-expanded|data-react-aria-.*)$/;
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent?.trim();
      if (text) parts.push(text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (el.getAttribute('role') === 'tooltip' || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return;
    // The menu or dialog being audited: its closing after a choice is not, by itself, an effect.
    if (skipOverlay && el.hasAttribute('data-db-overlay')) return;
    // React Aria's focus-scope sentinels come and go with every overlay.
    if (el.hasAttribute('data-focus-scope-start') || el.hasAttribute('data-focus-scope-end')) return;
    const attrs = [...el.attributes]
      .filter((a) => !transient.test(a.name))
      // What an overlay sets on the page while it is open (scroll lock, hidden siblings, expanded trigger).
      .filter((a) => !skipOverlay || !overlayMarks.test(a.name))
      .filter(
        (a) =>
          !skipOverlay || a.name !== 'style' || (el !== document.body && el !== document.documentElement),
      )
      .map((a) => `${a.name}=${a.value}`)
      .sort()
      .join(' ');
    let extra = '';
    if (el instanceof HTMLInputElement) extra = ` value=${el.value} checked=${el.checked}`;
    if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) extra = ` value=${el.value}`;
    if (el instanceof HTMLDetailsElement) extra = ` open=${el.open}`;
    if (el instanceof HTMLDialogElement) extra = ` open=${el.open}`;
    parts.push(`<${el.tagName} ${attrs}${extra}>`);
    for (const child of el.childNodes) walk(child);
    parts.push('>');
  };
  walk(document.documentElement);
  return parts.join('\n');
}

function scrolls(): string {
  const out: string[] = [`w:${window.scrollX},${window.scrollY}`];
  for (const el of document.querySelectorAll('*')) {
    if (el.scrollTop || el.scrollLeft)
      out.push(`${el.tagName}.${el.className}:${el.scrollTop},${el.scrollLeft}`);
  }
  return out.join('|');
}

async function settle(page: Page, max = 2500) {
  let last = await page.evaluate(snapshot, false).catch(() => '');
  const end = Date.now() + max;
  while (Date.now() < end) {
    await page.waitForTimeout(150);
    const next = await page.evaluate(snapshot, false).catch(() => '');
    if (next === last) return;
    last = next;
  }
}

function where(url: string): string {
  const u = new URL(url);
  return `${u.pathname}${u.search}${u.hash}`;
}

type Stored = { local: [string, string][]; session: [string, string][] };

/** Runs in the page: what is in the browser's storage. */
function readStorage(): Stored {
  return { local: Object.entries(localStorage), session: Object.entries(sessionStorage) };
}

/** Runs in the page: puts the storage back as it was read. */
function writeStorage(stored: Stored) {
  localStorage.clear();
  for (const [k, v] of stored.local) localStorage.setItem(k, v);
  sessionStorage.clear();
  for (const [k, v] of stored.session) sessionStorage.setItem(k, v);
}

/**
 * Loads the screen. With `stored`, the browser's storage is first put back as it was: what an earlier click
 * kept there (an account folded in the left column) would otherwise outlive the reload and hide elements.
 */
async function open(page: Page, screen: Screen, base: string, stored?: Stored) {
  if (stored) await page.evaluate(writeStorage, stored).catch(() => {});
  await page.goto(new URL(screen.url, base).href);
  if (screen.scope && !screen.prepare) {
    await page
      .locator(screen.scope)
      .first()
      .waitFor({ timeout: 10_000 })
      .catch(() => {});
  }
  await page
    .locator('[role="status"][aria-label="Chargement…"]')
    .first()
    .waitFor({ state: 'detached', timeout: 5000 })
    .catch(() => {});
  await settle(page);
  if (screen.prepare) {
    await screen.prepare(page);
    await settle(page);
  }
}

export async function candidates(page: Page, screen: Screen): Promise<Candidate[]> {
  return page.evaluate(collect, { selector: SELECTOR, scope: screen.scope, exclude: screen.exclude ?? [] });
}

/** Opens the screen, then for each element: a fresh copy of the screen, one click, what changed. */
export async function probeScreen(
  page: Page,
  screen: Screen,
  base: string,
  options: Options & { skip?: (c: Candidate) => boolean } = {},
): Promise<Probe[]> {
  await open(page, screen, base);
  const stored = await page.evaluate(readStorage);
  const list = await candidates(page, screen);
  const probes: Probe[] = [];
  const kinds = new Map<string, number>();
  for (const c of list) {
    if (options.skip?.(c)) continue;
    const n = kinds.get(c.sig) ?? 0;
    kinds.set(c.sig, n + 1);
    if (screen.sample !== undefined && n >= screen.sample) continue;
    const probe: Probe = {
      ...emptyProbe(screen.name, c.key, c.label, c.role),
      disabled: c.disabled,
      hint: c.hint,
      current: c.current,
    };
    probes.push(probe);
    if (c.disabled) {
      if (!c.hint) {
        // A tooltip may still explain it on hover.
        await open(page, screen, base, stored);
        await candidates(page, screen);
        const el = page.locator(`[data-db-key="${cssEscape(c.key)}"]`);
        await el.hover({ force: true, timeout: 2000 }).catch(() => {});
        const tip = page.getByRole('tooltip');
        probe.hint = (await tip
          .first()
          .textContent({ timeout: 2500 })
          .catch(() => '')) as string;
      }
      continue;
    }
    await open(page, screen, base, stored);
    let again = await candidates(page, screen);
    for (let i = 0; i < 15 && !again.some((x) => x.key === c.key); i++) {
      await page.waitForTimeout(300);
      again = await candidates(page, screen);
    }
    if (!again.some((x) => x.key === c.key)) {
      probe.clickError = 'introuvable après rechargement';
      continue;
    }
    const el = page.locator(`[data-db-key="${cssEscape(c.key)}"]`);
    // Hover first and let what hovering shows (tooltips, previews) appear before the reference snapshot.
    await el.hover({ timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(150);
    const byKeyboard =
      !!screen.keyboard?.length &&
      (await el.evaluate((x, sels) => sels.some((sel) => x.matches(sel)), screen.keyboard));
    // A native list opens outside the page: choosing another option is what the user does with it.
    const act = byKeyboard
      ? async () => {
          await el.focus({ timeout: 2000 });
          await page.keyboard.press('Enter');
        }
      : c.role === 'select'
        ? async () => {
            const other = await el.evaluate(
              (x) => [...(x as HTMLSelectElement).options].find((o) => !o.selected && !o.disabled)?.value,
            );
            if (other !== undefined) await el.selectOption(other);
            // A list of one: its only choice is already made.
            else probe.current = true;
          }
        : () =>
            el.click({ timeout: 3000 }).catch(async () => {
              // A button laid behind content (a day cell's empty part) is reached where nothing covers it.
              const box = await el.boundingBox();
              if (!box) throw new Error('no box');
              await el.click({ timeout: 3000, position: { x: box.width - 3, y: box.height - 3 } });
            });
    await measure(page, screen, probe, act, options);
  }
  return probes;
}

/** Opens the screen afresh for each key and records what pressing it did. */
export async function probeKeys(
  page: Page,
  screen: Screen,
  base: string,
  keys: readonly { key: string; label: string; before?: readonly string[] }[],
  options: Options = {},
): Promise<Probe[]> {
  const probes: Probe[] = [];
  for (const k of keys) {
    const probe = emptyProbe(screen.name, `key|${k.key}`, k.label, 'raccourci');
    probes.push(probe);
    await open(page, screen, base);
    for (const b of k.before ?? []) await page.keyboard.press(b);
    if (k.before) await settle(page);
    await measure(page, { ...screen, scope: undefined }, probe, () => page.keyboard.press(k.key), options);
  }
  return probes;
}

export function emptyProbe(screen: string, key: string, label: string, role: string): Probe {
  return {
    screen,
    key,
    label,
    role,
    disabled: false,
    hint: '',
    current: false,
    effects: [],
    requests: [],
    failed: [],
    errors: [],
    url: '',
    clickError: '',
    placeholder: false,
  };
}

/** Runs `action` and records on `probe` what it changed in the page.*/
async function measure(
  page: Page,
  screen: Screen,
  probe: Probe,
  action: () => Promise<unknown>,
  opts: Options = {},
) {
  const inOverlay = await page.evaluate((scope) => {
    const el = scope ? document.querySelector(scope) : null;
    let top = el;
    while (top?.parentElement && top.parentElement !== document.body) top = top.parentElement;
    if (!top || top.id === 'root') return false;
    top.setAttribute('data-db-overlay', '');
    return true;
  }, screen.scope ?? null);
  const before = await page.evaluate(snapshot, false);
  const beforeBare = await page.evaluate(snapshot, true);
  const scrollBefore = await page.evaluate(scrolls);
  const urlBefore = where(page.url());
  const focusBefore = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 200) ?? '');
  const onRequest = (r: import('@playwright/test').Request) => {
    const u = new URL(r.url());
    if (opts.writesOnly && r.method() === 'GET' && !r.isNavigationRequest()) return;
    if (u.pathname.startsWith('/api/') || r.isNavigationRequest())
      probe.requests.push(`${r.method()} ${u.pathname}`);
  };
  const onResponse = (r: import('@playwright/test').Response) => {
    const u = new URL(r.url());
    // A sender without a favicon answers 404 by design; the row shows the initial instead.
    if (u.pathname.startsWith('/api/sender-favicons/')) return;
    if (r.status() >= 400 && u.pathname.startsWith('/api/'))
      probe.failed.push(`${r.status()} ${r.request().method()} ${u.pathname}`);
  };
  const onConsole = (m: import('@playwright/test').ConsoleMessage) => {
    // A failed request is already in `failed` (or deliberately left out), with its path.
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      probe.errors.push(m.text().slice(0, 160));
  };
  const onPageError = (e: Error) => probe.errors.push(e.message.slice(0, 160));
  let popup = false;
  let download = false;
  const onPopup = () => {
    popup = true;
  };
  const onDownload = () => {
    download = true;
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('popup', onPopup);
  page.on('download', onDownload);
  await page.evaluate(() => {
    const w = window as unknown as { __dbClip: number; __dbPrint: number };
    w.__dbClip = 0;
    w.__dbPrint = 0;
  });
  try {
    await action();
  } catch (e) {
    probe.clickError = (e as Error).message.split('\n')[0]?.slice(0, 120) ?? 'échec';
  }
  await page.waitForTimeout(500);
  await settle(page, 2000);
  page.off('request', onRequest);
  page.off('response', onResponse);
  page.off('console', onConsole);
  page.off('pageerror', onPageError);
  page.off('popup', onPopup);
  page.off('download', onDownload);
  const urlAfter = where(page.url());
  probe.url = urlAfter;
  if (urlAfter !== urlBefore) probe.effects.push('navigation');
  if (probe.requests.length) probe.effects.push('request');
  if (popup) probe.effects.push('popup');
  if (download) probe.effects.push('download');
  const after = await page.evaluate(snapshot, false).catch(() => before);
  const overlayGone =
    inOverlay && (await page.evaluate(() => !document.querySelector('[data-db-overlay]')).catch(() => false));
  const afterBare = await page.evaluate(snapshot, true).catch(() => beforeBare);
  if (overlayGone ? afterBare !== beforeBare : after !== before) probe.effects.push('dom');
  // Closing is what a dialog's own button is for; for a menu item it only comes with the choice.
  if (overlayGone && !/^(menuitem|menuitemradio|menuitemcheckbox|option)$/.test(probe.role)) {
    probe.effects.push('close');
  }
  const focusAfter = await page
    .evaluate(
      ({ inOverlay, key }) => {
        const a = document.activeElement;
        // The element clicked takes the focus itself: that is not an effect.
        if (!a || a === document.body || a.getAttribute('data-db-key') === key) return '';
        if (!inOverlay) return a.outerHTML.slice(0, 200);
        // Focus that only comes back to a trigger is not an effect; focus sent to a field or a new layer is.
        const meaningful =
          a.matches(
            'input, textarea, select, [contenteditable="true"], main, [role="grid"], [role="dialog"]',
          ) || !!a.closest('[role="dialog"], [role="alertdialog"]');
        return meaningful && !a.closest('[data-db-overlay]') ? a.outerHTML.slice(0, 200) : '';
      },
      { inOverlay, key: probe.key },
    )
    .catch(() => '');
  if (focusAfter && focusAfter !== focusBefore) probe.effects.push('focus');
  const clip = await page
    .evaluate(() => (window as unknown as { __dbClip?: number }).__dbClip ?? 0)
    .catch(() => 0);
  if (clip) probe.effects.push('clipboard');
  const printed = await page
    .evaluate(() => (window as unknown as { __dbPrint?: number }).__dbPrint ?? 0)
    .catch(() => 0);
  if (printed) probe.effects.push('print');
  if ((await page.evaluate(scrolls).catch(() => scrollBefore)) !== scrollBefore) probe.effects.push('scroll');
  if (opts.placeholderText && probe.effects.includes('navigation')) {
    probe.placeholder = await page
      .getByText(opts.placeholderText)
      .first()
      .isVisible()
      .catch(() => false);
  }
}

function cssEscape(value: string): string {
  return value.replace(/["\\]/g, '\\$&');
}

/** Counts clipboard writes and print dialogs, which leave no other trace in the page. */
export const spies = () => {
  const w = window as unknown as { __dbClip: number; __dbPrint: number };
  w.__dbClip = 0;
  w.__dbPrint = 0;
  // The print dialog would block the page; counting the call is enough.
  window.print = () => {
    w.__dbPrint += 1;
  };
  const clip = navigator.clipboard;
  if (clip) {
    const write = clip.writeText?.bind(clip);
    clip.writeText = async (text: string) => {
      w.__dbClip += 1;
      return write ? write(text).catch(() => {}) : undefined;
    };
  }
};

export type Verdict =
  | 'ok'
  | 'mort'
  | 'erreur'
  | 'placeholder'
  | 'clic impossible'
  | 'désactivé sans explication'
  | 'désactivé'
  | 'courant';

export function verdict(p: Probe): Verdict {
  if (p.clickError && !p.effects.length && !p.disabled) return 'clic impossible';
  if (p.disabled) return p.hint ? 'désactivé' : 'désactivé sans explication';
  if (p.errors.length || p.failed.length) return 'erreur';
  if (p.placeholder) return 'placeholder';
  if (p.effects.length) return 'ok';
  if (p.current) return 'courant';
  return 'mort';
}
