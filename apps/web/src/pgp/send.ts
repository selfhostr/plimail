// Sending an OpenPGP message from the composer (RFC 3156). The message the user wrote, with its signature, quoted
// text and attachments, becomes one MIME entity here. Encrypted: it is encrypted here to every recipient's key and
// to the sender's own (so the Sent copy stays readable), and signed too when asked; the server gets the ciphertext
// and the envelope, never the text. Signed only: the entity goes as multipart/signed, byte for byte what was signed.
//
// The rule that matters most: with encryption asked for, nothing goes out unencrypted. A recipient without a usable
// key stops the send.
import type { PrivateKey } from 'openpgp';
import type { ComposeDraft, SendBody } from '../screens/compose/draft.ts';
import { sendBody } from '../screens/compose/draft.ts';
import { signatureText } from '../screens/compose/signature.ts';
import { buildMimeEntity, entityBytes } from './mimeBuild.ts';
import { encryptMime, PgpError, signDetached } from './openpgp.ts';
import { pgp } from './strings.ts';

/** Below the 25 MB of an ordinary send: armoring adds a third, and the send route reads 35 MB. */
export const PGP_MAX_ATTACHMENT_BYTES = 24 * 1024 * 1024;

export type PgpSendErrorCode = 'forwarded' | 'tooLarge' | 'missingKeys' | 'noOwnKey' | 'noSigningKey';

export class PgpSendError extends Error {
  readonly code: PgpSendErrorCode;
  constructor(code: PgpSendErrorCode) {
    super(code);
    this.name = 'PgpSendError';
    this.code = code;
  }
}

export type RecipientKeys = Map<string, string[]>;

/** Signature images are links to this server: a recipient could not load them, and they would leak the address. */
const withoutServerImages = (html: string) =>
  html.replace(/<img\b[^>]*\bsrc\s*=\s*["']\/api\/[^"']*["'][^>]*>/gi, '');

/**
 * The quote's inline images are parts of the original the server would fetch: none goes inside an OpenPGP
 * message, so their references go too, rather than show broken.
 */
const withoutCidImages = (html: string) =>
  html.replace(/<img\b[^>]*\bsrc\s*=\s*["']cid:[^"']*["'][^>]*>/gi, '');

/** What the composer would send as the message's body and text: the written part, the signature, then the quote. */
function contents(d: ComposeDraft, signatureHtml: string | null) {
  const signature = d.signature === 'auto' && signatureHtml ? signatureHtml : null;
  const html =
    d.html +
    (signature ? `<div style="margin-top:16px">${withoutServerImages(signature)}</div>` : '') +
    withoutCidImages(d.reply?.quotedBodyHtml ?? '');
  const text =
    d.text + (signature ? `\n\n-- \n${signatureText(signature)}` : '') + (d.reply?.quotedBody ?? '');
  return { html, text };
}

export type PgpSend = {
  sign: boolean;
  encrypt: boolean;
  fromName: string;
  fromEmail: string;
  signatureHtml: string | null;
  /** The user's own public key, so the Sent copy stays readable. */
  ownPublic: string | null;
  /** Unlocked, when `sign`. */
  signingKey: PrivateKey | null;
  /** Armored public key(s) per recipient address (lower case); every recipient must have one when `encrypt`. */
  recipientKeys: RecipientKeys;
};

/** The `mailSend.send` body for an OpenPGP message: the envelope, and the entity inside `pgp`. */
export async function pgpSendBody(d: ComposeDraft, undoSeconds: number, o: PgpSend): Promise<SendBody> {
  if (d.reply?.forwardedAttachments?.some((f) => !f.contentId)) throw new PgpSendError('forwarded');
  const total = d.attachments.reduce((n, a) => n + a.size, 0);
  if (total > PGP_MAX_ATTACHMENT_BYTES) throw new PgpSendError('tooLarge');
  if (o.sign && !o.signingKey) throw new PgpSendError('noSigningKey');

  const { html, text } = contents(d, o.signatureHtml);
  const entity = buildMimeEntity({
    html,
    text,
    attachments: d.attachments.map((a) => ({
      filename: a.filename,
      mimeType: a.contentType,
      data: Uint8Array.from(atob(a.content), (c) => c.charCodeAt(0)),
    })),
    // Protected headers, so a reader that supports them shows them from inside. Bcc stays out: every recipient can
    // read this.
    headers: {
      from: { name: o.fromName, email: o.fromEmail },
      to: d.to.map((r) => ({ name: r.name, email: r.email })),
      cc: d.cc.map((r) => ({ name: r.name, email: r.email })),
      subject: d.subject,
    },
  });

  // What the server needs and nothing more: no body, quote, signature or files in the clear.
  const base = sendBody(d, undoSeconds);
  const {
    body: _body,
    bodyIsHtml: _bodyIsHtml,
    quotedBody: _quotedBody,
    quotedBodyHtml: _quotedBodyHtml,
    attachments: _attachments,
    uploadedAttachments: _uploaded,
    forwardedAttachments: _forwarded,
    editedSignature: _edited,
    ...rest
  } = base;

  if (!o.encrypt) {
    // The signature covers the entity, and the CRLF before the next delimiter belongs to the delimiter.
    const signed = entityBytes(entity.replace(/\r\n$/, ''));
    const signature = await signDetached(signed, o.signingKey as PrivateKey);
    let bin = '';
    for (let i = 0; i < signed.length; i += 0x8000)
      bin += String.fromCharCode(...signed.subarray(i, i + 0x8000));
    return { ...rest, body: '', editedSignature: '', pgp: { signed: { content: btoa(bin), signature } } };
  }

  if (!o.ownPublic) throw new PgpSendError('noOwnKey');
  const recipients = [...d.to, ...d.cc, ...d.bcc].map((r) => r.email.toLowerCase());
  const missing = recipients.filter((e) => !o.recipientKeys.get(e)?.length);
  if (missing.length) throw new PgpSendError('missingKeys');
  const recipientArmored = [
    ...new Set([...recipients.flatMap((e) => o.recipientKeys.get(e) ?? []), o.ownPublic]),
  ];
  // With Bcc, no recipient may learn whose keys it was encrypted to: the key IDs are hidden.
  const armored = await encryptMime(entityBytes(entity), {
    recipientArmored,
    signingKey: o.sign ? o.signingKey : null,
    hidden: d.bcc.length > 0,
  });
  return { ...rest, body: '', editedSignature: '', pgp: { encrypted: armored } };
}

/** What to tell the user about a failed OpenPGP send, or null for any other failure. */
export function pgpErrorText(err: unknown): string | null {
  if (err instanceof PgpSendError) {
    const t = pgp.compose;
    return err.code === 'forwarded'
      ? t.forwarded
      : err.code === 'tooLarge'
        ? t.tooLarge
        : err.code === 'noOwnKey' || err.code === 'noSigningKey'
          ? t.noOwnKey
          : t.needKeys([]);
  }
  if (err instanceof PgpError) return pgp.compose.failed;
  return err instanceof Error && (err.message === pgp.compose.unlock || err.message === pgp.autoKey.cancelled)
    ? err.message
    : null;
}
