// Search, the command palette, the shortcuts help and the reaction picker at 1440×900, in both themes: axe on
// each, and a capture of each in test-results/search (they have no mockup of their own: they reuse the
// menus and dialogs of the existing ones, and the captures go to the PR).
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'search');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const WITH_REACTIONS = '00000000-0000-4000-8000-000000007002';

async function open(page: Page, path: string, theme: string) {
  await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('region', { name: 'Liste des mails' })).toBeVisible();
  await page.waitForLoadState('networkidle');
}

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: { run: (c: object, o: object) => Promise<{ violations: unknown[] }> };
      }
    ).axe;
    const found = // emoji-mart is third-party shadow DOM whose aria we cannot change (aria-allowed-attr).
      (await axe.run({ include: [document], exclude: [['em-emoji-picker']] }, { iframes: false }))
        .violations as {
        id: string;
        nodes: { target: unknown }[];
      }[];
    return found.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }));
  });
}

async function capture(page: Page, name: string, theme: string) {
  mkdirSync(outDir, { recursive: true });
  await page.mouse.move(1400, 880);
  await page.screenshot({ path: join(outDir, `${name}-${theme}.png`) });
}

for (const theme of ['dark', 'light']) {
  test.describe(theme, () => {
    test('search results in the list', async ({ page }) => {
      await open(page, '/mail', theme);
      const field = page.getByRole('searchbox', { name: 'Rechercher' });
      await field.fill('from:mathieu has:attachment');
      await field.press('Enter');
      await expect(page).toHaveURL(/q=from%3Amathieu\+has%3Aattachment|q=from%3Amathieu%20has%3Aattachment/);
      await expect(page.getByRole('link', { name: /^Mathieu, Re: shadow run G3/ })).toBeVisible();
      await capture(page, 'search-results', theme);
      expect(await violations(page)).toEqual([]);
    });

    test('search finds nothing', async ({ page }) => {
      await open(page, '/mail?q=zzzzzz', theme);
      await expect(page.getByText('Aucun résultat')).toBeVisible();
      await capture(page, 'search-empty', theme);
      expect(await violations(page)).toEqual([]);
    });

    test('command palette', async ({ page }) => {
      await open(page, '/mail', theme);
      await page.keyboard.press('Control+k');
      const palette = page.getByRole('dialog', { name: 'Palette de commandes' });
      await expect(palette).toBeVisible();
      await expect(palette.getByRole('searchbox')).toBeFocused();
      await capture(page, 'palette', theme);
      expect(await violations(page)).toEqual([]);
      await palette.getByRole('searchbox').fill('raiffeisen');
      await expect(palette.getByRole('menuitem', { name: /Calendrier de l'Avent/ })).toBeVisible();
      await capture(page, 'palette-mail', theme);
      expect(await violations(page)).toEqual([]);
      // The first Échap empties the field, the second closes the palette.
      await page.keyboard.press('Escape');
      await expect(palette.getByRole('searchbox')).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect(palette).toBeHidden();
    });

    test('shortcuts help', async ({ page }) => {
      await open(page, '/mail', theme);
      await page.keyboard.press('?');
      await expect(page.getByRole('dialog', { name: 'Raccourcis clavier' })).toBeVisible();
      await capture(page, 'help', theme);
      expect(await violations(page)).toEqual([]);
    });

    test('reaction picker and reactions received', async ({ page }) => {
      await open(page, `/mail?m=${WITH_REACTIONS}`, theme);
      await expect(page.getByRole('list', { name: 'Réactions' })).toBeVisible();
      await page.getByRole('button', { name: 'Réagir avec un emoji' }).click();
      await expect(
        page.getByRole('dialog', { name: 'Réagir avec un emoji' }).locator('em-emoji-picker'),
      ).toBeVisible();
      await capture(page, 'reactions', theme);
      expect(await violations(page)).toEqual([]);
    });
  });
}
