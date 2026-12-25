// The hours of the week have one height whatever the window: 24 of them scroll, opened on the start of work, and
// the calendars' rows above them never take their room.
import { expect, type Page, test } from '@playwright/test';

const hours = (page: Page) =>
  page.evaluate(() => {
    const body = document.querySelector<HTMLElement>('[data-print-body]');
    const scroller = body?.parentElement;
    if (!body || !scroller) return null;
    return { height: body.offsetHeight, shown: scroller.clientHeight, at: scroller.scrollTop };
  });

test('the hours keep their height in any window', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T10:00:00+01:00'));
  for (const height of [900, 1400]) {
    await page.setViewportSize({ width: 1440, height });
    await page.goto('/calendar?week=2026-11-30');
    await expect(page.getByRole('button', { name: /Déjeuner Sophie/ })).toBeVisible();
    const found = await hours(page);
    expect(found?.height).toBe(1512);
    expect(found?.shown).toBeGreaterThan(400);
    expect(found?.at).toBe(Math.min(504, 1512 + 8 - (found?.shown ?? 0)));
  }
  await page.screenshot({ path: 'test-results/calendar-hours.png' });
});
