// "Afficher la source" from every place that offers it: the "…" menu of an open message, alone or in a thread,
// and after a row was right clicked first. None may end on the error page.
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-11-30T12:00:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';

async function open(page: Page, path: string, errors: string[]) {
  page.on('pageerror', (e) => errors.push(`${e.name}: ${e.message}\n${e.stack ?? ''}`));
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
  await expect(page.getByRole('region', { name: 'Liste des mails' }).getByRole('link').first()).toBeVisible();
}

async function showSource(page: Page, errors: string[]) {
  await page.getByRole('region', { name: 'Lecture' }).getByRole('button', { name: "Plus d'actions" }).click();
  await page.getByRole('menuitem', { name: /Afficher la source/ }).click();
  await expect(page.getByRole('region', { name: 'Source du message' })).toBeVisible();
  await expect(page.getByText(/^Message-ID:/m).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: /Une erreur|erreur inattendue/i })).toHaveCount(0);
  expect(errors).toEqual([]);
}

test('source of an open message', async ({ page }) => {
  const errors: string[] = [];
  await open(page, '/mail', errors);
  await page
    .getByRole('region', { name: 'Liste des mails' })
    .getByRole('link', { name: /^Banque Raiffeisen,/ })
    .click();
  await showSource(page, errors);
});

test('source of a message in a thread', async ({ page }) => {
  const errors: string[] = [];
  await open(page, `/mail?m=${THREAD}`, errors);
  await showSource(page, errors);
});

test('source after the row context menu was used', async ({ page }) => {
  const errors: string[] = [];
  await open(page, '/mail', errors);
  const row = page
    .getByRole('region', { name: 'Liste des mails' })
    .getByRole('link', { name: /^Banque Raiffeisen,/ });
  await row.click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Actions sur ce mail' })).toBeVisible();
  await page.keyboard.press('Escape');
  await row.click();
  await showSource(page, errors);
});

// A tab opened before a deploy: the server no longer has the chunk of the extra mail actions that tab's build
// names (as compose-stale.spec.ts does for Écrire). It used to end on the error page, a bare TypeError ("Failed to
// fetch dynamically imported module") without frames. The deploy is played by answering the chunk with the page.
const CHUNK = /\/assets\/ExtraDialogs-[\w-]+\.js$/;

test('source reloads once, not the error page, when its chunk is gone', async ({ page, context }) => {
  const gone = (route: Parameters<Parameters<typeof context.route>[1]>[0]) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Plimail</title>' });
  await context.route(CHUNK, gone);
  const errors: string[] = [];
  await open(page, '/mail', errors);
  const rowLink = () =>
    page.getByRole('region', { name: 'Liste des mails' }).getByRole('link', { name: /^Banque Raiffeisen,/ });
  await rowLink().click();
  const more = () =>
    page.getByRole('region', { name: 'Lecture' }).getByRole('button', { name: "Plus d'actions" });
  await more().click();
  // The reloaded page is the new build, whose chunk is there.
  const reloaded = page
    .waitForRequest((r) => r.isNavigationRequest())
    .then(() => context.unroute(CHUNK, gone));
  await page.getByRole('menuitem', { name: /Afficher la source/ }).click();
  await reloaded;
  await expect(page.getByRole('region', { name: 'Liste des mails' }).getByRole('link').first()).toBeVisible();
  await rowLink().click();
  await more().click();
  await page.getByRole('menuitem', { name: /Afficher la source/ }).click();
  await expect(page.getByRole('region', { name: 'Source du message' })).toBeVisible();
  await expect(page.getByText("Quelque chose s'est mal passé")).toHaveCount(0);
});
