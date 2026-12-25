// Recurrence: the editor in the event form, the question asked about a recurring event, and the exceptions of a
// series in the list view. Screenshots go to test-results/calendar-recurrence, axe runs in both themes.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'calendar-recurrence');
const NOW = new Date('2026-12-01T14:20:00+01:00');

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

async function shot(page: Page, name: string) {
  mkdirSync(outDir, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
}

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test.beforeEach(async ({ page }) => {
      await page.clock.setFixedTime(NOW);
      await page.addInitScript(() => {
        (globalThis as { __mockSeries?: boolean }).__mockSeries = true;
      });
    });
    const open = async (page: Page, path: string) => {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      if (theme === 'light')
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    };

    test('the editor, custom weekly rule', async ({ page }) => {
      await open(page, '/calendar?week=2026-11-30');
      await page.getByRole('button', { name: 'Nouvel événement' }).click();
      const form = page.getByRole('dialog', { name: 'Nouvel événement' });
      await form.getByLabel('Titre').fill('Point d’équipe');
      await form.getByLabel('Répétition', { exact: true }).selectOption('Personnalisé…');
      await form.getByLabel('Intervalle de répétition').fill('2');
      await form.getByRole('button', { name: 'lundi' }).click();
      await form.getByRole('button', { name: 'jeudi' }).click();
      await form.getByLabel('Fin de la répétition').selectOption({ label: 'Après un nombre d’occurrences' });
      await expect(form.getByLabel('Résumé de la répétition')).toHaveText(
        'Toutes les 2 semaines le lundi, le mardi et le jeudi, 10 fois',
      );
      await shot(page, `editor-${theme}`);
      expect(await violations(page)).toEqual([]);
    });

    test('the 31st has no monthly rule but the last weekday', async ({ page }) => {
      await open(page, '/calendar?week=2026-11-30');
      await page.getByRole('button', { name: 'Nouvel événement' }).click();
      const form = page.getByRole('dialog', { name: 'Nouvel événement' });
      await form.getByRole('button', { name: /^Date de début : / }).click();
      await page.locator('[data-day="2026-12-31"]').click();
      await form.getByLabel('Répétition', { exact: true }).selectOption('Personnalisé…');
      await form.getByLabel('Unité de répétition').selectOption('mois');
      await expect(form.getByLabel('Résumé de la répétition')).toHaveText('Tous les mois le dernier jeudi');
      await shot(page, `monthly-31-${theme}`);
      expect(await violations(page)).toEqual([]);
    });

    test('the question about a recurring event, and its exceptions in the list', async ({ page }) => {
      await open(page, '/calendar?week=2026-12-01&view=list');
      const list = page.getByRole('region', { name: 'Prochains événements' });
      await expect(list.getByText('Annulé')).toBeVisible();
      await expect(list.getByText(/^Déplacé, prévu/)).toBeVisible();
      await shot(page, `list-exceptions-${theme}`);
      expect(await violations(page)).toEqual([]);
      await list
        .getByRole('button', { name: /Dentiste/ })
        .first()
        .click();
      await page
        .getByRole('complementary', { name: 'Dentiste' })
        .getByRole('button', { name: 'Modifier' })
        .click();
      await page.getByRole('button', { name: 'Supprimer' }).click();
      const ask = page.getByRole('alertdialog', { name: 'Supprimer un événement récurrent' });
      await expect(ask.getByRole('button', { name: 'Cet événement et les suivants' })).toBeVisible();
      await shot(page, `scope-${theme}`);
      expect(await violations(page)).toEqual([]);
    });
  });
}
