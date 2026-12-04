// Sharing an agenda: the dialog with its public link, and the calendars shared with the user. Screenshots go to
// test-results/calendar-share, axe runs in both themes.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'calendar-share');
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
  test(`share dialog and shared calendars, ${theme}`, async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await page.addInitScript(() => {
      (globalThis as { __mockShared?: boolean }).__mockShared = true;
    });
    await page.goto('/calendar?week=2026-11-30');
    await page.waitForLoadState('networkidle');
    if (theme === 'light')
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));

    const mine = page.getByRole('region', { name: 'Partagés avec moi' });
    await expect(mine).toBeVisible();
    await shot(page, `shared-with-me-${theme}`);

    await page.getByRole('button', { name: "Options de l'agenda Perso" }).click();
    await page.getByRole('menuitem', { name: 'Partager' }).click();
    const dialog = page.getByRole('dialog', { name: 'Partager Perso' });
    await expect(dialog.getByText('Sophie Martin')).toBeVisible();
    await dialog.getByRole('button', { name: 'Créer un lien public' }).click();
    await expect(dialog.getByLabel('Adresse du lien public')).toBeVisible();
    await dialog.getByLabel('Ajouter une personne').fill('marc@example.org');
    await expect(dialog.getByRole('button', { name: /Marc Dubois/ })).toBeVisible();
    await shot(page, `share-dialog-${theme}`);
    expect(await violations(page)).toEqual([]);
  });
}
