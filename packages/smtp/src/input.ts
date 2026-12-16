import { SendError } from './errors.ts';
import { parseAddressField } from './guard.ts';

// The send input of specs/api/mail-send.md ("The send input"): checked in the spec's order, the first
// failure is a 400 with the spec's message. Nothing here reads the database or the mail server.

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 25 MB over uploads, forwarded parts and forwarded messages together. */
export const MAX_ATTACHMENT_BYTES = 26_214_400;

export type Priority = 'high' | 'normal' | 'low';
export type ComposeFont = { family?: string; size?: string; color?: string };
export type Upload = { filename: string; content: string; contentType?: string };
/**
 * A part of a message the user owns. `contentId`: an inline image of the quoted original, sent in
 * `multipart/related` with that Content-ID (no angle brackets) so the quote's `cid:` reference shows it.
 */
export type ForwardedPartRef = { messageId: string; part: string; contentId?: string };

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const CONTENT_ID_RE = /^[^\s<>"\\\x00-\x1f\x7f]{1,250}$/;

export type PgpPayload =
  | { kind: 'encrypted'; armored: string }
  | { kind: 'signed'; content: Buffer; signature: string };

export type HandledOriginal = { messageId: string; kind: 'reply' | 'replyAll' | 'forward' };

export type SendInput = {
  accountId: string;
  aliasId: string | undefined;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  bodyIsHtml: boolean;
  quotedBody: string | undefined;
  quotedBodyHtml: string | undefined;
  inReplyTo: string | undefined;
  references: string | undefined;
  /** undefined: the identity's stored signature; null: none; a string: used instead (sanitized). */
  editedSignature: string | null | undefined;
  priority: Priority;
  readReceipt: boolean;
  composeFont: ComposeFont | undefined;
  attachments: Upload[];
  forwardedAttachments: ForwardedPartRef[];
  forwardedMessages: string[];
  /** The original this message answers or forwards (see the contract's `SendInput.handled`). */
  handled?: HandledOriginal;
  /**
   * An OpenPGP message the browser made (RFC 3156): the armored ciphertext with CRLF line ends, or the signed MIME
   * entity with its detached signature. The body, quote, signature and files are inside it, so none of them is
   * sent in the clear next to it.
   */
  pgp?: PgpPayload;
};

/** CR, LF and NUL removed, then trimmed: a value that cannot end a header or start another. */
export function headerSafe(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\r\n\0]/g, '').trim() : '';
}

/** The 400 for a send without an account or a recipient, or null. The send route checks it first. */
export function missingSendFields(body: unknown): string | null {
  const b = (body ?? {}) as { accountId?: unknown; to?: unknown };
  // As the old `!to?.length`: only a non-empty string or array has a length that counts.
  const length = (b.to as { length?: unknown } | null | undefined)?.length;
  const toEmpty = typeof length !== 'number' || length === 0;
  return !b.accountId || toEmpty ? 'accountId and to required' : null;
}

// An address as it goes into the envelope: one `@`, nothing that could start another address, a comment,
// a group or a route. Quoted local parts are refused too; they are rare and nodemailer reads them loosely.
const ENVELOPE_ADDRESS_RE = /^[^\s<>()[\],;:"\\@]+@[^\s<>()[\],;:"\\@]+$/;
// A display name that reads as one token sequence needs no quotes; anything with a special is quoted.
const PLAIN_NAME_RE = /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~ \u0080-\uffff]+$/;

/**
 * One entry as exactly one mailbox, written back as `addr` or `Name <addr>`: nodemailer re-reads the joined
 * list for the headers and the envelope, so an entry such as `a@x, b@y`, `a@x; b@y` or `group: a@x, b@y;`
 * would otherwise become several recipients that the cap never counted.
 */
