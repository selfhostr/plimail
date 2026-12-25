// The list by day with the event picked open at its right, over the whole width.
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import { BUSY, serveEvents } from './calendarEvents.ts';

const require = createRequire(import.meta.url);

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T09:50:00+01:00'));
  await serveEvents(page, BUSY);
});

const LIST = '/calendar?week=2026-12-23&view=list';

test('the list fills the page: the days, and the event picked at their right', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(LIST);
  const row = page.getByRole('button', { name: /Appel fournisseur/ });
  await expect(row).toContainText('avec Claire Dubois et Julien Favre');
  const pane = page.getByRole('complementary', { name: 'Appel fournisseur' });
  await expect(pane).toContainText('dans 40 min');
  await expect(pane.getByRole('link', { name: 'Rejoindre' })).toHaveAttribute(
    'href',
    'https://meet.google.com/abc-defg-hij',
  );
  const [line, side] = [await row.boundingBox(), await pane.boundingBox()];
  expect((line?.x ?? 0) + (line?.width ?? 0)).toBeLessThanOrEqual(side?.x ?? 0);
  expect((side?.x ?? 0) + (side?.width ?? 0)).toBeLessThanOrEqual(1440);
  for (const name of [/^Vacances/, /^Exposition/])
    await expect(page.getByRole('button', { name })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Exposition/ })).toContainText('jusqu’au 10 janvier');
  await page.getByRole('button', { name: /Repas/ }).click();
  await expect(page.getByRole('complementary', { name: 'Repas' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a narrow list opens the event in a popover', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 900 });
  await page.goto(LIST);
  await page.getByRole('button', { name: /Appel fournisseur/ }).click();
  await expect(page.getByRole('dialog', { name: 'Appel fournisseur' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Appel fournisseur' })).toHaveCount(0);
});

for (const theme of ['dark', 'light'] as const)
  for (const [name, path] of [
    ['week', '/calendar?week=2026-12-23'],
    ['month', '/calendar?week=2026-12-23&view=month'],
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
