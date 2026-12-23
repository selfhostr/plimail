// Réglages > Notifications and the search of the settings: captures in both themes, on a wide and on a small screen,
// axe on the window, and nothing past the edge.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'settings-notifications');

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: string) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run('[data-settings-window]')).violations;
  });
}

for (const theme of ['dark', 'light'] as const)
  for (const width of [1440, 760, 390]) {
    test(`${theme} ${width}: the table and the search`, async ({ page }) => {
      mkdirSync(outDir, { recursive: true });
      await page.setViewportSize({ width, height: 900 });
      // Once the page has settled: the theme of the mock server's preferences comes with them.
      const paint = async () => {
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(300);
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      };
      const shot = (name: string) => page.screenshot({ path: join(outDir, `${name}-${theme}-${width}.png`) });
      await page.goto('/settings/mail#notifications');
      await expect(page).toHaveURL(/\/settings\/notifications$/);
      await expect(page.getByRole('switch', { name: 'Notifications de Perso : Ordinateur' })).toBeVisible();
      await page.getByRole('button', { name: /^Toutes les conversations/ }).click();
      await page.getByRole('switch', { name: 'Notifications de général : Téléphone' }).click();
      await paint();
      await page.locator('[data-settings-content]').evaluate((box) => box.scrollTo(0, 0));
      await shot('table');
      await page
        .getByRole('switch', { name: 'Notifications de général : Téléphone' })
        .scrollIntoViewIfNeeded();
      await shot('chat');
      expect(await violations(page)).toEqual([]);
      const over = await page.evaluate(() => {
        const box = document.querySelector('[data-settings-content]') as HTMLElement;
        return box.scrollWidth - box.clientWidth;
      });
      expect(over).toBeLessThanOrEqual(0);
      // The card hides what runs past it, so the page above would not show it: the table fills it, no more and no less.
      const gaps = await page.getByRole('table').evaluate((table) => {
        const card = table.parentElement as HTMLElement;
        const [t, c] = [table.getBoundingClientRect(), card.getBoundingClientRect()];
        return [t.left - c.left - card.clientLeft, c.right - card.clientLeft - t.right].map(Math.round);
      });
      expect(gaps).toEqual([0, 0]);

      await page.getByRole('searchbox', { name: 'Rechercher un réglage' }).fill('badge');
      const result = page.getByRole('link', { name: /Pastille sur l’icône de l’app/ });
      await expect(result).toBeVisible();
      await paint();
      await shot('search');
      expect(await violations(page)).toEqual([]);
      await result.click();
      await expect(page.locator('[data-setting][data-found]')).toBeInViewport();
      await shot('found');
    });
  }