function oneMailbox(addr: string, name: string, i: number): string {
  const parsed = parseAddressField(addr);
  const box = parsed.length === 1 ? parsed[0] : undefined;
  if (!box || 'group' in box) throw new SendError(400, `${name}[${i}] must be exactly one address`);
  const address = box.address.trim();
  const at = address.lastIndexOf('@');
  if (at <= 0 || at === address.length - 1 || !ENVELOPE_ADDRESS_RE.test(address))
    throw new SendError(400, `${name}[${i}] is not a valid email address`);
  const display = box.name.replace(/\s+/g, ' ').trim();
  if (!display) return address;
  if (PLAIN_NAME_RE.test(display)) return `${display} <${address}>`;
  return `"${display.replace(/["\\]/g, '\\$&')}" <${address}>`;
}

function recipients(list: unknown, name: string): string[] {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new SendError(400, `${name} must be an array`);
  return list.map((entry, i) => {
    if (typeof entry !== 'string' || entry.trim() === '') {
      throw new SendError(400, `${name}[${i}] is empty or not a string`);
    }
    const addr = entry.trim();
    if (/[\r\n\0]/.test(addr)) throw new SendError(400, `${name}[${i}] contains invalid characters`);
    const at = addr.lastIndexOf('@');
    if (at <= 0 || at === addr.length - 1)
      throw new SendError(400, `${name}[${i}] is not a valid email address`);
    return oneMailbox(addr, name, i);
  });
}

/** Most addresses one message may carry, To, Cc and Bcc together: one SMTP transaction, one spam report. */
export const MAX_RECIPIENTS = 100;
export const TOO_MANY_RECIPIENTS = `Too many recipients (max ${MAX_RECIPIENTS})`;

/** The three lists, each checked, then the total capped (after every syntax check, as the spec orders). */
function recipientLists(b: Record<string, unknown>): { to: string[]; cc: string[]; bcc: string[] } {
  const lists = { to: recipients(b.to, 'to'), cc: recipients(b.cc, 'cc'), bcc: recipients(b.bcc, 'bcc') };
  if (lists.to.length + lists.cc.length + lists.bcc.length > MAX_RECIPIENTS) {
    throw new SendError(400, TOO_MANY_RECIPIENTS);
  }
  return lists;
}

// The message of the spec; `color` (#rrggbb) is a Plimail addition that fails with it too.
const FONT_ERROR = 'composeFont must be { family, size } with a CSS font stack and a size such as "11px"';
// The family lands in a style attribute: names, commas, spaces, hyphens and quotes only, and double
// quotes become single ones so the attribute cannot be closed early. Sizes are whole px from 8 to 72.
const FONT_FAMILY_RE = /^[A-Za-z0-9 ,'"-]{1,200}$/;
const FONT_SIZE_RE = /^(\d{1,2})px$/;

function fontFamily(value: unknown): string | undefined | false {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (v === '') return undefined;
  if (!FONT_FAMILY_RE.test(v) || !/[A-Za-z]/.test(v)) return false;
  return v.replaceAll('"', "'");
}

function fontSize(value: unknown): string | undefined | false {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (v === '') return undefined;
  const m = FONT_SIZE_RE.exec(v);
  const n = Number(m?.[1]);
  return m && n >= 8 && n <= 72 ? `${n}px` : false;
}

function fontColor(value: unknown): string | undefined | false {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (v === '') return undefined;
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : false;
}

/** undefined when there is no font to apply; throws the spec's 400 for anything malformed. */
export function checkComposeFont(value: unknown): ComposeFont | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new SendError(400, FONT_ERROR);
  const v = value as Record<string, unknown>;
  const family = fontFamily(v.family);
  const size = fontSize(v.size);
  const color = fontColor(v.color);
  if (family === false || size === false || color === false) throw new SendError(400, FONT_ERROR);
  if (!family && !size && !color) return undefined;
  return { ...(family ? { family } : {}), ...(size ? { size } : {}), ...(color ? { color } : {}) };
}

/** Decoded size of base64 uploads, as the spec counts it: ceil(length * 0.75). */
export function uploadedBytes(uploads: ReadonlyArray<{ content?: unknown }>): number {
  let total = 0;
  for (const u of uploads) if (typeof u.content === 'string') total += Math.ceil(u.content.length * 0.75);
  return total;
}

