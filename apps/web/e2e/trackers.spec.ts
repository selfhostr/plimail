// The trackers count beside the paperclip at the top of an open mail (« 3 traceurs bloqués »), its split by kind
// in the title, and none on a mail without trackers, in dark and light. Captures for the review.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'trackers');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const RECRAFT = '00000000-0000-4000-8000-000000007103';
const SOPHIE = '00000000-0000-4000-8000-000000007104';

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

async function goTo(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

for (const theme of ['dark', 'light'] as const) {
  test(`trackers count, ${theme}`, async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await page.goto('/settings/general');
    if (theme === 'light') {
      await page.getByText('Clair', { exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await page.waitForLoadState('networkidle');
    }
    await goTo(page, `/mail?m=${RECRAFT}`);
    const reading = page.getByRole('region', { name: 'Lecture' });
    const tag = reading.locator('[data-trackers]');
    await expect(tag).toContainText('3 traceurs bloqués');
    await expect(tag).toHaveAttribute('title', /^2 pixels espions, 1 lien de suivi\. /);
    await page.mouse.move(1430, 890);
    await page.screenshot({ path: join(outDir, `reader-${theme}.png`) });
    const header = await reading.locator('[data-sender-row]').first().boundingBox();
    if (header) {
      await page.screenshot({
        path: join(outDir, `header-${theme}.png`),
        clip: { x: header.x - 16, y: header.y - 12, width: header.width + 32, height: header.height + 24 },
      });
    }
    await goTo(page, `/mail?m=${SOPHIE}`);
    await expect(reading.locator('[data-sender-row]').first()).toBeVisible();
    await expect(reading.locator('[data-trackers]')).toHaveCount(0);
  });
}
