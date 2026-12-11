// Transférer a mail that carries a PDF and shows a logo by cid: what reaches Mailpit has the PDF as a file and the
// logo inline, under the Content-ID of the original, with the quoted HTML pointing at it. The lab's SMTP is Mailpit.
import { randomBytes } from 'node:crypto';
import { lab } from '@plimail/lab';
import { expect, test } from './fixtures.ts';
import type { Mail } from './mailbox.ts';

// A 1x1 PNG and a small PDF.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const CID = 'logo-transfert@orig.example';

const b64 = (b: Buffer) => b.toString('base64').replace(/.{1,76}/g, '$&\r\n');

/** As Thunderbird writes one: the HTML and its logo in related, the PDF beside them in mixed. */
function mailWithFiles(to: string, subject: string): Mail {
  const messageId = `<web-e2e-${randomBytes(6).toString('hex')}@plimail.test>`;
  const raw = [
    'From: Alice Martin <alice@example.test>',
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="mix"',
    '',
    '--mix',
    'Content-Type: multipart/related; boundary="rel"',
    '',
    '--rel',
    'Content-Type: multipart/alternative; boundary="alt"',
    '',
    '--alt',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Bonjour, la facture est jointe.',
    '--alt',
    'Content-Type: text/html; charset=utf-8',
    '',
    `<p>Bonjour, la facture est jointe.</p><p><img src="cid:${CID}" alt="logo" width="1" height="1"></p>`,
    '--alt--',
    '--rel',
    'Content-Type: image/png; name="logo.png"',
    'Content-Transfer-Encoding: base64',
    `Content-ID: <${CID}>`,
    'Content-Disposition: inline; filename="logo.png"',
    '',
    b64(PNG),
    '--rel--',
    '--mix',
    'Content-Type: application/pdf; name="facture.pdf"',
    'Content-Transfer-Encoding: base64',
    'Content-Disposition: attachment; filename="facture.pdf"',
    '',
    b64(PDF),
    '--mix--',
    '',
  ].join('\r\n');
  return { subject, messageId, raw: Buffer.from(raw, 'utf8') };
}

type Part = { FileName: string; ContentType: string; ContentID: string; PartID: string };
type Detail = { HTML: string; Attachments: Part[]; Inline: Part[] };

async function inMailpit(subject: string): Promise<string[]> {
  const res = await fetch(
    `${lab.mailpitApi}/api/v1/search?query=${encodeURIComponent(`subject:"${subject}"`)}`,
  );
  if (!res.ok) return [];
  return ((await res.json()) as { messages: { ID: string }[] }).messages.map((m) => m.ID);
}

test('transférer un mail garde son PDF et son image intégrée, sous le Content-ID d’origine', async ({
  page,
  mailbox,
}) => {
  const subject = `Facture ${randomBytes(3).toString('hex')}`;
  const mail = mailWithFiles(mailbox.address, subject);
  await mailbox.append('INBOX', mail);
  const [id] = await mailbox.waitListed([mail]);

  await page.goto(`/mail/${mailbox.accountId}/INBOX?m=${id}`);
  const reading = page.getByRole('region', { name: 'Lecture' });
  await expect(reading.getByRole('heading', { name: subject })).toBeVisible();
  await reading.getByRole('button', { name: 'Répondre', exact: true }).first().click();
  await page.getByRole('menuitem', { name: 'Transférer', exact: true }).click();

  const pane = page.getByRole('region', { name: 'Transfert' });
  // The PDF is a chip that could be removed; the logo of the quote is not a file.
  const files = pane.getByRole('list', { name: 'Pièces jointes' });
  await expect(files).toContainText('facture.pdf');
  await expect(files.getByRole('listitem')).toHaveCount(1);
  await pane.getByRole('combobox', { name: 'À' }).fill('destinataire@example.test');
  await page.keyboard.press('Enter');
  await expect(pane.getByRole('button', { name: 'Retirer destinataire@example.test' })).toBeVisible();
  await pane.getByRole('button', { name: /^Envoyer/ }).click();

  const fwd = `Fwd: ${subject}`;
  await expect.poll(async () => (await inMailpit(fwd)).length, { timeout: 40_000 }).toBe(1);
  const [mpId] = await inMailpit(fwd);
  const res = await fetch(`${lab.mailpitApi}/api/v1/message/${mpId}`);
  const detail = (await res.json()) as Detail;
  expect(detail.Attachments.map((a) => [a.FileName, a.ContentType])).toEqual([
    ['facture.pdf', 'application/pdf'],
  ]);
  expect(detail.Inline.map((a) => [a.ContentType, a.ContentID])).toEqual([['image/png', CID]]);
  expect(detail.HTML).toContain(`cid:${CID}`);
  expect(detail.HTML).toContain('la facture est jointe');

  // The bytes are the original's, read from the mail server, not something else.
  const part = await fetch(`${lab.mailpitApi}/api/v1/message/${mpId}/part/${detail.Inline[0]?.PartID}`);
  expect(Buffer.from(await part.arrayBuffer()).equals(PNG)).toBe(true);
  const pdf = await fetch(`${lab.mailpitApi}/api/v1/message/${mpId}/part/${detail.Attachments[0]?.PartID}`);
  expect(Buffer.from(await pdf.arrayBuffer()).equals(PDF)).toBe(true);
});
