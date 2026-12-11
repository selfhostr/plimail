// Moving mail to a folder of another account, in « Toutes les boîtes »: « Déplacer vers » lists the folders of every
// account, grouped by account; a selection of two accounts goes to a folder of one of them (an IMAP move for the
// mail already there, a copy then a delete for the other), and a mail dragged onto another account's folder goes
// across too. The notice says where they went. Captures go to test-results/move-across.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-12-01T09:00:00+01:00');
const PERSO = '00000000-0000-4000-8000-000000000101';
const outDir = join(import.meta.dirname, '..', 'test-results', 'move-across');

async function open(page: Page, path = '/mail') {
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
  const list = page.getByRole('region', { name: 'Liste des mails' });
  await expect(list.getByRole('link').first()).toBeVisible();
  return list;
}

async function go(page: Page, path: string) {
  await page.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

async function capture(page: Page, name: string) {
  mkdirSync(outDir, { recursive: true });
  await page.screenshot({ path: join(outDir, `${name}.png`) });
}

const bank = /^Banque Raiffeisen, Calendrier de l'Avent/;
const poste = /^La Poste,/;

test('a selection of two accounts goes to a folder of one of them', async ({ page }) => {
  const list = await open(page);
  await list.getByRole('link', { name: bank }).click({ modifiers: ['ControlOrMeta'] });
  await list.getByRole('link', { name: poste }).click({ modifiers: ['ControlOrMeta'] });
  await expect(list.getByText('2 sélectionnés')).toBeVisible();
  await list.getByRole('button', { name: 'Déplacer vers un dossier' }).click();
  const menu = page.getByRole('menu', { name: 'Dossiers' });
  const perso = menu.getByRole('group', { name: 'Perso' });
  await expect(perso).toBeVisible();
  await expect(menu.getByRole('group')).toHaveCount(6);
  await capture(page, 'menu');
  await page.getByRole('searchbox', { name: 'Chercher un dossier' }).fill('arch');
  await expect(menu.getByRole('menuitem')).toHaveCount(6);
  await capture(page, 'menu-filtered');
  await perso.getByRole('menuitem', { name: 'Archives' }).click();

  // La Poste is Gmail's: it goes across, counted in one notice. The bank mail is Perso's: an IMAP move with its undo.
  await expect(page.getByText('Mail déplacé vers Perso › Archives.')).toBeVisible();
  await expect(page.getByText('Mail déplacé dans « Archives ».')).toBeVisible();
  await expect(list.getByRole('link', { name: bank })).toHaveCount(0);
  await expect(list.getByRole('link', { name: poste })).toHaveCount(0);
  await capture(page, 'done');

  await go(page, `/mail/${PERSO}/Archive`);
  await expect(list.getByRole('link', { name: poste })).toBeVisible();
});

test('a mail dragged onto a folder of another account goes across', async ({ page }) => {
  const list = await open(page);
  // Perso's folders are open in the left column; La Poste is Gmail's.
  const target = page
    .getByRole('navigation', { name: 'Boîtes aux lettres' })
    .getByRole('link', { name: 'Archives' })
    .first();
  await list.getByRole('link', { name: poste }).dragTo(target);
  await expect(page.getByText('Mail déplacé vers Perso › Archives.')).toBeVisible();
  await expect(list.getByRole('link', { name: poste })).toHaveCount(0);
  await capture(page, 'dragged');
  await go(page, `/mail/${PERSO}/Archive`);
  await expect(list.getByRole('link', { name: poste })).toBeVisible();
});
