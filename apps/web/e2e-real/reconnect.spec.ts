// Parcours 6: the API restarts while the page is open. The page says it is reconnecting, comes back by
// itself, and then shows the server's state: what changed meanwhile is there and nothing was lost.
import { expect, row, test, toggleStar } from './fixtures.ts';

test("l'API redémarre pendant que la page est ouverte : bandeau Reconnexion, puis retour à l'état du serveur", async ({
  page,
  mailbox,
  stack,
}) => {
  const starred = mailbox.mail({ subject: 'À garder', from: 'Alice <alice@example.test>' });
  const readElsewhere = mailbox.mail({ subject: 'Lu sur le téléphone', from: 'Bob <bob@example.test>' });
  await mailbox.append('INBOX', starred);
  await mailbox.append('INBOX', readElsewhere);
  await mailbox.waitListed([starred, readElsewhere]);

  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  await expect(row(page, readElsewhere.subject)).toHaveAttribute('data-unread', 'true');
  await page.evaluate(() => {
    (window as unknown as { e2eSamePage: boolean }).e2eSamePage = true;
  });

  // A change made just before the cut must survive it.
  await toggleStar(page, starred.subject);
  await expect
    .poll(async () => (await mailbox.locate(starred.messageId)).map((l) => l.flags.includes('\\Flagged')))
    .toEqual([true]);

  await stack.api.stop();
  const banner = page.getByRole('status').filter({ hasText: 'Reconnexion…' });
  await expect(banner).toBeVisible({ timeout: 15_000 });

  // Meanwhile the mailbox moves on without Plimail: new mail, and a message read in another client.
  const arrived = mailbox.mail({ subject: 'Arrivé pendant la coupure', from: 'Chloé <chloe@example.test>' });
  await mailbox.append('INBOX', arrived);
  await mailbox.imap(async (c) => {
    const lock = await c.getMailboxLock('INBOX');
    try {
      const uids =
        (await c.search({ header: { 'message-id': readElsewhere.messageId } }, { uid: true })) || [];
      await c.messageFlagsAdd(uids, ['\\Seen'], { uid: true });
    } finally {
      lock.release();
    }
  });

  await stack.api.start();
  // The socket comes back on its own (backoff at most 30 s), and the page reloads its data from the API.
  await expect(banner).toBeHidden({ timeout: 45_000 });
  await expect(row(page, arrived.subject)).toBeVisible({ timeout: 30_000 });
  await expect(row(page, readElsewhere.subject)).not.toHaveAttribute('data-unread', { timeout: 30_000 });
  await expect(row(page, starred.subject)).toHaveAttribute('data-starred', 'true');
  await expect(page.getByRole('region', { name: 'Liste des mails' }).locator('[data-row]')).toHaveCount(3);
  expect(await page.evaluate(() => (window as unknown as { e2eSamePage?: boolean }).e2eSamePage)).toBe(true);

  // The server agrees: all three in INBOX, flags as left.
  const flags = async (messageId: string) =>
    (await mailbox.locate(messageId)).map((l) => [l.folder, l.flags]);
  expect(await flags(starred.messageId)).toEqual([['INBOX', ['\\Flagged']]]);
  expect(await flags(readElsewhere.messageId)).toEqual([['INBOX', ['\\Seen']]]);
  expect(await flags(arrived.messageId)).toEqual([['INBOX', []]]);
});
