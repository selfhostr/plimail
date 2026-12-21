// The week fills the height of the window: its hours end where the strip « Après » starts, also once the events are
// in (they add lines above and below the grid) and when the window changes height.
import { expect, type Page, test } from '@playwright/test';

const heights = (page: Page) =>
  page.evaluate(() => {
    const body = document.querySelector<HTMLElement>('[data-print-body]');
    const scroller = body?.parentElement;
    if (!body || !scroller) return null;
    return { left: scroller.scrollHeight - scroller.clientHeight, hours: body.offsetHeight };
  });

test('the hours fill the window, with the events and at another height', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/calendar');
  await expect(page.locator('[data-strip="after"] [data-card]').first()).toBeVisible();
  await expect.poll(async () => (await heights(page))?.left).toBe(0);
  const before = (await heights(page))?.hours ?? 0;
  expect(before).toBeGreaterThan(600);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await expect.poll(async () => (await heights(page))?.hours).toBeGreaterThan(before + 150);
  await expect.poll(async () => (await heights(page))?.left).toBe(0);
  // The labels of the strips stay inside the grid.
  for (const which of ['before', 'after']) {
    const label = page.locator(`[data-strip="${which}"] > button`);
    expect(await label.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  }
  await page.screenshot({ path: 'test-results/calendar-fill.png' });
});
