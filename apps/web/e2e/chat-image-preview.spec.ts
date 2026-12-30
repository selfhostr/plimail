// A picture of the Messagerie opens large, in the middle of the page, over a veil that covers all of it. The photo of
// a person opens from their card in a smaller square, in the middle too: the two once shared their style names.
import { expect, type Locator, type Page, test } from '@playwright/test';

const GENERAL = '00000000-0000-4000-8000-000000007102';

async function openGeneral(page: Page) {
  await page.clock.setFixedTime(new Date('2026-12-17T10:00:00+01:00'));
  await page.goto(`/chat?c=${GENERAL}`);
}

async function box(at: Locator) {
  const b = await at.boundingBox();
  if (!b) throw new Error('not drawn');
  return b;
}

async function expectCentred(page: Page, at: Locator) {
  const size = page.viewportSize();
  if (!size) throw new Error('no viewport');
  const b = await box(at);
  expect(Math.abs(b.x + b.width / 2 - size.width / 2)).toBeLessThan(2);
  expect(Math.abs(b.y + b.height / 2 - size.height / 2)).toBeLessThan(2);
}

for (const [name, viewport] of [
  ['computer', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`a picture opens large in the middle (${name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openGeneral(page);
    await page.getByRole('button', { name: 'Agrandir atelier.png' }).click();
    const dialog = page.getByRole('dialog', { name: 'atelier.png' });
    const picture = dialog.getByRole('img', { name: 'atelier.png' });
    await expect(picture).toBeVisible();
    // The picture of the mock server is 640 px wide: whole on a computer, as wide as a phone lets it be.
    await expect
      .poll(async () => (await box(picture)).width)
      .toBeGreaterThan(Math.min(600, viewport.width - 40));
    await expectCentred(page, dialog);
    if (process.env.CHAT_SHOTS)
      await page.screenshot({ path: `${process.env.CHAT_SHOTS}/preview-${name}.png` });
    // The veil covers the page: a click in its corner closes the picture.
    await page.mouse.click(viewport.width - 5, 5);
    await expect(dialog).toHaveCount(0);
  });
}

test('the photo of a person opens in a square in the middle', async ({ page }) => {
  await openGeneral(page);
  await page.getByRole('button', { name: 'Profil de Théo Rossier' }).first().click();
  await page.getByRole('button', { name: 'Photo de Théo Rossier' }).click();
  const dialog = page.getByRole('dialog', { name: 'Photo de Théo Rossier' });
  await expect(dialog).toBeVisible();
  await expect.poll(async () => (await box(dialog)).width).toBeGreaterThan(290);
  await expectCentred(page, dialog);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
