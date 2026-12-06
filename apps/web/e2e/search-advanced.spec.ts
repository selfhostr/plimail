// Advanced search at 1440×900, in both themes: the filter panel, the suggestions, the smart folders and the
// palette beyond mail. Axe on each, and a capture of each in test-results/search-advanced.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'search-advanced');
const NOW = new Date('2026-11-30T12:00:00+01:00');

/**
 * Opens the mail screen in `theme`. The server's preference wins over the cached one, so the light theme is
 * picked in Réglages as a user does, then the app switcher goes back to the mail (the mock keeps the
 * preference only while the page lives); a search is typed rather than put in the URL for the same reason.
 */
async function open(page: Page, path: string, theme: string) {
  await page.clock.setFixedTime(NOW);
  const [, query] = path.split('?');
  await page.goto(theme === 'light' ? '/settings/general' : path);
  await page.evaluate(() => document.fonts.ready);
  if (theme === 'light') {
    await page.getByText('Clair', { exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page
      .getByRole('navigation', { name: 'Applications' })
      .getByRole('link', { name: 'Courrier' })
      .click();
  }
  const list = page.getByRole('region', { name: 'Liste des mails' });
  await expect(list).toBeVisible();
  if (query && theme === 'light') {
    const field = list.getByRole('searchbox', { name: 'Rechercher' });
    await field.fill(new URLSearchParams(query).get('q') ?? '');
    await field.press('Enter');
  }
  await page.waitForLoadState('networkidle');
}

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: { run: (c: Document, o: object) => Promise<{ violations: unknown[] }> };
      }
    ).axe;
    const found = (await axe.run(document, { iframes: false })).violations as {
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
    test('filter panel, suggestions and a smart folder', async ({ page }) => {
      await open(page, '/mail', theme);
      const field = page.getByRole('searchbox', { name: 'Rechercher' });
      await field.fill('fr');
      await expect(page.getByRole('listbox', { name: 'Suggestions' })).toBeVisible();
      await capture(page, 'suggestions', theme);
      expect(await violations(page)).toEqual([]);
      await field.fill('from:marc');
      await expect(page.getByRole('option', { name: /Marc Rochat/ })).toBeVisible();
      await capture(page, 'suggestions-contacts', theme);
      await field.fill('');
      await page.getByRole('button', { name: /^Filtres de recherche/ }).click();
      const panel = page.getByRole('region', { name: 'Filtres' });
      await panel.getByRole('textbox', { name: 'De', exact: true }).fill('mathieu');
      await panel.getByRole('checkbox', { name: 'A une pièce jointe' }).check();
      await panel.getByRole('combobox', { name: 'Période' }).selectOption('30d');
      await expect(page).toHaveURL(/has%3Aattachment/);
      await expect(page.getByRole('link', { name: /^Mathieu, Re: shadow run G3/ })).toBeVisible();
      await capture(page, 'panel', theme);
      expect(await violations(page)).toEqual([]);
      await panel.getByRole('textbox', { name: 'Nom de la recherche' }).fill('Pièces de Mathieu');
      await panel.getByRole('button', { name: 'Enregistrer' }).click();
      const side = page.getByRole('navigation', { name: 'Boîtes aux lettres' });
      await expect(side.getByRole('link', { name: /Pièces de Mathieu/ })).toBeVisible();
      await page.mouse.move(60, 480);
      await capture(page, 'smart-folder', theme);
      expect(await violations(page)).toEqual([]);
    });

    test('highlighted terms', async ({ page }) => {
      await open(page, '/mail?q=raiffeisen%20calendrier', theme);
      await expect(page.locator('mark').first()).toBeVisible();
      await capture(page, 'highlight', theme);
      expect(await violations(page)).toEqual([]);
    });

    test('palette finds events, tasks and contacts', async ({ page }) => {
      await open(page, '/mail', theme);
      await page.keyboard.press('Control+k');
      const palette = page.getByRole('dialog', { name: 'Palette de commandes' });
      await palette.getByRole('searchbox').fill('shadow');
      await expect(palette.getByRole('menuitem', { name: /Point shadow run/ })).toBeVisible();
      await expect(palette.getByRole('menuitem', { name: /Valider le shadow run/ })).toBeVisible();
      await capture(page, 'palette-global', theme);
      expect(await violations(page)).toEqual([]);
    });
  });
}
