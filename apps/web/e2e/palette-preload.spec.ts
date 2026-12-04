// Ctrl K right after the page loads: the palette is a chunk of its own, and it used to be fetched only when
// first asked for (the idle preload comes seconds later), so a first press on a cold cache showed nothing for a
// moment, and looked like it had done nothing. The chunk is now fetched as the app frame mounts.
import { expect, test } from '@playwright/test';

test('the palette chunk is fetched with the app frame, and Ctrl K opens it', async ({ page }) => {
  const chunks: string[] = [];
  page.on('request', (r) => {
    if (/CommandPalette[^/]*\.js/.test(r.url())) chunks.push(r.url());
  });
  await page.goto('/mail');
  await expect(page.getByRole('main')).toBeVisible();
  // Well before the idle preload (2 s after start).
  await expect.poll(() => chunks.length, { timeout: 1500 }).toBeGreaterThan(0);
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog', { name: 'Palette de commandes' })).toBeVisible();
});