function uploads(value: unknown): Upload[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new SendError(400, 'attachments must be an array');
  if (value.length > 100) throw new SendError(400, 'Too many attachments (max 100)');
  if (uploadedBytes(value) > MAX_ATTACHMENT_BYTES)
    throw new SendError(400, 'Total attachment size exceeds 25 MB');
  return value.map((a: Record<string, unknown>, i) => {
    if (typeof a?.filename !== 'string' || !a.filename.trim()) {
      throw new SendError(400, `attachments[${i}].filename is required`);
    }
    if (typeof a.content !== 'string')
      throw new SendError(400, `attachments[${i}].content must be a base64 string`);
    return {
      filename: a.filename,
      content: a.content,
      ...(typeof a.contentType === 'string' ? { contentType: a.contentType } : {}),
    };
  });
}

export function forwardedParts(value: unknown): ForwardedPartRef[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new SendError(400, 'forwardedAttachments must be an array');
  if (value.length > 100) throw new SendError(400, 'Too many forwarded attachments (max 100)');
  return value.map((f: Record<string, unknown>, i) => {
    if (typeof f?.messageId !== 'string' || !UUID_RE.test(f.messageId)) {
      throw new SendError(400, `forwardedAttachments[${i}].messageId is invalid`);
    }
    if (typeof f.part !== 'string' || !f.part.trim()) {
      throw new SendError(400, `forwardedAttachments[${i}].part is required`);
    }
    if (f.contentId === undefined) return { messageId: f.messageId, part: f.part };
    if (typeof f.contentId !== 'string' || !CONTENT_ID_RE.test(f.contentId) || f.part === 'rfc822') {
      throw new SendError(400, `forwardedAttachments[${i}].contentId is invalid`);
    }
    return { messageId: f.messageId, part: f.part, contentId: f.contentId };
  });
}

function forwardedMessages(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new SendError(400, 'forwardedMessages must be an array');
  if (value.length > 20) throw new SendError(400, 'Too many forwarded messages (max 20)');
  return value.map((id, i) => {
    if (typeof id !== 'string' || !UUID_RE.test(id))
      throw new SendError(400, `forwardedMessages[${i}] is invalid`);
    return id;
  });
}

/** The spec's answer to a `pgp` field in V1: refused, never ignored (that would send an empty body). */
export const PGP_REFUSED = 'Encrypted messages are not supported yet';

/** Below the 25 MB of an ordinary send: armoring adds a third, and the send route reads 35 MB. */
export const MAX_PGP_ARMORED_CHARS = 35 * 1024 * 1024;
const PGP_ARMOR_RE = /^-----BEGIN PGP MESSAGE-----\r?\n[\s\S]+\r?\n-----END PGP MESSAGE-----\s*$/;
const PRINTABLE_LINES_RE = /^[\x20-\x7e\r\n]*$/;

const PGP_SIGNATURE_RE = /^-----BEGIN PGP SIGNATURE-----\r?\n[\s\S]+\r?\n-----END PGP SIGNATURE-----\s*$/;
const BASE64_RE = /^[A-Za-z0-9+/\r\n]+={0,2}$/;
const BAD_FIELD = 'pgp.encrypted must be an armored OpenPGP message';
const BAD_SIGNED = 'pgp.signed must be a MIME entity and its armored signature';

