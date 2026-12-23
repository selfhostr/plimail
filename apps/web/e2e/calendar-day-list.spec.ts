// The day over the whole width with the panel of what comes next, and the list as a table over the whole width.
import { createRequire } from 'node:module';
import { expect, type Page, test } from '@playwright/test';
import { BUSY, serveEvents } from './calendarEvents.ts';

const require = createRequire(import.meta.url);

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T09:50:00+01:00'));
  await serveEvents(page, BUSY);
});

const DAY = '/calendar?week=2026-12-23&view=day';
const LIST = '/calendar?week=2026-12-23&view=list';
const panel = (page: Page) => page.getByRole('complementary', { name: 'À suivre' });
const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`nothing at ${selector}`);
  return b;
};

test('the day fills the page: the hours on the left, what comes next on the right', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(DAY);
  await expect(panel(page).getByText('Dans 40 min')).toBeVisible();
  const [header, grid, side] = [
    await box(page, '[data-print-header]'),
    await box(page, '[data-grid]'),
    await panel(page).boundingBox(),
  ];
  expect(grid.x).toBeCloseTo(header.x, 0);
  expect(grid.x + grid.width).toBeCloseTo(side?.x ?? 0, 0);
  expect((side?.x ?? 0) + (side?.width ?? 0)).toBeCloseTo(header.x + header.width, 0);
  // It is said once: the card of the hours leaves it to the panel.
  await expect(page.getByText('Dans 40 min')).toHaveCount(2);
  await expect(page.locator('[data-day]').getByText('Dans 40 min')).toBeHidden();
  await expect(panel(page).getByRole('link', { name: 'Rejoindre' })).toHaveAttribute(
    'href',
    'https://meet.google.com/abc-defg-hij',
  );
  await panel(page).getByRole('button', { name: /Repas/ }).click();
  await expect(page.getByRole('dialog', { name: 'Repas' }).getByRole('listitem')).toHaveCount(2);
});

test('a narrow day leaves the panel out, and its card says when the next event begins', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 900 });
  await page.goto(DAY);
  await expect(page.locator('[data-day]').getByText('Dans 40 min')).toBeVisible();
  await expect(panel(page)).toBeHidden();
});

test('the list is as wide as the page, and says once what lasts', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(LIST);
  const row = page.getByRole('button', { name: /Appel fournisseur/ });
  await expect(row).toContainText('Claire Dubois, Julien Favre');
  const [header, line] = [await box(page, '[data-print-header]'), await row.boundingBox()];
  expect(header.x + header.width - ((line?.x ?? 0) + (line?.width ?? 0))).toBeLessThan(40);
  for (const name of [/^Vacances/, /^Exposition/])
    await expect(page.getByRole('button', { name })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Exposition/ })).toContainText('jusqu’au 10 janvier');
});

for (const theme of ['dark', 'light'] as const)
  for (const [name, path] of [
    ['day', DAY],
    ['list', LIST],
  ] as const)
    test(`${name}, ${theme}: no accessibility violation`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole('button', { name: /^Vacances/ }).first()).toBeVisible();
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.waitForTimeout(400);
      await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
      const violations = await page.evaluate(async () => {
        const { axe } = window as unknown as { axe: { run: () => Promise<{ violations: unknown[] }> } };
        return (await axe.run()).violations;
      });
      expect(violations).toEqual([]);
    });
