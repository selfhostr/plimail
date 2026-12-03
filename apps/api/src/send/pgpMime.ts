// RFC 3156 section 4: the message's own headers (as nodemailer writes and encodes them) over a
// multipart/encrypted body of two parts, the version and the ciphertext the browser made. The subject stays
// in the clear in the outer headers; the browser puts it, with From, To and Cc, inside the encryption too.
import { randomBytes } from 'node:crypto';
import { renderRaw, type SmtpSend } from '@plimail/smtp';

type MailOptions = Parameters<SmtpSend>[0];

/**
 * `mail` rendered with its Content-Type and body replaced. Bcc is dropped from the headers: this is also what
 * goes over SMTP, and the envelope (not a header) says who gets a blind copy. `armored` has CRLF line ends.
 */
export async function renderPgpMime(mail: MailOptions, armored: string): Promise<Buffer> {
  const rendered = (await renderRaw({ ...mail, text: '', html: undefined, attachments: [] })).toString(
    'latin1',
  );
  const end = rendered.indexOf('\r\n\r\n');
  if (end < 0) throw new Error('could not render the headers');
  const kept = rendered
    .slice(0, end)
    .split(/\r\n(?![ \t])/)
    .filter((f) => !/^(content-type|content-transfer-encoding|mime-version|bcc):/i.test(f));
  const boundary = `----=_pgp_${randomBytes(12).toString('hex')}`;
  const body = [
    'This is an OpenPGP/MIME encrypted message (RFC 4880 and 3156)',
    `--${boundary}`,
    'Content-Type: application/pgp-encrypted',
    'Content-Description: PGP/MIME version identification',
    '',
    'Version: 1',
    '',
    `--${boundary}`,
    'Content-Type: application/octet-stream; name="encrypted.asc"',
    'Content-Description: OpenPGP encrypted message',
    'Content-Disposition: inline; filename="encrypted.asc"',
    '',
    armored.replace(/\r\n$/, ''),
    `--${boundary}--`,
    '',
  ].join('\r\n');
  const contentType = `Content-Type: multipart/encrypted; protocol="application/pgp-encrypted";\r\n boundary="${boundary}"`;
  return Buffer.from(`${[...kept, 'MIME-Version: 1.0', contentType].join('\r\n')}\r\n\r\n${body}`, 'latin1');
}
