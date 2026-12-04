// From a contact to the mail: "Écrire" opens the composer prefilled with the address, "Voir les mails" searches
// what the contact sent, and ⌘K reaches the contact commands. On the MSW fixtures (`pnpm build:mock`).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { contacts } from '../src/mocks/contactsFixtures.ts';
import { fromPicker } from './fromPicker.ts';

const out = join(import.meta.dirname, '..', 'test-results', 'contacts-write');
const sophie = contacts[4]?.id as string;
const ADDRESS = 'sophie.martin@exemple.ch';

test.beforeEach(async ({ page }) => {
  mkdirSync(out, { recursive: true });
  await page.goto(`/contacts?c=${sophie}`);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('heading', { level: 2, name: 'Sophie Martin' })).toBeVisible();
});

test('contact → Écrire opens the composer with the address in To', async ({ page }) => {
  await page
    .getByRole('complementary', { name: 'Fiche contact' })
    .getByRole('link', { name: 'Écrire' })
    .click();
  await expect(page).toHaveURL(/\/mail/);
  const pane = page.getByRole('region', { name: 'Nouveau message' });
  await expect(fromPicker(pane)).toBeVisible();
  await expect(pane.getByText(ADDRESS)).toBeVisible();
  await expect(pane.getByRole('textbox', { name: 'Objet' })).toHaveValue('');
  await page.screenshot({ path: join(out, 'contact-write.png') });
});

test('contact → Voir les mails searches the mails of the address', async ({ page }) => {
  await page
    .getByRole('complementary', { name: 'Fiche contact' })
    .getByRole('button', { name: 'Voir les mails' })
    .click();
  await expect(page).toHaveURL(/\/mail\?q=from%3Asophie\.martin%40exemple\.ch/);
  await expect(page.getByRole('searchbox', { name: 'Rechercher' })).toHaveValue(`from:${ADDRESS}`);
  await page.screenshot({ path: join(out, 'contact-mails.png') });
});

test('⌘K: Nouveau contact opens the form, Importer des contacts the import', async ({ page }) => {
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Palette de commandes' });
  await palette.getByRole('searchbox').fill('nouveau contact');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Nouveau contact' })).toBeVisible();
  await page.screenshot({ path: join(out, 'palette-new-contact.png') });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  await palette.getByRole('searchbox').fill('importer des contacts');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Importer des contacts' })).toBeVisible();
});
