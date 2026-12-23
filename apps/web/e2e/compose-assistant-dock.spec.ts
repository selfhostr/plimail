// The Assistant opened from Écrire docks against the window of Écrire: its left edge on the window's right edge,
// the same top and height; on the left of the window when the right has no room; closing Écrire closes it.
import { expect, type Locator, type Page, test } from '@playwright/test';

async function box(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error('no box');
  return b;
}

const win = (page: Page) => page.getByRole('dialog', { name: "Fenêtre d'écriture" });
const dock = (page: Page) => page.locator('#assistant-dock');

async function openAssistant(page: Page) {
  await page.goto('/mail');
  await page.getByRole('button', { name: 'Écrire', exact: true }).click();
  await win(page).getByRole('button', { name: 'Assistant IA' }).click();
  await page.getByRole('menuitem', { name: /^Demander à l'assistant/ }).click();
  await expect(dock(page)).toBeVisible();
}

test('the Assistant docks against the window of Écrire, on its left when the right has no room', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAssistant(page);
  // The window sits at the bottom right of the page: no room at its right, so the column is on its left.
  // The column follows the window frame by frame: wait for both to settle.
  await expect
    .poll(async () => {
      const w = await box(win(page));
      const d = await box(dock(page));
      return Math.max(Math.abs(d.x + d.width - w.x), Math.abs(d.y - w.y), Math.abs(d.height - w.height));
    })
    .toBeLessThanOrEqual(1);
  expect((await box(dock(page))).width).toBeCloseTo(380, 0);
});

test('dragged to the left, the window gets the column on its right edge', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAssistant(page);
  const head = win(page).getByRole('heading').first();
  const hb = await box(head);
  await page.mouse.move(hb.x + 10, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(120, hb.y + hb.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      const w = await box(win(page));
      const d = await box(dock(page));
      return Math.abs(d.x - (w.x + w.width));
    })
    .toBeLessThanOrEqual(1);
  const w = await box(win(page));
  const d = await box(dock(page));
  expect(Math.abs(d.y - w.y)).toBeLessThanOrEqual(1);
});

test('on a narrow page the column overlaps the inside of the window, and closing Écrire closes it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 800 });
  await openAssistant(page);
  await expect
    .poll(async () => {
      const w = await box(win(page));
      const d = await box(dock(page));
      return d.x >= w.x - 1 && d.x + d.width <= w.x + w.width + 1;
    })
    .toBe(true);
  await win(page)
    .getByRole('button', { name: /^Fermer/ })
    .click();
  await expect(dock(page)).toHaveCount(0);
});
