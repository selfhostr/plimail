// The agenda's week view at 1440×900 with the mockup's week from fixtures: the hour grid, the strip of the
// events after the working hours, the current-time line, and the cards inside the viewport.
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
  // 08:00 to 18:00 share the height the window leaves them, and an hour is never less than 60 px.
  const hour = (t?.height ?? 0) / 10;
  expect(hour).toBeGreaterThanOrEqual(60);
  // Monday 09:00 and Tuesday 12:00: one hour and four hours under the top, each card 2 px inside its slot.
  expect((lunchBox?.y ?? 0) - (t?.y ?? 0)).toBeCloseTo(4 * hour + 2, 0);
  expect((review?.y ?? 0) - (m?.y ?? 0)).toBeCloseTo(hour + 2, 0);
  // The weekend columns are narrower than a weekday's.
  const sunday = await page.locator('[data-day="2026-12-06"]').boundingBox();
  expect((sunday?.width ?? 0) / (t?.width ?? 1)).toBeCloseTo(0.64, 1);
  // 18:00 on Friday is after the hours on show: a chip in the strip under the grid.
  await expect(page.locator('[data-strip="after"]').getByRole('button', { name: /Sport/ })).toBeVisible();
  const view = page.viewportSize();
  const strip = await page.locator('[data-strip="after"]').boundingBox();
  expect((strip?.y ?? 0) + (strip?.height ?? 0)).toBeLessThanOrEqual(view?.height ?? 900);
});
