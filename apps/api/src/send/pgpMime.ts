// RFC 3156: the message's own headers (as nodemailer writes and encodes them) over what the browser made. Encrypted
// (section 4): a multipart/encrypted body of two parts, the version and the ciphertext. Signed (section 5): a
// multipart/signed body of two parts, the MIME entity byte for byte as it was signed, and the detached signature.
// The subject stays in the clear in the outer headers; the browser puts it, with From, To and Cc, inside too.
import { randomBytes } from 'node:crypto';
import { type PgpPayload, renderRaw, type SmtpSend } from '@plimail/smtp';

type MailOptions = Parameters<SmtpSend>[0];

/**
 * `mail` rendered with its Content-Type and body replaced. Bcc is dropped from the headers: this is also what
 * goes over SMTP, and the envelope (not a header) says who gets a blind copy.
 */
export async function renderPgpMime(mail: MailOptions, pgp: PgpPayload): Promise<Buffer> {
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
  if (pgp.kind === 'signed') {
    // The signature covers `content` exactly: the CRLF before the next delimiter belongs to the delimiter.
    const head = Buffer.from(
      `${[...kept, 'MIME-Version: 1.0', `Content-Type: multipart/signed; protocol="application/pgp-signature";\r\n micalg=pgp-sha256; boundary="${boundary}"`].join('\r\n')}\r\n\r\n` +
        'This is an OpenPGP/MIME signed message (RFC 4880 and 3156)\r\n' +
        `--${boundary}\r\n`,
      'latin1',
    );
    const tail = Buffer.from(
      `\r\n--${boundary}\r\n` +
        'Content-Type: application/pgp-signature; name="signature.asc"\r\n' +
        'Content-Description: OpenPGP digital signature\r\n' +
        'Content-Disposition: attachment; filename="signature.asc"\r\n\r\n' +
        `${pgp.signature}\r\n--${boundary}--\r\n`,
      'latin1',
    );
    return Buffer.concat([head, pgp.content, tail]);
  }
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
    pgp.armored.replace(/\r\n$/, ''),
    `--${boundary}--`,
    '',
  ].join('\r\n');
  const contentType = `Content-Type: multipart/encrypted; protocol="application/pgp-encrypted";\r\n boundary="${boundary}"`;
  return Buffer.from(`${[...kept, 'MIME-Version: 1.0', contentType].join('\r\n')}\r\n\r\n${body}`, 'latin1');
}
