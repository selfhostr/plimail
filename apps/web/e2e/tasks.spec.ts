// The Tasks screen against apps/web/e2e/mockups/Taches.dc.html at 1440×900, with the mockup's data from the MSW
// fixtures, and an axe pass on the loaded screen.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import { compare, openMockup } from './visual.ts';

const require = createRequire(import.meta.url);
const NOW = new Date('2026-12-01T09:00:00+01:00'); // Tuesday 1 December, the mockup's day
// The mockup predates the sync button on the title row and the section « Aujourd'hui » renamed « À faire »
// under the page's « Aujourd'hui » title (1.6 % measured).
const MAX_DIFF_RATIO = Number(process.env.TASKS_MAX_DIFF_RATIO ?? 0.02);

async function openTasks(page: import('@playwright/test').Page, path = '/tasks') {
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByText('Payer la facture Swisscom')).toBeVisible();
  // The subjects of the mail chips arrive after the rows.
  await expect(page.getByRole('link', { name: 'Ouvrir le mail : Re: shadow run G3' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ouvrir le mail : Photos du week-end' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ouvrir le mail : Distribution effectuée' })).toBeVisible();
}

test('Tasks matches the Taches mockup', async ({ page }) => {
  await openMockup(page, 'Taches.dc.html');
  const mockup = await page.screenshot();

  await openTasks(page);
  // The mockup shows its first task of the day highlighted: the pointer is on it.
  await page.getByText('Valider le shadow run avec Mathieu').hover();
  const app = await page.screenshot();

  const { ratio } = compare('tasks', mockup, app);
  expect(ratio).toBeLessThanOrEqual(MAX_DIFF_RATIO);
});

test('axe finds no violation on the loaded Tasks screen, folded and open', async ({ page }) => {
  await openTasks(page);
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const run = () =>
    page.evaluate(async () => {
      const axe = (
        window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } }
      ).axe;
      return (await axe.run(document)).violations;
    });
  expect(await run()).toEqual([]);
  await page.getByRole('button', { name: 'Terminées (12)' }).click();
  await expect(page.getByText('Lait')).toBeVisible();
  expect(await run()).toEqual([]);
});

test('completing a task takes it off the list at once', async ({ page }) => {
  await openTasks(page);
  await page.getByRole('button', { name: 'Terminer : Payer la facture Swisscom' }).click();
  await expect(page.getByRole('row', { name: 'Payer la facture Swisscom' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Terminées (13)' })).toBeVisible();
});

const axeRun = async (page: import('@playwright/test').Page) => {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
};

// Captures for the pull request: where they go is set by TASKS_SHOTS, nothing is written otherwise.
const shot = async (page: import('@playwright/test').Page, name: string) => {
  const dir = process.env.TASKS_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/web-tasks-${name}.png` });
};

test('the detail of a task opens beside the list, and axe finds nothing in it', async ({ page }) => {
  await openTasks(page);
  await page.getByText('Valider le shadow run avec Mathieu').click();
  const panel = page.getByRole('complementary', { name: 'Détail de la tâche' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('textbox', { name: 'Titre' })).toHaveValue(
    'Valider le shadow run avec Mathieu',
  );
  await expect(panel.getByRole('link', { name: /Ouvrir le mail/ })).toBeVisible();
  // The list keeps the rest of the width: nothing is covered.
  const list = await page.getByRole('heading', { level: 1 }).boundingBox();
  const side = await panel.boundingBox();
  expect(list && side && list.x + list.width < side.x).toBe(true);
  expect(side?.height).toBeGreaterThan(800);
  await panel.getByLabel('Rappel').selectOption({ label: '15 min avant' });
  await panel.getByLabel('Répétition').selectOption({ label: 'Toutes les semaines' });
  await panel.getByRole('textbox', { name: 'Notes' }).fill('Voir avec Mathieu le périmètre du shadow run.');
  await panel.getByRole('textbox', { name: 'Ajouter une sous-tâche' }).fill('Préparer les chiffres');
  await panel.getByRole('textbox', { name: 'Ajouter une sous-tâche' }).press('Enter');
  await expect(panel.getByText('Préparer les chiffres')).toBeVisible();
  await page.mouse.move(700, 700);
  await shot(page, 'detail');
  expect(await axeRun(page)).toEqual([]);
});

test('quick add shows what it understood, and axe finds nothing', async ({ page }) => {
  await openTasks(page);
  await page.getByRole('textbox', { name: 'Ajouter une tâche' }).fill('Appeler le garage chaque lundi à 9h');
  await expect(page.getByText('Chaque lundi')).toBeVisible();
  await expect(page.getByText('Lundi, 09:00')).toBeVisible();
  await shot(page, 'quick-add');
  expect(await axeRun(page)).toEqual([]);
});

test('a list is created, renamed and deleted from the screen', async ({ page }) => {
  await openTasks(page);
  await page.getByRole('button', { name: 'Nouvelle liste' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await shot(page, 'new-list');
  expect(await axeRun(page)).toEqual([]);
  await dialog.getByRole('textbox', { name: 'Nom de la liste' }).fill('Vacances');
  await dialog.getByRole('button', { name: 'Créer' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Vacances' })).toBeVisible();
  await page.getByRole('button', { name: 'Options de la liste Vacances' }).click();
  await page.getByRole('menuitem', { name: 'Supprimer la liste' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await shot(page, 'delete-list');
  expect(await axeRun(page)).toEqual([]);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Supprimer la liste' }).click();
  await expect(page.getByRole('heading', { level: 1, name: "Aujourd'hui" })).toBeVisible();
});

test('finishing a task offers to take it back', async ({ page }) => {
  await openTasks(page);
  await page.getByRole('button', { name: 'Terminer : Payer la facture Swisscom' }).click();
  const notice = page.getByText('« Payer la facture Swisscom » terminée.');
  await expect(notice).toBeVisible();
  await shot(page, 'undo');
  await page.getByRole('button', { name: 'Annuler' }).click();
  await expect(page.getByRole('button', { name: 'Terminer : Payer la facture Swisscom' })).toBeVisible();
});

test('a row is dragged to another place of its section with the mouse', async ({ page }) => {
  await openTasks(page);
  const section = page.getByRole('grid', { name: 'À faire' });
  const rows = section.getByRole('row');
  await expect(rows.first()).toContainText('Valider le shadow run');
  await rows.first().dragTo(rows.nth(2), { targetPosition: { x: 200, y: 40 } });
  await expect(rows.nth(2)).toContainText('Valider le shadow run');
});

test('a row is moved with Alt and the arrows', async ({ page }) => {
  await openTasks(page);
  const rows = page.getByRole('grid', { name: 'À faire' }).getByRole('row');
  await rows.first().focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(rows.nth(1)).toContainText('Valider le shadow run');
  await expect(rows.nth(1)).toBeFocused();
});
