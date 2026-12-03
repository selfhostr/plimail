// Attachment previews in the full Chromium (the headless shell has no PDF viewer): an image, and a PDF in
// a frame of its own.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

test.use({ channel: 'chromium' });

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'mail-extras');
const THREAD = '00000000-0000-4000-8000-000000007001';

test('previews an image, and a PDF from the inline attachment route', async ({ page }) => {
  mkdirSync(outDir, { recursive: true });
  await page.clock.setFixedTime(new Date('2026-11-30T12:00:00+01:00'));
  await page.goto(`/mail?m=${THREAD}`);
  const files = page.getByRole('list', { name: 'Pièces jointes' });
  await files.getByRole('link', { name: /capture\.png/ }).click();
  const image = page.getByRole('dialog', { name: 'capture.png' });
  await expect(image.getByRole('img', { name: 'capture.png' })).toBeVisible();
  await image.getByRole('button', { name: 'Fermer' }).click();

  await files.getByRole('link', { name: /rapport-shadow-run\.pdf/ }).click();
  const frame = page.getByRole('dialog', { name: 'rapport-shadow-run.pdf' }).locator('iframe');
  await expect(frame).toHaveAttribute('src', `/api/mail/messages/${THREAD}/attachments/2?inline=1`);

  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const axe = (
      window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: unknown[] }> } }
    ).axe;
    return (await axe.run(document, { iframes: false })).violations;
  });
  expect(violations).toEqual([]);
  await page.waitForTimeout(1000);
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: join(outDir, 'pdf-preview.png') });
});
