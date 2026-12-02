// The agenda (week view) against docs/design/Agenda.dc.html at 1440×900.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { openMockup, outDir, sideBySide } from './visual.ts';

const require = createRequire(import.meta.url);

/** Largest share of differing pixels accepted between the app and the mockup. */
// The mockup draws every event grey; the app tints them with their calendar's color on purpose.
const MAX_DIFF_RATIO = Number(process.env.CALENDAR_MAX_DIFF_RATIO ?? 0.07);
const NOW = new Date('2026-12-01T14:20:00+01:00'); // Tuesday of the mockup's week, 14:20

test('the week view matches the Agenda mockup', async ({ page }) => {
  mkdirSync(outDir, { recursive: true });
  await openMockup(page, 'Agenda.dc.html');
  const expected = PNG.sync.read(await page.screenshot());

  await page.clock.setFixedTime(NOW);
  await page.goto('/calendar?week=2026-11-30');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('button', { name: /Déjeuner Sophie/ })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Maintenant, 14:20' })).toBeAttached();
  const actual = PNG.sync.read(await page.screenshot());

  expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
  const { width, height } = expected;
  const diff = new PNG({ width, height });
  const differing = pixelmatch(expected.data, actual.data, diff.data, width, height, { threshold: 0.1 });
  const ratio = differing / (width * height);

  writeFileSync(join(outDir, 'calendar-mockup.png'), PNG.sync.write(expected));
  writeFileSync(join(outDir, 'calendar-app.png'), PNG.sync.write(actual));
  writeFileSync(join(outDir, 'calendar-diff.png'), PNG.sync.write(diff));
  writeFileSync(
    join(outDir, 'calendar-side-by-side.png'),
    PNG.sync.write(sideBySide([expected, actual, diff])),
  );
  writeFileSync(
    join(outDir, 'calendar-result.json'),
    `${JSON.stringify({ width, height, differing, ratio }, null, 2)}\n`,
  );
  console.log(`agenda: ${differing} of ${width * height} pixels differ (${(ratio * 100).toFixed(3)} %)`);

  expect(ratio).toBeLessThanOrEqual(MAX_DIFF_RATIO);
});

test('axe finds no violation with the week loaded and an event open', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto('/calendar?week=2026-11-30');
  await page.getByRole('button', { name: /Dentiste/ }).click();
  await expect(page.getByRole('dialog', { name: 'Dentiste' })).toBeVisible();
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
  expect(violations).toEqual([]);
});
