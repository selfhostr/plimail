// The second round of mail actions in a real browser: context menu, category submenu and filter, the
// attachments view, the source dialog and the print sheet. axe on each state, captures for the PR.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'mail-actions2');
const NOW = new Date('2026-11-30T12:00:00+01:00');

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

test('context menu, category submenu, pin mark and filter', async ({ page }) => {
  await open(page, '/mail');
  const row = list(page).getByRole('link', { name: /^Banque Raiffeisen,/ });
  await expect(row).toBeVisible();
  await expect(page.getByRole('button', { name: 'Catégorie', exact: true })).toHaveCount(0);
  await row.click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Actions sur ce mail' })).toBeVisible();
  await axe(page);
  await shot(page, 'context-menu');

  await page.getByRole('menuitem', { name: /Catégorie/ }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Promotions' })).toBeVisible();
  await axe(page);
  await shot(page, 'category-submenu');
  await page.getByRole('menuitemradio', { name: 'Promotions' }).click();
  await expect(row).toHaveAccessibleName(/Promotions$/);

  await list(page)
    .getByRole('link', { name: /^La Poste,/ })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Épingler en haut/ }).click();
  await expect(list(page).getByRole('link', { name: /^La Poste,/ })).toHaveAccessibleName(/Épinglé/);
  await expect(list(page).getByRole('img', { name: 'Épinglé' })).toBeVisible();
  // The category filter sits inside the search field (retour 11), and only once some mail has a category.
  await page.getByRole('button', { name: 'Catégorie', exact: true }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Promotions' })).toBeVisible();
  await axe(page);
  await shot(page, 'category-filter');
  await page.getByRole('menuitemradio', { name: 'Promotions' }).click();
  await expect(list(page).getByRole('link', { name: /^La Poste,/ })).toHaveCount(0);
  await shot(page, 'filtered');
});

test('reading pane menu, rule dialog and source', async ({ page }) => {
  await open(page, '/mail');
  await list(page)
    .getByRole('link', { name: /^Banque Raiffeisen,/ })
    .click();
  await page.getByRole('button', { name: "Plus d'actions" }).click();
  await expect(page.getByRole('menuitem', { name: /Imprimer/ })).toBeVisible();
  await axe(page);
  await shot(page, 'more-menu');

  await page.getByRole('menuitem', { name: /Créer une règle/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await axe(page);
  await shot(page, 'rule-dialog');
  await page.getByRole('button', { name: 'Annuler' }).click();

  await page.getByRole('button', { name: "Plus d'actions" }).click();
  await page.getByRole('menuitem', { name: /Afficher la source/ }).click();
  await expect(page.getByRole('region', { name: 'Source du message' })).toBeVisible();
  await axe(page);
  await shot(page, 'source');
});

test('attachments view with its type filter', async ({ page }) => {
  await open(page, '/mail/attachments');
  await expect(page.getByRole('list', { name: 'Liste des pièces jointes' })).toBeVisible();
  await axe(page);
  await shot(page, 'attachments');
  await page.getByRole('button', { name: 'PDF', exact: true }).click();
  await expect(page.getByText('bordereau.pdf')).toBeVisible();
  await expect(page.getByText('sauvegarde.zip')).toHaveCount(0);
  await axe(page);
  await shot(page, 'attachments-pdf');
});

// Imprimer builds a document of its own (the headers, then the sanitized body, on A4) and prints it through a
// hidden frame (retour 25), so the page of the app is never what the browser prints.
test('print sheet carries the headers and not the interface', async ({ page }) => {
  await open(page, '/mail');
  await page.addInitScript(() => {
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.addedNodes)
          if (n instanceof HTMLIFrameElement && n.srcdoc)
            (window as unknown as { __printDoc: string }).__printDoc = n.srcdoc;
    }).observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await list(page)
    .getByRole('link', { name: /^Banque Raiffeisen,/ })
    .click();
  await page.getByRole('button', { name: "Plus d'actions" }).click();
  await page.getByRole('menuitem', { name: /Imprimer/ }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __printDoc?: string }).__printDoc ?? ''))
    .toContain('Calendrier de l&#39;Avent');
  const doc = await page.evaluate(() => (window as unknown as { __printDoc: string }).__printDoc);
  expect(doc).toContain('@page { size: A4; margin: 0 }');
  expect(doc).not.toContain('Liste des mails');
  const sheet = await page.context().newPage();
  await sheet.setContent(doc);
  await sheet.pdf({ path: join(outDir, 'print.pdf'), format: 'A4' });
});
