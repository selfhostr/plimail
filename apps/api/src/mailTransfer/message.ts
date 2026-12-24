// One message of an .mbox import, as the browser sent it (specs/api/mail-transfer.md#mailtransferimport):
// decoded, checked, given CRLF line ends, its Message-ID read (or made from its bytes) and its flags read from
// the headers mbox writers keep them in. Pure: no IMAP, no database.
import { createHash } from 'node:crypto';
import type { Flag, MailTransferFailure } from '@plimail/contract';
import { IMPORTED_HEADER } from '@plimail/mime';

/** A message may weigh what a sent message may carry in attachments (`mail.uploadAttachment`): 25 MB. */
export const MAX_IMPORT_MESSAGE_BYTES = 26_214_400;

/** The domain of a Message-ID made for a message without one: `.invalid` never names a real host. */
export const MADE_ID_DOMAIN = 'import.plimail.invalid';

export type Prepared =
  | {
      ok: true;
      /** The bytes to APPEND: the import's own header on top, CRLF line ends, a Message-ID when there was none. */
      raw: Buffer;
      /** With angle brackets. */
      messageId: string;
      /** True when the Message-ID was made from the bytes (the message had none). */
      madeId: boolean;
      flags: Flag[];
      /** From the Date header, so the message keeps its date in the lists; undefined: the time of the import. */
      internalDate: Date | undefined;
    }
  | { ok: false; code: MailTransferFailure; error: string };

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const CR = 13;
const LF = 10;

function refuse(code: MailTransferFailure, error: string): Prepared {
  return { ok: false, code, error };
}

/** Lone LF become CRLF (an mbox file usually has LF only; IMAP wants CRLF). A CRLF stays as it is. */
export function toCrlf(bytes: Buffer): Buffer {
  let lone = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === LF && bytes[i - 1] !== CR) lone++;
  if (lone === 0) return bytes;
  const out = Buffer.allocUnsafe(bytes.length + lone);
  let at = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] as number;
    if (b === LF && bytes[i - 1] !== CR) out[at++] = CR;
    out[at++] = b;
  }
  return out;
}

/** The header block, unfolded, as latin1 (header bytes are not always UTF-8; only ASCII names are read). */
export function headerText(crlf: Buffer): string {
  const end = crlf.indexOf('\r\n\r\n', 0, 'latin1');
  return crlf
    .subarray(0, end === -1 ? crlf.length : end)
    .toString('latin1')
    .replace(/\r\n[ \t]+/g, ' ');
}

const FIELD = /^[\x21-\x39\x3b-\x7e]+:/;
const KNOWN_FIELD = /^(?:from|date|subject|message-id|to):/im;

/** Opens with a header field and has at least one of the fields every mail message carries. */
export function looksLikeMessage(headers: string): boolean {
  return FIELD.test(headers) && KNOWN_FIELD.test(headers);
}

/** Without angle brackets and white space: the form two Message-IDs are compared in. */
export function normalizeId(id: string): string {
  return id.replace(/\s+/g, '').replace(/^</, '').replace(/>$/, '');
}

/** The Message-ID header with angle brackets, or null without a usable one. */
export function messageIdOf(headers: string): string | null {
  const m = /^message-id:[ \t]*(\S+)/im.exec(headers);
  if (!m?.[1]) return null;
  const bare = normalizeId(m[1]);
  return bare && bare.length <= 996 ? `<${bare}>` : null;
}

function field(headers: string, name: string): string | null {
  return new RegExp(`^${name}:[ \\t]*(.*)$`, 'im').exec(headers)?.[1]?.trim() ?? null;
}

/**
 * The flags mbox writers keep in headers: `Status` (R read) and `X-Status` (A answered, F flagged) as mutt
 * and most writers do, Thunderbird's `X-Mozilla-Status` bits (1 read, 2 replied, 4 flagged), Gmail's
 * `X-Gmail-Labels` (Opened without Unread: read; Starred: flagged). Nothing said: no flag, the message
 * arrives unread.
 */
export function flagsOf(headers: string): Flag[] {
  const status = field(headers, 'status') ?? '';
  const xStatus = field(headers, 'x-status') ?? '';
  const mozilla = field(headers, 'x-mozilla-status');
  const bits = mozilla && /^[0-9a-f]{1,4}$/i.test(mozilla) ? Number.parseInt(mozilla, 16) : 0;
  const labels = (field(headers, 'x-gmail-labels') ?? '').split(',').map((l) => l.trim().toLowerCase());
  const flags: Flag[] = [];
  const seen = labels.includes('opened') && !labels.includes('unread');
  if (status.includes('R') || bits & 1 || seen) flags.push('\\Seen');
  if (xStatus.includes('A') || bits & 2) flags.push('\\Answered');
  if (xStatus.includes('F') || bits & 4 || labels.includes('starred')) flags.push('\\Flagged');
  return flags;
}

const DAY_MS = 86_400_000;

/** The Date header when it is a plausible date (from 1970 to tomorrow), else undefined. */
export function internalDateOf(headers: string): Date | undefined {
  const value = field(headers, 'date');
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1970 || d.getTime() > Date.now() + DAY_MS
    ? undefined
    : d;
}

/** The Message-ID given to a message without one: the SHA-256 of its CRLF bytes, so a retry finds it. */
export function madeMessageId(crlf: Buffer): string {
  return `<${createHash('sha256').update(crlf).digest('hex')}@${MADE_ID_DOMAIN}>`;
}

/** Decodes and checks one `raw` of the batch. */
export function prepareMessage(raw: string): Prepared {
  // 4 base64 characters per 3 bytes: refused before decoding anything that large.
  if (Math.floor(raw.length / 4) * 3 > MAX_IMPORT_MESSAGE_BYTES + 2)
    return refuse('too_large', 'The message is over 25 MB');
  if (raw.length % 4 !== 0 || !BASE64.test(raw)) return refuse('invalid', 'Not valid base64');
  const bytes = Buffer.from(raw, 'base64');
  if (bytes.length > MAX_IMPORT_MESSAGE_BYTES) return refuse('too_large', 'The message is over 25 MB');
  const crlf = toCrlf(bytes);
  const headers = headerText(crlf);
  if (!looksLikeMessage(headers)) return refuse('invalid', 'Not a mail message: no header block');
  const flags = flagsOf(headers);
  const internalDate = internalDateOf(headers);
  // Above whatever the file's headers claim: the sync then takes no server's word from them (senderAuth.ts).
  const top = `${IMPORTED_HEADER}: ${new Date().toUTCString()}\r\n`;
  const own = messageIdOf(headers);
  if (own)
    return {
      ok: true,
      raw: Buffer.concat([Buffer.from(top, 'latin1'), crlf]),
      messageId: own,
      madeId: false,
      flags,
      internalDate,
    };
  const made = madeMessageId(crlf);
  return {
    ok: true,
    raw: Buffer.concat([Buffer.from(`${top}Message-ID: ${made}\r\n`, 'latin1'), crlf]),
    messageId: made,
    madeId: true,
    flags,
    internalDate,
  };
}
