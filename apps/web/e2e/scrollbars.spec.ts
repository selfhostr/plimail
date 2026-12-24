// Stray scrollbars: on the main screens at the sizes a desktop window takes, the page itself never scrolls and no
// area shows a horizontal bar or a bar nested inside another one. A bar that is legitimate (the mail list, the
// open message, a settings section) is allowed once per axis, and must be thin and themed.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { settingsPage } from './settingsPage.ts';

const outDir = join(import.meta.dirname, '..', 'test-results', 'scrollbars');
const NOW = new Date('2026-12-01T09:00:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';

const sizes = [
  { width: 1024, height: 700 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
] as const;

const WIDE_MAIL = `<!doctype html><html><body style="margin:0;font:14px sans-serif"><table width="1800" border="1"><tr><td>A very wide newsletter table</td></tr></table>${'<p>Line of text.</p>'.repeat(80)}</body></html>`;

/** Scrollbars on screen: the document's own, and every element that shows one. */
async function bars(
  page: Page,
): Promise<{ page: string[]; found: string[]; nested: string[]; plain: string[] }> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const pageBars: string[] = [];
    if (root.scrollWidth > root.clientWidth)
      pageBars.push(`html scrollWidth ${root.scrollWidth} > ${root.clientWidth}`);
    if (root.scrollHeight > root.clientHeight)
      pageBars.push(`html scrollHeight ${root.scrollHeight} > ${root.clientHeight}`);
    for (const el of [document.body, document.getElementById('root')])
      if (el && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1))
        pageBars.push(`${el.tagName.toLowerCase()}#${el.id} scrolls`);
    const name = (e: Element) =>
      `${e.tagName.toLowerCase()}${typeof e.className === 'string' && e.className ? `.${e.className.split(' ')[0]}` : ''}${e.getAttribute('aria-label') ? `[${e.getAttribute('aria-label')}]` : ''}`;
    const found: string[] = [];
    const nested: string[] = [];
    const plain: string[] = [];
    const shows = (e: HTMLElement, axis: 'x' | 'y') => {
      const cs = getComputedStyle(e);
      const o = axis === 'x' ? cs.overflowX : cs.overflowY;
      if (o !== 'auto' && o !== 'scroll') return false;
      return axis === 'x' ? e.scrollWidth > e.clientWidth + 1 : e.scrollHeight > e.clientHeight + 1;
    };
    for (const e of document.body.querySelectorAll<HTMLElement>('*')) {
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height || e.closest('[aria-hidden="true"]')) continue;
      for (const axis of ['x', 'y'] as const) {
        if (!shows(e, axis)) continue;
        const label = `${name(e)} (${axis})`;
        found.push(label);
        const cs = getComputedStyle(e);
        // Thin and themed (or hidden on purpose, as the week grid's): never the browser's default bar.
        if (cs.scrollbarWidth === 'auto' || (cs.scrollbarWidth === 'thin' && cs.scrollbarColor === 'auto'))
          plain.push(label);
        for (let p = e.parentElement; p; p = p.parentElement)
          if (shows(p, axis) && p !== document.body && p !== root) {
            nested.push(`${label} inside ${name(p)}`);
            break;
          }
      }
    }
    return { page: pageBars, found, nested, plain };
  });
}

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
}

const screens: {
  id: string;
  open: (p: Page) => Promise<void>;
}[] = [
  {
    id: 'mail-list',
    open: async (p) => {
      await p.goto('/mail');
      await expect(p.getByRole('region', { name: 'Liste des mails' })).toBeVisible();
    },
  },
  {
    id: 'reader-wide-mail',
    open: async (p) => {
      await p.route('**/api/mail/messages/*/render*', (r) =>
        r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: WIDE_MAIL }),
      );
      await p.goto(`/mail?m=${THREAD}`);
      await expect(p.getByTitle('Contenu du mail')).toBeVisible();
      await p.waitForTimeout(500);
    },
  },
  {
    id: 'calendar',
    open: async (p) => {
      await p.goto('/calendar');
      await expect(p.getByRole('heading', { level: 1 }).first()).toBeVisible();
    },
  },
  {
    id: 'settings-general',
    open: async (p) => {
      await p.goto('/settings/general');
      await expect(settingsPage(p, 'Général')).toBeVisible();
    },
  },
  {
    id: 'settings-accounts',
    open: async (p) => {
      await p.goto('/settings/accounts');
      await expect(settingsPage(p, 'Comptes')).toBeVisible();
    },
  },
  {
    id: 'compose',
    open: async (p) => {
      await p.goto('/mail');
      await p.getByRole('button', { name: 'Écrire' }).click();
      await expect(p.getByRole('region', { name: 'Nouveau message' })).toBeVisible();
    },
  },
];

for (const size of sizes) {
  for (const screen of screens) {
    test(`no stray scrollbar: ${screen.id} at ${size.width}x${size.height}`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.clock.setFixedTime(NOW);
      await screen.open(page);
      await settle(page);
      mkdirSync(outDir, { recursive: true });
      await page.screenshot({ path: join(outDir, `${screen.id}-${size.width}.png`) });
      const b = await bars(page);
      console.log(`[bars] ${screen.id} ${size.width}: ${JSON.stringify(b)}`);
      expect(b.page, 'the page itself scrolls').toEqual([]);
      // The body's frame is as tall as its mail: no vertical bar of its own beside the pane's.
      const frame = page.getByTitle('Contenu du mail');
      if (await frame.count()) {
        const inner = await frame.evaluate((f) => {
          const d = (f as HTMLIFrameElement).contentDocument?.documentElement;
          return d ? d.scrollHeight - d.clientHeight : 0;
        });
        expect(inner, 'the body frame scrolls inside itself').toBeLessThanOrEqual(1);
      }
      expect(b.nested, 'a bar inside another bar').toEqual([]);
      expect(
        b.found.filter((f) => f.endsWith('(x)')),
        'a horizontal bar',
      ).toEqual([]);
      expect(b.plain, 'a bar that is neither thin nor themed').toEqual([]);
    });
  }
}
