// Labels in a real browser: the settings page, the « Étiquettes » menu of a message and of a selection, the
// `l` key, a drag onto a label of the left column, the chips in the list and the reading pane, the label's
// own list and the `label:` search, and the notice when a folder cannot keep labels. axe on each state.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'labels');
const NOW = new Date('2026-11-30T12:00:00+01:00');
/** The selfhostr account of the mock server, whose Sent folder cannot keep IMAP keywords (mocks/labels.ts). */
const SELFHOSTR = '00000000-0000-4000-8000-000000000102';

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const run = (
      window as unknown as {
        axe: {
          run: (ctx: Document, opts: object) => Promise<{ violations: { id: string; nodes: unknown[] }[] }>;
        };
      }
    ).axe;
    return (await run.run(document, { iframes: false })).violations;
  });
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: join(outDir, `${name}.png`) });
}

async function open(page: Page, path: string) {
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
}

const list = (page: Page) => page.getByRole('region', { name: 'Liste des mails' });
const row = (page: Page, from: string) => list(page).getByRole('link', { name: new RegExp(`^${from},`) });
const nav = (page: Page) => page.getByRole('navigation', { name: 'Boîtes aux lettres' });

test('settings: create, rename and delete a label', async ({ page }) => {
  await open(page, '/settings/mail');
  const labels = page.getByRole('list', { name: 'Liste des étiquettes' });
  await expect(labels.getByText('Factures')).toBeVisible();
  await expect(labels.getByText('Voyage')).toBeVisible();

  await page.getByRole('button', { name: 'Nouvelle étiquette' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nouvelle étiquette' });
  await dialog.getByLabel('Nom').fill('voyage');
  await dialog.getByRole('button', { name: 'Créer' }).click();
  await expect(dialog.getByText('Une étiquette porte déjà ce nom.')).toBeVisible();
  await axe(page);
  await shot(page, 'settings-create-dialog');

  await dialog.getByLabel('Nom').fill('À relire');
  await dialog.getByRole('radio', { name: 'Couleur #f97316' }).check({ force: true });
  await dialog.getByRole('button', { name: 'Créer' }).click();
  await expect(labels.getByText('À relire')).toBeVisible();
  await shot(page, 'settings');

  await page.getByRole('button', { name: "Actions pour l'étiquette À relire" }).click();
  await page.getByRole('menuitem', { name: 'Renommer ou changer la couleur' }).click();
  const edit = page.getByRole('dialog', { name: "Modifier l'étiquette" });
  await edit.getByLabel('Nom').fill('Relecture');
  await edit.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(labels.getByText('Relecture')).toBeVisible();
  await expect(labels.getByText('À relire')).toHaveCount(0);

  await page.getByRole('button', { name: "Actions pour l'étiquette Relecture" }).click();
  await page.getByRole('menuitem', { name: 'Supprimer' }).click();
  await page.getByRole('button', { name: 'Supprimer', exact: true }).click();
  await expect(labels.getByText('Relecture')).toHaveCount(0);
});

test('a message: label it from the menu, see the chip, filter and search by it', async ({ page }) => {
  await open(page, '/mail');
  const bank = row(page, 'Banque Raiffeisen');
  await expect(bank).toBeVisible();
  await bank.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Étiquettes' }).click();
  await expect(page.getByRole('menuitem', { name: 'Factures' })).toBeVisible();
  await axe(page);
  await shot(page, 'menu');
  await page.getByRole('menuitem', { name: 'Factures' }).click();

  // The chip in the list, and the name in the row's accessible name.
  await expect(bank).toHaveAccessibleName(/Factures/);
  await expect(list(page).getByRole('listitem').filter({ hasText: 'Factures' })).toHaveCount(1);
  await shot(page, 'chip-in-list');

  // The reading pane shows it too.
  await bank.click();
  const reading = page.getByRole('region', { name: 'Lecture' });
  await expect(reading.getByRole('list', { name: 'Étiquettes' }).getByText('Factures')).toBeVisible();

  // Its own list, from the left column.
  await nav(page).getByRole('link', { name: 'Factures' }).click();
  await expect(page).toHaveURL(/\/mail\/label\//);
  await expect(bank).toBeVisible();
  await expect(row(page, 'La Poste')).toHaveCount(0);
  await axe(page);
  await shot(page, 'label-list');
  await nav(page).getByRole('link', { name: 'Toutes les boîtes' }).click();
  await expect(row(page, 'La Poste')).toBeVisible();

  // The same by the search operator.
  await page.getByRole('searchbox', { name: 'Rechercher' }).fill('label:Factures');
  await page.keyboard.press('Enter');
  await expect(bank).toBeVisible();
  await expect(row(page, 'La Poste')).toHaveCount(0);
  await shot(page, 'search-operator');
});

test('a selection: label several mails at once, partial state, then remove', async ({ page }) => {
  await open(page, '/mail');
  const first = row(page, 'Banque Raiffeisen');
  const second = row(page, 'La Poste');
  await first.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Étiquettes' }).click();
  await page.getByRole('menuitem', { name: 'Voyage' }).click();
  await expect(first).toHaveAccessibleName(/Voyage/);

  await list(page).getByRole('button', { name: 'Sélectionner le mail de Banque Raiffeisen' }).click();
  await list(page).getByRole('button', { name: 'Sélectionner le mail de La Poste' }).click();
  await page.getByRole('button', { name: 'Étiquettes de la sélection' }).click();
  await expect(page.getByRole('menuitem', { name: /Voyage.*1 sur 2/ })).toBeVisible();
  await axe(page);
  await shot(page, 'bulk-menu');
  await page.getByRole('menuitem', { name: /Voyage/ }).click();
  await expect(first).toHaveAccessibleName(/Voyage/);
  await expect(second).toHaveAccessibleName(/Voyage/);

  await page.getByRole('button', { name: 'Étiquettes de la sélection' }).click();
  await page.getByRole('menuitem', { name: /Voyage/ }).click();
  await expect(first).not.toHaveAccessibleName(/Voyage/);
  await expect(second).not.toHaveAccessibleName(/Voyage/);
});

test('a new label from the menu is put on the message', async ({ page }) => {
  await open(page, '/mail');
  const bank = row(page, 'Banque Raiffeisen');
  await bank.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Étiquettes' }).click();
  await page.getByRole('menuitem', { name: 'Nouvelle étiquette…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nouvelle étiquette' });
  await dialog.getByLabel('Nom').fill('Impôts');
  await dialog.getByRole('button', { name: 'Créer' }).click();
  await expect(bank).toHaveAccessibleName(/Impôts/);
});

test('the l key opens the labels of the selection', async ({ page }) => {
  await open(page, '/mail');
  const bank = row(page, 'Banque Raiffeisen');
  await bank.click();
  await page.keyboard.press('l');
  await expect(page.getByRole('menu', { name: 'Étiquettes de la sélection' })).toBeVisible();
  await axe(page);
  await shot(page, 'key-menu');
  await page.getByRole('menuitem', { name: 'Voyage' }).click();
  await expect(bank).toHaveAccessibleName(/Voyage/);
});

test('drag a message onto a label of the left column', async ({ page }) => {
  await open(page, '/mail');
  const post = row(page, 'La Poste');
  await post.dragTo(nav(page).getByRole('link', { name: 'Voyage' }));
  await expect(post).toHaveAccessibleName(/Voyage/);
  await expect(page.getByText('Étiquette « Voyage » ajoutée.')).toBeVisible();
});

test('a folder that cannot keep keywords refuses the label and says so', async ({ page }) => {
  await open(page, `/mail/${SELFHOSTR}/Sent`);
  const sent = list(page).getByRole('link').first();
  await expect(sent).toBeVisible();
  await sent.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Étiquettes' }).click();
  await page.getByRole('menuitem', { name: 'Factures' }).click();
  await expect(page.getByText(/n'accepte pas les étiquettes/)).toBeVisible();
  await expect(sent).not.toHaveAccessibleName(/Factures/);
  await shot(page, 'unsupported-notice');
});
