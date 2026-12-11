// The paperclip on the list row of a mail with files: a thread shows it when any of its messages has some.
import { expect, test } from '@playwright/test';

test('a mail with files shows a paperclip on its row, one without shows none', async ({ page }) => {
  await page.goto('/mail');
  const list = page.getByRole('region', { name: 'Liste des mails' });
  const thread = list.getByRole('link', {
    name: /^Mathieu, moi, Re: shadow run G3, Conversation de 3 mails, .*avec pièces jointes/,
  });
  await expect(thread).toBeVisible();
  const row = list.locator('[data-row]').filter({
    has: page.getByRole('link', { name: /^Mathieu, moi, Re: shadow run G3/ }),
  });
  const clip = row.locator('[data-clip]');
  await expect(clip).toBeVisible();
  await expect(clip).toHaveAttribute('aria-label', 'Pièces jointes');
  const box = await clip.locator('svg').boundingBox();
  expect(Math.round(box?.width ?? 0)).toBe(14);
  const bank = list.locator('[data-row]').filter({
    has: page.getByRole('link', { name: /^Banque Raiffeisen, Calendrier de l'Avent/ }),
  });
  await expect(bank).toBeVisible();
  await expect(bank.locator('[data-clip]')).toHaveCount(0);
});
