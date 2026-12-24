// Réglages › Assistant IA: the settings page, its key warning and the administrator's switch, captured and checked
// by axe in both themes. The assistant itself is covered by ai-dock, ai-chat and ai-history.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { outDir } from './visual.ts';

const require = createRequire(import.meta.url);

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const run = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe.run;
    return (await run(document)).violations;
  });
}

test('Réglages › Assistant IA, captured and checked by axe in both themes', async ({ page }) => {
  for (const theme of ['dark', 'light'] as const) {
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    await page.goto('/settings/ai');
    await expect(page.getByRole('switch', { name: "Activer l'assistant IA" })).toBeChecked();
    await expect(page.getByText('Ce qu’il lit pour répondre est envoyé au fournisseur.')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(outDir, `ai-settings-${theme}.png`) });
    expect(await axe(page)).toEqual([]);
  }
});

for (const theme of ['dark', 'light'] as const) {
  test(`Réglages: the key warning, a refused address and the administrator's switch (${theme})`, async ({
    page,
  }) => {
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    await page.goto('/settings/ai');
    await expect(page.getByRole('textbox', { name: 'Modèle' })).toHaveValue('mistral-small-latest');
    await expect(page.getByText(/efface la clé enregistrée/)).toBeVisible();
    await page.getByRole('combobox', { name: 'Service' }).selectOption('openai-compatible');
    await expect(page.getByText(/La clé enregistrée a été effacée/)).toBeVisible();
    const url = page.getByRole('textbox', { name: 'Adresse du serveur' });
    await url.fill('http://192.168.1.10:11434');
    await url.blur();
    await expect(page.getByRole('alert')).toHaveText('L’adresse doit être en https et sur un hôte public.');
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(outDir, `ai-settings-address-${theme}.png`) });
    expect(await axe(page)).toEqual([]);

    await page.evaluate(() => localStorage.setItem('plimail.mock.aiAdminOff', '1'));
    await page.reload();
    await expect(page.getByText('L’assistant IA est désactivé par l’administrateur.')).toBeVisible();
    await page.screenshot({ path: join(outDir, `ai-settings-admin-off-${theme}.png`) });
    expect(await axe(page)).toEqual([]);
  });
}
