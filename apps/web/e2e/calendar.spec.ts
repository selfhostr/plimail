// The agenda's week view at 1440×900 with the mockup's week from fixtures: the 24 hours of one height, the
// current-time line and the cards.
import { expect, test } from '@playwright/test';

const NOW = new Date('2026-12-01T14:20:00+01:00'); // Tuesday of the mockup's week, 14:20

test('the week view lays the week out by hours', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto('/calendar?week=2026-11-30');
  await page.evaluate(() => document.fonts.ready);
  const lunch = page.getByRole('button', { name: /Déjeuner Sophie/ });
  await expect(lunch).toBeVisible();
  await expect(page.getByRole('img', { name: 'Maintenant, 14:20' })).toBeAttached();

  const box = async (name: RegExp) =>
    (await page.getByRole('button', { name }).first().boundingBox()) ?? null;
  const review = await box(/Revue backend/);
  const lunchBox = await lunch.boundingBox();
  expect(review && lunchBox).toBeTruthy();
  const monday = page.locator('[data-day="2026-11-30"]');
  const tuesday = page.locator('[data-day="2026-12-01"]');
  const [m, t] = [await monday.boundingBox(), await tuesday.boundingBox()];
  expect(m && t).toBeTruthy();
  // An hour is 63 px, whatever the window. Monday 09:00 and Tuesday 12:00, each card 2 px inside its slot.
  expect(t?.height).toBe(1512);
  expect((lunchBox?.y ?? 0) - (t?.y ?? 0)).toBeCloseTo(12 * 63 + 2, 0);
  expect((review?.y ?? 0) - (m?.y ?? 0)).toBeCloseTo(9 * 63 + 2, 0);
  // Every day as wide, the weekend too.
  const sunday = await page.locator('[data-day="2026-12-06"]').boundingBox();
  expect((sunday?.width ?? 0) / (t?.width ?? 1)).toBeCloseTo(1, 1);
  // 18:00 on Friday is in the grid like the rest.
  await expect(page.locator('[data-day="2026-12-04"]').getByRole('button', { name: /Sport/ })).toBeAttached();
});