/** A `pgp` field checked: the armored ciphertext with CRLF line ends, or the signed entity. Throws SendError (400). */
export function checkedPgp(pgp: unknown): PgpPayload {
  if (typeof pgp !== 'object' || pgp === null || Array.isArray(pgp)) throw new SendError(400, BAD_FIELD);
  const { encrypted, signed } = pgp as { encrypted?: unknown; signed?: unknown };
  if (signed !== undefined) {
    const { content, signature } = (signed ?? {}) as { content?: unknown; signature?: unknown };
    if (typeof content !== 'string' || typeof signature !== 'string') throw new SendError(400, BAD_SIGNED);
    if (content.length > MAX_PGP_ARMORED_CHARS)
      throw new SendError(400, 'Total attachment size exceeds 25 MB');
    const armored = signature.trim();
    if (!BASE64_RE.test(content) || !PGP_SIGNATURE_RE.test(armored) || !PRINTABLE_LINES_RE.test(armored)) {
      throw new SendError(400, BAD_SIGNED);
    }
    return {
      kind: 'signed',
      content: Buffer.from(content, 'base64'),
      signature: armored.replace(/\r?\n/g, '\r\n'),
    };
  }
  if (typeof encrypted !== 'string') throw new SendError(400, BAD_FIELD);
  const armored = encrypted.trim();
  if (armored.length > MAX_PGP_ARMORED_CHARS) throw new SendError(400, 'Total attachment size exceeds 25 MB');
  if (!PGP_ARMOR_RE.test(armored) || !PRINTABLE_LINES_RE.test(armored)) throw new SendError(400, BAD_FIELD);
  return { kind: 'encrypted', armored: `${armored.replace(/\r?\n/g, '\r\n')}\r\n` };
}

/**
 * Checks the composer's body and returns it normalized. Throws SendError (400). `allowPgp`: the immediate send
 * takes an encrypted message; a scheduled one and a draft still refuse it (their content would be stored).
 */
export function validateSendInput(raw: unknown, opts: { allowPgp?: boolean } = {}): SendInput {
  const missing = missingSendFields(raw);
  if (missing) throw new SendError(400, missing);
  const b = raw as Record<string, unknown>;
  let pgp: PgpPayload | undefined;
  if (b.pgp !== undefined && b.pgp !== null) {
    if (!opts.allowPgp) throw new SendError(400, PGP_REFUSED);
    pgp = checkedPgp(b.pgp);
    // Everything goes inside the encryption (or the signature). Anything the server would add in the clear next to it (files,
    // forwarded parts) is refused rather than sent unencrypted or dropped.
    for (const key of ['attachments', 'forwardedAttachments', 'forwardedMessages', 'uploadedAttachments']) {
      const v = b[key];
      if (Array.isArray(v) && v.length) {
        throw new SendError(400, 'An encrypted message carries its attachments inside the encryption');
      }
    }
  }
  const composeFont = checkComposeFont(b.composeFont);
  const attachments = uploads(b.attachments);
  const parts = forwardedParts(b.forwardedAttachments);
  const messages = forwardedMessages(b.forwardedMessages);
  const editedSignature = b.editedSignature;
  const optionalText = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const priority = b.priority === 'high' || b.priority === 'low' ? b.priority : 'normal';
  return {
    accountId: String(b.accountId),
    aliasId: typeof b.aliasId === 'string' && b.aliasId ? b.aliasId : undefined,
    ...recipientLists(b),
    subject: headerSafe(b.subject),
    body: typeof b.body === 'string' ? b.body : '',
    bodyIsHtml: b.bodyIsHtml === true,
    quotedBody: optionalText(b.quotedBody),
    quotedBodyHtml: optionalText(b.quotedBodyHtml),
    inReplyTo: optionalText(b.inReplyTo),
    references: optionalText(b.references),
    editedSignature:
      editedSignature === undefined
        ? undefined
        : typeof editedSignature === 'string' && editedSignature
          ? editedSignature
          : null,
    priority,
    readReceipt: b.readReceipt === true,
    composeFont,
    attachments,
    forwardedAttachments: parts,
    forwardedMessages: messages,
    ...handledOf(b.handled),
    ...(pgp ? { pgp } : {}),
  };
}

/** The `handled` field when well formed; anything else is left out, as marking is never a reason to refuse a send. */
function handledOf(v: unknown): { handled?: HandledOriginal } {
  if (typeof v !== 'object' || v === null) return {};
  const { messageId, kind } = v as Record<string, unknown>;
  if (typeof messageId !== 'string' || (kind !== 'reply' && kind !== 'replyAll' && kind !== 'forward'))
    return {};
  return { handled: { messageId, kind } };
}
