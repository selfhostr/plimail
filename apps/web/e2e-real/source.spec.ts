// "Afficher la source" against the real API: the raw message comes from IMAP, not from the mock handlers.
import { expect, row, test } from './fixtures.ts';

async function openSource(
  page: import('@playwright/test').Page,
  mailbox: Parameters<Parameters<typeof test>[2]>[0]['mailbox'],
  text: string,
) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`${e.name}: ${e.message}\n${e.stack ?? ''}`));
  const m = mailbox.mail({ subject: 'Source à afficher', from: 'Alice Martin <alice@example.test>', text });
  await mailbox.append('INBOX', m);
  await mailbox.waitListed([m]);

  await page.goto(`/mail/${mailbox.accountId}/INBOX`);
  await row(page, m.subject).getByRole('link').click();
  const pane = page.getByRole('region', { name: 'Lecture' });
  await expect(pane.getByRole('heading', { name: m.subject })).toBeVisible();
  await pane.getByRole('button', { name: "Plus d'actions" }).click();
  await page.getByRole('menuitem', { name: /Afficher la source/ }).click();
  const source = page.getByRole('region', { name: 'Source du message' });
  await expect(source).toBeVisible();
  await expect(source).toContainText('Message-ID:');
  return { source, errors };
}

test('la source d’un mail s’affiche depuis le menu « … » sans erreur', async ({ page, mailbox }) => {
  const { errors } = await openSource(page, mailbox, 'Bonjour, voici le texte du message.');
  expect(errors).toEqual([]);
});

test('la source d’un gros mail est coupée à 512 Ko, avec sa note, sans erreur', async ({ page, mailbox }) => {
  const { errors } = await openSource(page, mailbox, 'Ligne de texte accentuée é à ü. '.repeat(30_000));
  await expect(page.getByText(/Affichage limité aux 512 premiers Ko/)).toBeVisible();
  expect(errors).toEqual([]);
});
