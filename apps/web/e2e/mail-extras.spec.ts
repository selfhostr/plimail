// The mail screen's bulk actions, undo, moves, folders, thread, remote images, previews, original, snooze
// and scheduled sends in a real browser: axe on each state, and captures for the PR.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'mail-extras');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';
const RECRAFT = '00000000-0000-4000-8000-000000007103';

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
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
}

async function open(page: Page, path: string) {
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
  await expect(page.getByRole('region', { name: 'Liste des mails' }).getByRole('link').first()).toBeVisible();
}

function list(page: Page) {
  return page.getByRole('region', { name: 'Liste des mails' });
}

test('selection bar, undo bar and move menu', async ({ page }) => {
  await open(page, '/mail');
  await list(page)
    .getByRole('link', { name: /^Banque Raiffeisen,/ })
    .click({ modifiers: ['Control'] });
  await list(page)
    .getByRole('link', { name: /^Recraft,/ })
    .click({ modifiers: ['Shift'] });
  await expect(list(page).getByText('3 sélectionnés')).toBeVisible();
  await axe(page);
  await shot(page, 'selection');

  await list(page).getByRole('button', { name: 'Archiver la sélection' }).click();
  await expect(page.getByText('3 mails archivés.')).toBeVisible();
  await axe(page);
  await shot(page, 'undo-bar');
  await page.keyboard.press('Control+z');
  await expect(list(page).getByRole('link', { name: /^La Poste,/ })).toBeVisible();

  await list(page)
    .getByRole('link', { name: /^Banque Raiffeisen,/ })
    .click({ modifiers: ['Control'] });
  await list(page).getByRole('button', { name: 'Déplacer vers un dossier' }).click();
  await expect(page.getByRole('menu', { name: 'Dossiers' })).toBeVisible();
  await axe(page);
  await shot(page, 'move-menu');
});

test('drag a message onto a folder of its account', async ({ page }) => {
  await open(page, '/mail');
  const row = list(page).getByRole('link', { name: /^Banque Raiffeisen,/ });
  const target = page
    .getByRole('navigation', { name: 'Boîtes aux lettres' })
    .getByRole('link', { name: 'Archives' });
  await row.dragTo(target);
  await expect(page.getByText('Mail déplacé dans « Archives ».')).toBeVisible();
  await expect(row).toHaveCount(0);
});

test('folder menu and its dialogs', async ({ page }) => {
  await open(page, '/mail');
  const navigation = page.getByRole('navigation', { name: 'Boîtes aux lettres' });
  await navigation.getByRole('link', { name: 'Corbeille' }).hover();
  await navigation.getByRole('button', { name: 'Actions du dossier Corbeille' }).click();
  await expect(page.getByRole('menuitem', { name: 'Vider « Corbeille »…' })).toBeVisible();
  await axe(page);
  await shot(page, 'folder-menu');
  await page.getByRole('menuitem', { name: 'Vider « Corbeille »…' }).click();
  await expect(page.getByRole('alertdialog', { name: 'Vider « Corbeille » ?' })).toBeVisible();
  await axe(page);
  await shot(page, 'empty-confirm');
  await page.getByRole('button', { name: 'Annuler' }).click();

  await navigation.getByRole('link', { name: 'Archives' }).hover();
  await navigation.getByRole('button', { name: 'Actions du dossier Archives' }).click();
  await page.getByRole('menuitem', { name: 'Nouveau sous-dossier…' }).click();
  await expect(page.getByRole('dialog', { name: 'Nouveau dossier dans « Archives »' })).toBeVisible();
  await axe(page);
  await shot(page, 'new-folder');
});

test('the whole thread, one message unfolded', async ({ page }) => {
  await open(page, `/mail?m=${THREAD}`);
  const reading = page.getByRole('region', { name: 'Lecture' });
  const others = reading.getByRole('region', { name: '2 mails plus anciens de la conversation' });
  await expect(others.getByRole('button', { expanded: false })).toHaveCount(2);
  await axe(page);
  await others.getByRole('button', { name: /^Mathieu/ }).click();
  await expect(reading.locator('iframe[title="Contenu du mail"]')).toHaveCount(2);
  await expect(
    page.frameLocator('iframe[title="Contenu du mail"] >> nth=1').getByText('Tu peux relire ?'),
  ).toBeVisible();
  await axe(page);
  await shot(page, 'thread');
});

test('remote images bar, original and unsubscribe', async ({ page }) => {
  await open(page, `/mail?m=${RECRAFT}`);
  const reading = page.getByRole('region', { name: 'Lecture' });
  await expect(
    reading.getByText('Pour votre sécurité, nous avons bloqué certains contenus de ce message.'),
  ).toBeVisible();
  await axe(page);
  await shot(page, 'remote-images');
  await reading.getByRole('button', { name: 'Afficher le contenu' }).click();
  await expect(
    page.frameLocator('iframe[title="Contenu du mail"]').getByText('[image distante chargée]'),
  ).toBeVisible();

  await reading.getByRole('button', { name: "Plus d'actions" }).click();
  await expect(page.getByRole('menuitem', { name: 'Se désinscrire' })).toBeVisible();
  await axe(page);
  await shot(page, 'more-menu');
  await page.getByRole('menuitem', { name: "Afficher l'original" }).click();
  await expect(page.getByRole('dialog', { name: 'Original du mail' }).getByText(/Message-ID:/)).toBeVisible();
  await axe(page);
  await shot(page, 'original');
});

test('snooze menu and the Plus tard view', async ({ page }) => {
  await open(page, '/mail?m=00000000-0000-4000-8000-000000007101');
  const reading = page.getByRole('region', { name: 'Lecture' });
  await reading.getByRole('button', { name: "Plus d'actions" }).click();
  await page.getByRole('menuitem', { name: 'Plus tard…' }).click();
  await expect(page.getByRole('menu', { name: 'Mettre de côté jusqu’à' })).toBeVisible();
  await axe(page);
  await shot(page, 'snooze-menu');
  await page.getByRole('menuitem', { name: /^Demain/ }).click();
  const later = page
    .getByRole('navigation', { name: 'Boîtes aux lettres' })
    .getByRole('link', { name: /^Plus tard/ });
  await later.click();
  await expect(list(page).getByRole('link', { name: /jusqu'à/ })).toBeVisible();
  await axe(page);
  await shot(page, 'snoozed-view');
});

test('scheduled sends', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto('/mail/scheduled');
  await expect(page.getByRole('list', { name: 'Programmés' }).getByRole('listitem')).toHaveCount(2);
  await axe(page);
  await shot(page, 'scheduled');
});
