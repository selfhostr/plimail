// The file type icons: a page with a band in the colour of its family and the extension, in the attachments
// view, in the reading pane and in Écrire. No product logo, no bare extension text.
import { expect, test } from '@playwright/test';

test('the attachments view draws one icon per family of file, with its extension', async ({ page }) => {
  await page.goto('/mail/attachments');
  const list = page.getByRole('list', { name: 'Liste des pièces jointes' });
  await expect(list).toBeVisible();
  for (const [kind, label] of [
    ['pdf', 'PDF'],
    ['image', 'JPG'],
    ['sheet', 'XLSX'],
    ['archive', 'ZIP'],
    ['doc', 'DOCX'],
  ] as const) {
    // Another file of the family may come first (a .docm beside the .docx): look for this extension.
    const icon = list
      .locator(`svg[data-file-icon][data-kind="${kind}"]`)
      .filter({ has: page.locator('text', { hasText: new RegExp(`^${label}$`) }) })
      .first();
    await expect(icon, kind).toBeVisible();
  }
  // Each family has its own colour on the band.
  const fills = await list
    .locator('svg[data-file-icon] rect')
    .evaluateAll((rects) => [...new Set(rects.map((r) => getComputedStyle(r).fill))]);
  expect(fills.length).toBeGreaterThanOrEqual(4);
});

test('the reading pane shows the icon of each attached file', async ({ page }) => {
  await page.goto('/mail');
  await page
    .getByRole('link', { name: /shadow run G3/ })
    .first()
    .click();
  const files = page.getByRole('list', { name: 'Pièces jointes' });
  await expect(files.locator('svg[data-file-icon][data-kind="pdf"]').first()).toBeVisible();
  await expect(files.locator('svg[data-file-icon][data-kind="text"] text').first()).toHaveText('LOG');
});
