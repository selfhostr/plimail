// The agenda (week view) against apps/web/e2e/mockups/Agenda.dc.html at 1440×900, with the mockup's week from fixtures.
// What the app adds on purpose is masked out of both images (see MASK below); everything else, to 1 %.
import { expect, test } from '@playwright/test';
import { PNG } from 'pngjs';
import { compare, maskOut, openMockup, type Rect } from './visual.ts';

/** Largest share of differing pixels accepted between the app and the mockup. */
const MAX_DIFF_RATIO = Number(process.env.CALENDAR_MAX_DIFF_RATIO ?? 0.01);
const NOW = new Date('2026-12-01T14:20:00+01:00'); // Tuesday of the mockup's week, 14:20

// Added after the mockup, on the user's request, and not drawn by it: the toolbar's Liste view, print and
// search buttons, the colour and menu of each calendar in the left column, the events tinted with their
// calendar's colour (the mockup draws them all grey), and the hours past 19:00 (the mockup stops there, the
// app scrolls the whole day).
const MASK: Rect[] = [
  { x: 520, y: 0, width: 920, height: 56 },
  { x: 0, y: 285, width: 261, height: 140 },
  { x: 261, y: 800, width: 1179, height: 100 },
];

test('the week view matches the Agenda mockup', async ({ page }) => {
  await openMockup(page, 'Agenda.dc.html');
  const mockup = await page.screenshot();

  await page.clock.setFixedTime(NOW);
  await page.goto('/calendar?week=2026-11-30');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('button', { name: /Déjeuner Sophie/ })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Maintenant, 14:20' })).toBeAttached();
  const events = await page
    .getByRole('region', { name: 'Semaine' })
    .getByRole('button')
    .evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      }),
    );
  const app = await page.screenshot();

  const masks = [...MASK, ...events];
  const expected = PNG.sync.read(mockup);
  const actual = PNG.sync.read(app);
  maskOut(expected, masks);
  maskOut(actual, masks);
  const { ratio } = compare('calendar', PNG.sync.write(expected), PNG.sync.write(actual));
  expect(ratio).toBeLessThanOrEqual(MAX_DIFF_RATIO);
});
