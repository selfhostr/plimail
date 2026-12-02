// Parcours 5: search.messages on the real API. A word of the subject and a from: operator find exactly the
// server's matching messages; a result opens like any message, and reading it sets \Seen on IMAP.
import { expect, row, test } from './fixtures.ts';

test('rechercher trouve les mails du serveur, et un résultat ouvert est marqué lu sur IMAP', async ({
  page,
  mailbox,
}) => {
  const word = `ornithorynque${Date.now().toString(36)}`;
  const hit = mailbox.mail({ subject: `Devis ${word} pour mars`, from: 'Dora <dora@example.test>' });
  const other = mailbox.mail({ subject: `Relance ${word}`, from: 'Eliott <eliott@example.test>' });
  const miss = mailbox.mail({ subject: 'Rien à voir', from: 'Dora <dora@example.test>' });
  for (const m of [hit, other, miss]) await mailbox.append('INBOX', m);
  const [hitId] = await mailbox.waitListed([hit, other, miss]);

  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  await expect(row(page, miss.subject)).toBeVisible();
  const field = page.getByRole('searchbox', { name: 'Rechercher' });
  await field.fill(word);
  await field.press('Enter');
  await expect(page).toHaveURL(new RegExp(`[?&]q=${word}`));
  const rows = page.getByRole('region', { name: 'Liste des mails' }).locator('[data-row]');
  await expect(row(page, hit.subject)).toBeVisible();
  await expect(row(page, other.subject)).toBeVisible();
  await expect(rows).toHaveCount(2);

  // An operator narrows it down to one sender.
  await field.fill(`from:dora ${word}`);
  await field.press('Enter');
  await expect(row(page, other.subject)).toHaveCount(0);
  await expect(rows).toHaveCount(1);

  await row(page, hit.subject).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`[?&]m=${hitId}`));
  await expect(
    page.getByRole('region', { name: 'Lecture' }).getByRole('heading', { name: hit.subject }),
  ).toBeVisible();
  await expect
    .poll(async () => (await mailbox.locate(hit.messageId)).map((l) => l.flags.includes('\\Seen')))
    .toEqual([true]);
  expect((await mailbox.locate(miss.messageId))[0]?.flags).not.toContain('\\Seen');
});
