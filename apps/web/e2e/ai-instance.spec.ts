// The instance's AI account, end to end on the mock server: an admin gives it a key and imposes its model in
// Réglages › Administration › Services et clés, a user then finds it in Réglages › Assistant IA without a field to
// change its model, and loses the choice of an account of their own when the admin turns personal accounts off.
// The state lives in the page, so the journey moves through the settings window without reloading.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'ai-instance');

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Sections des réglages' });

for (const theme of ['dark', 'light'] as const) {
  test(`the instance's account, from the administration to a user's settings (${theme})`, async ({
    page,
  }) => {
    mkdirSync(outDir, { recursive: true });
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    await page.goto('/settings/admin/services');
    const dialog = page.getByRole('dialog', { name: 'Services et clés' });
    await expect(dialog.getByText('Clé manquante')).toBeVisible();

    await dialog.getByLabel('Clé API', { exact: true }).fill('sk-instance-e2e');
    await dialog.getByRole('button', { name: 'Enregistrer la clé' }).first().click();
    await expect(dialog.getByText('En vigueur : mistral-small-latest')).toBeVisible();
    const model = dialog
      .getByRole('region', { name: 'Assistant IA' })
      .getByRole('textbox', { name: 'Modèle' });
    await model.fill('mistral-large-latest');
    await model.blur();
    await expect(dialog.getByText("Valeurs par défaut lues dans l'environnement du serveur")).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(outDir, `admin-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
    expect(await page.content()).not.toContain('sk-instance-e2e');

    // The user's side: the instance's account, its model imposed.
    await nav(page).getByRole('link', { name: 'Assistant IA' }).first().click();
    const mine = page.getByRole('dialog', { name: 'Assistant IA' });
    const provider = mine.getByRole('combobox', { name: 'Fournisseur' });
    await provider.selectOption({ label: "Compte de l'instance, Mistral AI" });
    await expect(mine.getByText('mistral-large-latest')).toBeVisible();
    await expect(mine.getByRole('textbox', { name: 'Modèle' })).toHaveCount(0);
    await page.screenshot({ path: join(outDir, `user-instance-${theme}.png`) });
    expect(await violations(page)).toEqual([]);

    // Personal accounts turned off: the instance's account is the only one.
    await nav(page)
      .getByRole('group', { name: 'Administration' })
      .getByRole('link', { name: 'Services et clés' })
      .click();
    await dialog.getByRole('switch', { name: 'Comptes personnels' }).click();
    await expect(dialog.getByRole('switch', { name: 'Comptes personnels' })).not.toBeChecked();
    await nav(page).getByRole('link', { name: 'Assistant IA' }).first().click();
    await expect(mine.getByText(/vous ne pouvez pas brancher le vôtre/)).toBeVisible();
    await expect(mine.getByRole('combobox', { name: 'Fournisseur' })).toHaveCount(0);
    await page.screenshot({ path: join(outDir, `user-instance-only-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });
}
