// Parcours 3: star, archive and delete from the page; what counts is the IMAP server at the end: the flag is
// there, the message sits in the one folder it should, and no message of the mailbox went missing.
import type { Page } from '@playwright/test';
import { expect, row, test, toggleStar } from './fixtures.ts';
import type { Located, Mail, Mailbox } from './mailbox.ts';

async function seedThree(mailbox: Mailbox) {
  const mails = [
    mailbox.mail({ subject: 'Ordre du jour', from: 'Alice <alice@example.test>', text: 'Points 1 à 3.' }),
    mailbox.mail({
      subject: 'Photos du week-end',
      from: 'Bob <bob@example.test>',
      text: 'Voici les photos.',
    }),
    mailbox.mail({
      subject: 'Rappel facture',
      from: 'Compta <compta@example.test>',
      text: 'Échéance vendredi.',
    }),
  ];
  for (const m of mails) await mailbox.append('INBOX', m);
  const ids = await mailbox.waitListed(mails);
  return { mails, ids };
}

/** Every message is on the server exactly once: nothing lost, nothing duplicated. */
async function expectNoLoss(mailbox: Mailbox, mails: Mail[]) {
  for (const m of mails) {
    const copies: Located[] = await mailbox.locate(m.messageId);
    expect(copies, `${m.subject} on the server`).toHaveLength(1);
  }
}

async function openInbox(page: Page, mailbox: Mailbox, id?: string) {
  await page.goto(`/mail/${mailbox.accountId}/INBOX${id ? `?m=${id}` : ''}`);
}

test('suivre un mail pose \\Flagged sur IMAP, et ne plus le suivre le retire', async ({ page, mailbox }) => {
  const { mails } = await seedThree(mailbox);
  const [target, other] = mails as [Mail, Mail, Mail];
  await openInbox(page, mailbox);

  await toggleStar(page, target.subject);
  await expect
    .poll(async () => (await mailbox.locate(target.messageId)).map((l) => l.flags.includes('\\Flagged')))
    .toEqual([true]);

  // Still starred after a reload: the page reads it back from the server.
  await page.reload();
  await expect(row(page, target.subject)).toHaveAttribute('data-starred', 'true');

  await toggleStar(page, target.subject);
  await expect
    .poll(async () => (await mailbox.locate(target.messageId)).map((l) => l.flags.includes('\\Flagged')))
    .toEqual([false]);
  expect((await mailbox.locate(other.messageId))[0]?.flags).not.toContain('\\Flagged');
  await expectNoLoss(mailbox, mails);
});

test('archiver déplace le mail dans Archive sur IMAP, et lui seul', async ({ page, mailbox }) => {
  const { mails, ids } = await seedThree(mailbox);
  const [target] = mails as [Mail, Mail, Mail];
  await openInbox(page, mailbox, ids[0]);
  const pane = page.getByRole('region', { name: 'Lecture' });
  await expect(pane.getByRole('heading', { name: target.subject })).toBeVisible();

  await pane.getByRole('button', { name: 'Archiver' }).click();
  await expect(row(page, target.subject)).toHaveCount(0);
  await expect
    .poll(async () => (await mailbox.locate(target.messageId)).map((l) => l.folder))
    .toEqual(['Archive']);
  for (const m of mails.slice(1)) {
    expect((await mailbox.locate(m.messageId)).map((l) => l.folder)).toEqual(['INBOX']);
  }
  await expectNoLoss(mailbox, mails);

  // The list read back from the server agrees.
  await page.reload();
  await expect(row(page, mails[1]?.subject ?? '')).toBeVisible();
  await expect(row(page, target.subject)).toHaveCount(0);
});

test('supprimer met le mail dans la corbeille sur IMAP, sans rien perdre', async ({ page, mailbox }) => {
  const { mails, ids } = await seedThree(mailbox);
  const target = mails[1] as Mail;
  await openInbox(page, mailbox, ids[1]);
  const pane = page.getByRole('region', { name: 'Lecture' });
  await expect(pane.getByRole('heading', { name: target.subject })).toBeVisible();

  await pane.getByRole('button', { name: 'Supprimer' }).click();
  await expect(row(page, target.subject)).toHaveCount(0);
  await expect
    .poll(async () => (await mailbox.locate(target.messageId)).map((l) => l.folder))
    .toEqual(['Trash']);
  await expectNoLoss(mailbox, mails);

  await page.reload();
  await expect(row(page, mails[0]?.subject ?? '')).toBeVisible();
  await expect(row(page, target.subject)).toHaveCount(0);
});

test('annuler une suppression remet le mail dans la boîte de réception sur IMAP', async () => {
  test.fixme(
    true,
    "L'annulation d'une suppression (bouton Annuler du bandeau) arrive avec les compléments du Courrier (#242), pas encore sur main.",
  );
});
