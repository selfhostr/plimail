// The edit side of the contacts screen: axe on each dialog, and captures for the pull request.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { contacts } from '../src/mocks/contactsFixtures.ts';

const require = createRequire(import.meta.url);
const out = join(import.meta.dirname, '..', 'test-results', 'edit');
const sophie = contacts[4]?.id as string;

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const run = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await run.run(document)).violations;
  });
}

async function open(page: Page, path = `/contacts?c=${sophie}`) {
  mkdirSync(out, { recursive: true });
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('link', { name: /Léa Dubois/ })).toBeVisible();
}

test('the card with its actions, address, birthday and notes', async ({ page }) => {
  await open(page);
  await expect(page.getByText('14 mars 1991')).toBeVisible();
  await page.screenshot({ path: join(out, 'card.png') });
  expect(await axe(page)).toEqual([]);
});

test('the edit form', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Modifier' }).click();
  const form = page.getByRole('dialog', { name: 'Modifier le contact' });
  await expect(form.getByRole('textbox', { name: 'Prénom' })).toHaveValue('Sophie');
  await page.screenshot({ path: join(out, 'form.png') });
  expect(await axe(page)).toEqual([]);
});

test('the delete confirmation and the Annuler toast', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Supprimer' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.screenshot({ path: join(out, 'delete-confirm.png') });
  expect(await axe(page)).toEqual([]);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Supprimer' }).click();
  await expect(page.getByRole('button', { name: 'Annuler' })).toBeVisible();
  await page.screenshot({ path: join(out, 'delete-toast.png') });
  expect(await axe(page)).toEqual([]);
});

test('the import dialog and the group menu', async ({ page }) => {
  await open(page, '/contacts');
  await page.getByRole('button', { name: 'Importer' }).click();
  await expect(page.getByRole('dialog', { name: 'Importer des contacts' })).toBeVisible();
  await page.screenshot({ path: join(out, 'import.png') });
  expect(await axe(page)).toEqual([]);
});

test('the duplicates preview', async ({ page }) => {
  await open(page, '/contacts');
  // The mock server keeps its cards for the session: add the duplicate through the form.
  await page.getByRole('button', { name: 'Nouveau contact' }).click();
  const form = page.getByRole('dialog', { name: 'Nouveau contact' });
  await form.getByRole('textbox', { name: 'Prénom' }).fill('S.');
  await form.getByRole('textbox', { name: 'Nom', exact: true }).fill('Martin');
  await form.getByLabel('E-mails 1', { exact: true }).fill('Sophie.Martin@exemple.ch');
  await form.getByLabel('Téléphones 1', { exact: true }).fill('+41 21 555 00 00');
  await form.getByRole('button', { name: 'Créer' }).click();
  await page.getByRole('button', { name: '1 doublon' }).click();
  const dialog = page.getByRole('dialog', { name: 'Fusionner les doublons' });
  await expect(dialog.getByText('Fiches retirées')).toBeVisible();
  await page.screenshot({ path: join(out, 'merge.png') });
  expect(await axe(page)).toEqual([]);
});
