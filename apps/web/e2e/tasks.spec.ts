// The Tasks screen against docs/design/Taches.dc.html at 1440×900, with the mockup's data from the MSW
// fixtures, and an axe pass on the loaded screen.
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import { compare, openMockup } from './visual.ts';

const require = createRequire(import.meta.url);
const NOW = new Date('2026-12-01T09:00:00+01:00'); // Tuesday 1 December, the mockup's day
const MAX_DIFF_RATIO = Number(process.env.TASKS_MAX_DIFF_RATIO ?? 0.01);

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
  await expect(page.getByText('Payer la facture Swisscom')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Terminées (13)' })).toBeVisible();
});
