// In Envoyés the row's avatar is the recipient's favicon, not the domain of our own mailbox; a thread still
// shows each message's own sender.
import { expect, test } from '@playwright/test';

const PERSO = '00000000-0000-4000-8000-000000000101';

test('a sent row wears the first recipient’s favicon', async ({ page }) => {
  await page.goto(`/mail/${PERSO}/Sent`);
  const list = page.getByRole('region', { name: 'Liste des mails' });
  const row = list.locator('[data-row]').filter({
    has: page.getByRole('link', { name: /^Banque Raiffeisen, Ma demande de carte/ }),
  });
  await expect(row).toBeVisible();
  await expect(row.locator('img')).toHaveAttribute('src', '/api/sender-favicons/raiffeisen.ch');
});

test('in a thread each message keeps its sender’s avatar', async ({ page }) => {
  await page.goto('/mail');
  const link = page.getByRole('link', { name: /^Mathieu, moi, Re: shadow run G3/ });
  await link.click();
  const reading = page.getByRole('region', { name: 'Lecture' });
  // The message shown has the initial of its own sender, not the favicon or the recipient of the list row.
  await expect(reading.getByText('M', { exact: true }).first()).toBeVisible();
  await expect(reading.locator('img[src*="sender-favicons"]')).toHaveCount(0);
});
