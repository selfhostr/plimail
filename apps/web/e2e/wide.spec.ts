// Every screen at 1280×800 and 2560×1440 (plus 1440×900 and 1920×1080 for the screenshots): full width, no
// horizontal overflow, nothing cut off. The app is desktop only, so these are the sizes it has to hold.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'wide');
const NOW = new Date('2026-12-01T09:00:00+01:00');

const sizes = [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 },
] as const;
/** The two sizes the assertions run at; the others only produce screenshots. */
const asserted = new Set([1280, 2560]);

const screens = [
  { id: 'mail', path: '/mail', ready: (p: Page) => p.getByRole('region', { name: 'Liste des mails' }) },
  { id: 'calendar', path: '/calendar', ready: (p: Page) => p.getByRole('heading', { level: 1 }).first() },
  { id: 'contacts', path: '/contacts', ready: (p: Page) => p.getByRole('heading', { level: 1 }).first() },
  { id: 'tasks', path: '/tasks', ready: (p: Page) => p.getByRole('heading', { level: 1 }).first() },
  ...(
    [
      'general',
      'accounts',
      'signatures',
      'rules',
      'notifications',
      'calendar',
      'contacts',
      'security',
      'advanced',
    ] as const
  ).map((s) => ({
    id: `settings-${s}`,
    path: `/settings/${s}`,
    ready: (p: Page) => p.getByRole('heading', { level: 1 }),
  })),
];

/** Offenders found in the page: horizontal scroll, content past the viewport, labels clipped without an ellipsis. */
async function problems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth)
      out.push(`page scrolls: ${root.scrollWidth} > ${root.clientWidth}`);
    const name = (e: Element) =>
      `${e.tagName.toLowerCase()}${e.className && typeof e.className === 'string' ? `.${e.className.split(' ')[0]}` : ''} "${(e.textContent ?? '').trim().slice(0, 30)}"`;
    for (const e of document.body.querySelectorAll('*')) {
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
      if (
        e.closest('iframe, svg, [aria-hidden="true"], [data-allow-clip]') ||
        e.matches('[class*="sr-only"]')
      )
        continue;
      if (r.right > root.clientWidth + 1 && !e.closest('[style*="translate"]')) {
        out.push(`past the right edge: ${name(e)} right=${Math.round(r.right)}`);
      }
      const clipsX = cs.overflowX !== 'visible' && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll';
      const label = e.matches(
        'button, a, h1, h2, h3, label, th, [role=tab], [role=menuitem], [role=radio], summary',
      );
      if (clipsX && label && e.scrollWidth > e.clientWidth + 1 && cs.textOverflow !== 'ellipsis') {
        out.push(`clipped: ${name(e)} ${e.scrollWidth} > ${e.clientWidth}`);
      }
      if (label && cs.textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth + 1) {
        out.push(`ellipsized label: ${name(e)} ${e.scrollWidth} > ${e.clientWidth}`);
      }
    }
    return [...new Set(out)].slice(0, 20);
  });
}

for (const size of sizes) {
  for (const screen of screens) {
    test(`${screen.id} at ${size.width}×${size.height}`, async ({ page }) => {
      mkdirSync(outDir, { recursive: true });
      await page.setViewportSize(size);
      await page.addInitScript(() => localStorage.setItem('plimail.theme', 'light'));
      await page.clock.setFixedTime(NOW);
      await page.goto(screen.path);
      await page.evaluate(() => document.fonts.ready);
      await expect(screen.ready(page)).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('status', { name: 'Chargement…' })).toHaveCount(0);
      await page.screenshot({ path: join(outDir, `${screen.id}-${size.width}.png`) });
      if (asserted.has(size.width)) expect(await problems(page)).toEqual([]);
    });
  }
}
