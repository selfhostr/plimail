// Reminders: several of them in the event form, the default of a calendar, and the notice when one comes due.
// Screenshots go to test-results/calendar-reminders, axe runs in both themes.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'calendar-reminders');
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
    });
    const open = async (page: Page, path: string) => {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      if (theme === 'light')
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    };

    test('several reminders in the form', async ({ page }) => {
      await open(page, '/calendar?week=2026-11-30');
      await page.getByRole('button', { name: 'Nouvel événement' }).click();
      const form = page.getByRole('dialog', { name: 'Nouvel événement' });
      await form.getByLabel('Titre').fill('Atelier maquettes');
      await form.getByLabel('Rappel', { exact: true }).selectOption('15 minutes avant');
      await form.getByRole('button', { name: 'Ajouter un rappel' }).click();
      await form.getByLabel('Rappel 2', { exact: true }).selectOption('Personnalisé…');
      await form.getByLabel('Rappel 2', { exact: true }).scrollIntoViewIfNeeded();
      await form.getByRole('button', { name: 'Ajouter un rappel' }).click();
      await form.getByLabel('Rappel 3', { exact: true }).selectOption('À une date précise…');
      await form.getByLabel('Rappel 3', { exact: true }).scrollIntoViewIfNeeded();
      await shot(page, `form-${theme}`);
      expect(await violations(page)).toEqual([]);
    });

    test('default reminder of a calendar', async ({ page }) => {
      await open(page, '/calendar?week=2026-11-30');
      await page.getByRole('button', { name: "Options de l'agenda Perso" }).click();
      await page.getByRole('menuitem', { name: 'Ajouter un rappel à chaque événement' }).click();
      const dialog = page.getByRole('dialog', { name: 'Rappel par défaut de Perso' });
      await dialog.getByLabel('Rappel', { exact: true }).selectOption('10 minutes avant');
      await shot(page, `default-${theme}`);
      expect(await violations(page)).toEqual([]);
    });

    test('notice of a reminder that came due', async ({ page }) => {
      await page.addInitScript(() => {
        (globalThis as { __mockDue?: boolean }).__mockDue = true;
      });
      await open(page, '/mail');
      const region = page.getByRole('region', { name: 'Rappels' });
      await expect(region.getByRole('heading', { name: 'Point shadow run' })).toBeVisible();
      await shot(page, `notice-${theme}`);
      expect(await violations(page)).toEqual([]);
      await region.getByRole('button', { name: 'Reporter' }).click();
      await expect(page.getByRole('menuitem', { name: '15 minutes' })).toBeVisible();
      await shot(page, `notice-snooze-${theme}`);
    });
  });
}
