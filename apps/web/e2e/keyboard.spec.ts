// The keyboard alone, at 1440×900: the shortcuts move between the four apps and open the help for the screen,
// and Tab walks each screen in reading order with a focus ring that can be seen at every stop.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'keyboard');
const NOW = new Date('2026-11-30T12:00:00+01:00');

async function open(page: Page, path: string) {
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('main')).toBeVisible();
}

type Stop = { label: string; ring: boolean; inView: boolean; top: number; left: number };

/** Presses Tab `count` times and describes where the focus lands each time. */
async function walk(page: Page, count: number): Promise<Stop[]> {
  const stops: Stop[] = [];
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < count; i++) {
    await page.keyboard.press('Tab');
    // Past the last stop the focus leaves the page.
    if (await page.evaluate(() => document.activeElement === document.body)) break;
    stops.push(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const outline = cs.outlineStyle !== 'none' && Number.parseFloat(cs.outlineWidth) > 0;
        // A field inside a styled box (the search field) shows its ring on the box: look three levels up.
        let shadow = false;
        for (let n: HTMLElement | null = el, d = 0; n && d < 4; n = n.parentElement, d++) {
          const c = getComputedStyle(n);
          if (
            c.boxShadow !== 'none' ||
            (d > 0 && c.outlineStyle !== 'none' && Number.parseFloat(c.outlineWidth) > 0)
          )
            shadow = true;
        }
        // A field draws its own border, a row its background: the ring may be any of the three.
        const border = el.matches('input, select, textarea') && cs.borderStyle !== 'none';
        return {
          label: `${el.tagName.toLowerCase()} ${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)}`,
          ring: outline || shadow || border,
          inView:
            r.width > 0 &&
            r.height > 0 &&
            r.bottom > 0 &&
            r.right > 0 &&
            r.top < innerHeight &&
            r.left < innerWidth,
          top: Math.round(r.top),
          left: Math.round(r.left),
        };
      }),
    );
  }
  return stops;
}

for (const path of ['/mail', '/calendar', '/contacts', '/tasks']) {
  test(`Tab on ${path}: in reading order, always on screen, always with a ring`, async ({ page }) => {
    await open(page, path);
    expect(await page.locator('[tabindex]:not([tabindex="0"]):not([tabindex="-1"])').count()).toBe(0);
    const stops = await walk(page, 30);
    expect(stops.filter((s) => !s.ring).map((s) => s.label)).toEqual([]);
    // The skip link is off screen until it is focused: its own test is its first stop having a ring.
    expect(
      stops.filter((s) => !s.inView && !s.label.includes('Aller au contenu')).map((s) => s.label),
    ).toEqual([]);
    expect(stops.length).toBeGreaterThan(5);
    // The rail and the left column (48 + 260 px) come first, then the page: the focus never goes back to the left
    // once in the page.
    const side = 48 + 260;
    const firstPage = stops.findIndex((s) => s.left > side);
    if (firstPage >= 0)
      expect(stops.slice(firstPage).filter((s) => s.left < side && s.top > 60).length).toBeLessThanOrEqual(0);
  });
}

test('g, c, / and ? from the keyboard alone', async ({ page }) => {
  await open(page, '/mail');
  await page.keyboard.press('g');
  await page.keyboard.press('a');
  await expect(page).toHaveURL(/\/calendar/);
  // The URL changes before the screen is drawn: a key pressed in between lands on the screen that leaves.
  await expect(page.getByRole('main').getByRole('button', { name: 'Semaine suivante' })).toBeVisible();
  await page.keyboard.press('?');
  const help = page.getByRole('dialog', { name: 'Raccourcis clavier' });
  await expect(help.getByRole('region', { name: 'Agenda' })).toBeVisible();
  mkdirSync(outDir, { recursive: true });
  await page.screenshot({ path: join(outDir, 'help-calendar.png') });
  await page.keyboard.press('Escape');
  await page.keyboard.press('/');
  await expect(page.getByRole('searchbox', { name: "Rechercher dans l'agenda" })).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/tasks/);
  await expect(page.locator('#task-quick-add')).toBeEnabled();
  await page.keyboard.press('c');
  await expect(page.locator('#task-quick-add')).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('g');
  await page.keyboard.press('c');
  await expect(page).toHaveURL(/\/contacts/);
  // The task rows are `data-kb-item` too: wait for the contact rows, not for the list that leaves.
  const firstContact = page.locator('main a[data-kb-item][href^="/contacts"]').first();
  await expect(firstContact).toBeVisible();
  await page.keyboard.press('j');
  await expect(firstContact).toBeFocused();
  await page.screenshot({ path: join(outDir, 'focus-contacts.png') });
});
