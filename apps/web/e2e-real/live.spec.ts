// Parcours 2: a message delivered while the page is open shows up without a reload, through IDLE on the
// server side and the /ws push on the page. No sync is asked for here: only the live path can bring it.
import { expect, inboxLink, row, test } from './fixtures.ts';

/** Longest wait between the APPEND on the server and the row in the list. */
const LIVE_MAX_MS = 10_000;

test(`un mail livré pendant que la page est ouverte apparaît sans recharger, en moins de ${LIVE_MAX_MS / 1000} s`, async ({
  page,
  mailbox,
}) => {
  const first = mailbox.mail({ subject: 'Déjà là' });
  await mailbox.append('INBOX', first);
  await mailbox.waitListed([first]);

  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  await expect(row(page, first.subject)).toBeVisible();
  await expect(inboxLink(page, '1 non lu')).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { e2eSamePage: boolean }).e2eSamePage = true;
  });
  // Let the socket connect and the account settle into IDLE before the delivery.
  await page.waitForTimeout(2_000);

  const fresh = mailbox.mail({ subject: 'Arrivé en direct', from: 'Chloé <chloe@example.test>' });
  const sent = Date.now();
  await mailbox.append('INBOX', fresh);
  await expect(row(page, fresh.subject)).toBeVisible({ timeout: LIVE_MAX_MS });
  test.info().annotations.push({ type: 'délai', description: `${Date.now() - sent} ms` });

  await expect(row(page, fresh.subject)).toHaveAttribute('data-unread', 'true');
  await expect(inboxLink(page, '2 non lus')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { e2eSamePage?: boolean }).e2eSamePage)).toBe(true);
});
