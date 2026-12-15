// The AI actions of the open mail: an AI-icon button in its action bar, right before « Archiver », with a small
// menu (Résumer, Rédiger une réponse, Traduire, Extraire les tâches, Ajouter à l'agenda); the answer shows under
// the header. The compose AI and the sidebar Assistant row are untouched.
import { expect, type Page, test } from '@playwright/test';

const THREAD = '00000000-0000-4000-8000-000000007001';

async function openThread(page: Page) {
  await page.goto(`/mail?m=${THREAD}`);
  await expect(
    page
      .frameLocator('iframe[title="Contenu du mail"]')
      .getByText('On peut le lancer ce soir si tu valides de ton côté.'),
  ).toBeVisible({ timeout: 20_000 });
  return page.getByRole('region', { name: 'Lecture' });
}

test('the AI button sits just left of Archiver, and its menu lists the actions', async ({ page }) => {
  const reader = await openThread(page);
  const ai = reader.getByRole('button', { name: 'Assistant IA' });
  const archive = reader.getByRole('button', { name: 'Archiver' });
  const a = await ai.boundingBox();
  const b = await archive.boundingBox();
  if (!a || !b) throw new Error('no box');
  expect(a.x + a.width).toBeLessThanOrEqual(b.x + 1);
  expect(b.x - (a.x + a.width)).toBeLessThan(16);
  expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThan(3);
  await ai.click();
  const items = page.getByRole('dialog', { name: 'Assistant IA' }).getByRole('menuitem');
  await expect(items).toHaveText([
    /Résumer/,
    /Rédiger une réponse/,
    /Traduire/,
    /Extraire les tâches/,
    /Ajouter à l’agenda/,
  ]);
});

test('a summary and the extracted tasks show under the header', async ({ page }) => {
  const reader = await openThread(page);
  await reader.getByRole('button', { name: 'Assistant IA' }).click();
  await page.getByRole('menuitem', { name: /Résumer/ }).click();
  const summary = page.getByRole('region', { name: 'Résumé' });
  await expect(summary.getByText(/Il propose de lancer le shadow run ce soir/)).toBeVisible();
  await reader.getByRole('button', { name: 'Assistant IA' }).click();
  await page.getByRole('menuitem', { name: /Extraire les tâches/ }).click();
  await expect(page.getByRole('region', { name: 'Tâches proposées' }).getByRole('checkbox')).toHaveCount(3);
});
