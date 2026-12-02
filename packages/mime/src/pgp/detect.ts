// Recognizing OpenPGP mail. The server only recognizes it and hands out the raw pieces: decrypting
// and verifying happen in the browser, which alone holds the private keys (the old backend worked
// the same way).
//
// PGP/MIME (RFC 3156) counts only at the root of the message: an encrypted or signed part inside an
// ordinary message (a forwarded one, one a mailing list wrapped with a footer) is that message's
// content, and treating the whole message as protected would hide everything around it.
// Inline PGP counts only when the text body starts with the armored block: a block quoted in a reply
// or pasted halfway down is just text.
import { readHeaders } from '../parse/headers.ts';
import { bodyOf, paramBoundary, splitMultipart } from '../parse/parts.ts';
import { dearmor } from './packets.ts';

export type PgpKind = 'encrypted' | 'signed' | 'inline-encrypted' | 'inline-signed';

export type PgpInfo =
  | {
      /** RFC 3156 multipart/encrypted: part 1 is the version part, `encryptedPartId` the ciphertext. */
      kind: 'encrypted';
      encryptedPartId: string;
      /** The ciphertext part decoded (normally an armored PGP MESSAGE); null when it is missing. */
      ciphertext: string | null;
      /** The ciphertext is a well-formed armored block (checksum included when present). */
      armorValid: boolean;
    }
  | {
      /** RFC 3156 multipart/signed with an application/pgp-signature. */
      kind: 'signed';
      signedPartId: string;
      /** The signed MIME entity exactly as sent, headers included, line ends made CRLF: what the signature covers. */
      signedData: Uint8Array | null;
      signaturePartId: string;
      signature: string | null;
      micalg: string | null;
      armorValid: boolean;
    }
  | {
      /** A text body that is an armored PGP MESSAGE or PGP SIGNED MESSAGE, from BEGIN to END line. */
      kind: 'inline-encrypted' | 'inline-signed';
      armored: string;
      armorValid: boolean;
    };

/** What the list shows for an encrypted message instead of ciphertext; also how a stored body says "encrypted". */
export const PGP_ENCRYPTED_SNIPPET = '-----BEGIN PGP MESSAGE-----';

const param = (contentType: string, name: string): string | null => {
  const m = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(contentType);
  return m ? (m[1] ?? m[2] ?? null) : null;
};

const mediaType = (contentType: string | undefined) =>
  (contentType ?? 'text/plain').split(';')[0]?.trim().toLowerCase() ?? '';

/** PGP/MIME kind from a root content type and its parameters (an IMAP BODYSTRUCTURE root, say). */
export function pgpKindOfStructure(node: {
  type?: string | null;
  parameters?: Record<string, string> | null;
}): 'encrypted' | 'signed' | null {
  const type = (node.type ?? '').toLowerCase();
  const protocol = (node.parameters?.protocol ?? '').toLowerCase();
  if (type === 'multipart/encrypted' && protocol === 'application/pgp-encrypted') return 'encrypted';
  if (type === 'multipart/signed' && protocol === 'application/pgp-signature') return 'signed';
  return null;
}

const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder();

function decodedContent(part: Uint8Array): string {
  const h = readHeaders(part);
  const body = bodyOf(part);
  const cte = h.get('content-transfer-encoding')?.trim().toLowerCase();
  if (cte === 'base64')
    return utf8.decode(Buffer.from(latin1.decode(body).replace(/[^A-Za-z0-9+/=]/g, ''), 'base64'));
  if (cte === 'quoted-printable') {
    const qp = latin1
      .decode(body)
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    return utf8.decode(Buffer.from(qp, 'latin1'));
  }
  return utf8.decode(body);
}

const crlf = (bytes: Uint8Array): Uint8Array =>
  Buffer.from(latin1.decode(bytes).replace(/\r?\n/g, '\r\n'), 'latin1');

/** The text is one well-formed armored block, with nothing around it. */
function armorOk(text: string | null): boolean {
  const s = text?.trim();
  if (!s?.startsWith('-----BEGIN PGP ') || !s.endsWith('-----')) return false;
  try {
    dearmor(s);
    return true;
  } catch {
    return false;
  }
}

/** The root's PGP/MIME structure, or null. */
export function detectPgpMime(raw: Uint8Array): PgpInfo | null {
  const h = readHeaders(raw);
  const ct = h.get('content-type')?.split('\n')[0] ?? '';
  const kind = pgpKindOfStructure({
    type: mediaType(ct),
    parameters: { protocol: param(ct, 'protocol') ?? '' },
  });
  if (!kind) return null;
  const boundary = paramBoundary(ct);
  const parts = boundary ? splitMultipart(bodyOf(raw), boundary).parts : [];
  const second = parts[1];
  if (kind === 'encrypted') {
    const ciphertext = second ? decodedContent(second) : null;
    return { kind, encryptedPartId: '2', ciphertext, armorValid: armorOk(ciphertext) };
  }
  const first = parts[0];
  const signature =
    second && mediaType(readHeaders(second).get('content-type')) === 'application/pgp-signature'
      ? decodedContent(second)
      : null;
  return {
    kind,
    signedPartId: '1',
    signedData: first ? crlf(first) : null,
    signaturePartId: '2',
    signature,
    micalg: param(ct, 'micalg')?.toLowerCase() ?? null,
    armorValid: armorOk(signature),
  };
}

const INLINE = [
  { kind: 'inline-encrypted', begin: '-----BEGIN PGP MESSAGE-----', end: '-----END PGP MESSAGE-----' },
  { kind: 'inline-signed', begin: '-----BEGIN PGP SIGNED MESSAGE-----', end: '-----END PGP SIGNATURE-----' },
] as const;

/** Inline PGP: a text body that starts with an armored block and has its END line. */
export function detectInlinePgp(text: string | null | undefined): PgpInfo | null {
  const s = (text ?? '').trimStart();
  for (const { kind, begin, end } of INLINE) {
    if (!s.startsWith(begin)) continue;
    const at = s.indexOf(end);
    if (at < 0) return null;
    const armored = s.slice(0, at + end.length);
    let armorValid: boolean;
    if (kind === 'inline-signed') {
      // The cleartext is not armor; its signature block is.
      const sig = armored.indexOf('-----BEGIN PGP SIGNATURE-----');
      armorValid =
        sig > 0 && /^Hash: /m.test(armored.slice(begin.length, sig)) && armorOk(armored.slice(sig));
    } else armorValid = armorOk(armored);
    return { kind, armored, armorValid };
  }
  return null;
}

/**
 * What the old message body API reported as `pgp`. A signed text next to an HTML body is not a
 * signed message: the HTML is what the reader shows, and nothing signs it. A signature attachment
 * on a message that is otherwise plain still gets the "signed" line, checked by the browser.
 */
export function pgpBodyKind(message: {
  pgp: PgpInfo | null;
  html: string | null;
  attachments: { contentType: string }[];
}): 'encrypted' | 'signed' | null {
  const kind = message.pgp?.kind;
  if (kind === 'encrypted' || kind === 'inline-encrypted') return 'encrypted';
  if (kind === 'signed') return 'signed';
  if (kind === 'inline-signed') return message.html ? null : 'signed';
  return message.attachments.some((a) => a.contentType.toLowerCase() === 'application/pgp-signature')
    ? 'signed'
    : null;
}
