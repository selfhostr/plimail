// Undo in a message window of its own: the window waits for the server's answer and has the message again.
import { expect, test } from '@playwright/test';

test('undo in the window of its own brings the message back in it, however slow the server is', async ({
  page,
  context,
}) => {
  await page.goto('/mail');
  const opened = context.waitForEvent('page');
  // Opened by a script, as the app does: only such a window can close itself.
  await page.evaluate(() => void window.open('/compose?new=1', '_blank', 'width=900,height=800'));
  const popup = await opened;
  // Slower than the close of a window that thinks it is done.
  await popup.addInitScript(() => {
    const real = window.fetch;
    window.fetch = async (...args) => {
      const url = args[0] instanceof Request ? args[0].url : String(args[0]);
      if (/cancel/.test(url)) await new Promise((r) => setTimeout(r, 1_500));
      return real(...args);
    };
  });
  await popup.reload();
  const body = popup.getByRole('textbox', { name: 'Corps du message' });
  await expect(body).toBeVisible();
  await popup.getByRole('combobox', { name: 'À', exact: true }).fill('ann@example.org');
  await popup.keyboard.press('Enter');
  await popup.getByRole('textbox', { name: 'Objet' }).fill('Devis');
  await body.fill('Le texte à ne pas perdre');
  await popup.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await popup.getByRole('button', { name: "Annuler l'envoi" }).click();
  await popup.waitForTimeout(3_000).catch(() => {});
  expect(popup.isClosed()).toBe(false);
  await expect(body).toContainText('Le texte à ne pas perdre');
});
