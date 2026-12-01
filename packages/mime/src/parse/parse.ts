/*
 * Field mapping to the old backend's message detail (what the frontend reads):
 *   headers.from/to/cc/bcc/replyTo  -> {name, email}[]   (old fromName/fromEmail, to, cc, replyTo)
 *   headers.messageId/inReplyTo     -> string, angle brackets kept   (old messageId, inReplyTo)
 *   headers.references              -> raw string                    (old references/thread_references)
 *   headers.listUnsubscribe(+Post)  -> decoded raw string            (old list_unsubscribe[_post])
 *   headers.date                    -> ISO string, null if absent/unparseable (caller falls back to INTERNALDATE)
 *   text / html                     -> old body_text / body_html (html still unsanitized)
 *   attachments[]: partId->part, contentType->type, filename, size, disposition; plus contentId (no <>)
 *   calendars[]                     -> text/calendar parts, raw iCal + METHOD
 *   pgp                             -> OpenPGP structure for the browser to decrypt/verify (pgp/detect.ts);
 *                                      pgpBodyKind(parsed) gives the old `pgp` field
 */
import PostalMime from 'postal-mime';
import { detectInlinePgp, detectPgpMime, type PgpInfo } from '../pgp/detect.ts';
import { keepChosenAlternatives } from './alternatives.ts';
import { type Addr, decodeHeaderText, parseAddresses, readHeaders } from './headers.ts';
import { type Leaf, walkLeaves } from './parts.ts';

export interface ParsedHeaders {
  messageId: string | null;
  subject: string;
  from: Addr[];
  to: Addr[];
  cc: Addr[];
  bcc: Addr[];
  replyTo: Addr[];
  date: string | null;
  inReplyTo: string | null;
  references: string | null;
  listUnsubscribe: string | null;
  listUnsubscribePost: string | null;
}

export interface ParsedAttachment {
  partId: string;
  filename: string | null;
  contentType: string;
  size: number;
  contentId: string | null;
  disposition: 'attachment' | 'inline' | null;
}

export interface CalendarPart {
  partId: string;
  /** Raw iCalendar text. */
  content: string;
  /** METHOD (REQUEST, CANCEL, ...) from the part's Content-Type, else the VCALENDAR; null if neither names one. */
  method: string | null;
}

export interface ParsedMessage {
  headers: ParsedHeaders;
  text: string | null;
  /** Not sanitized: pass it through the sanitizer before storing or serving. */
  html: string | null;
  attachments: ParsedAttachment[];
  calendars: CalendarPart[];
  /** PGP/MIME at the root, or an inline armored text body; null for ordinary mail. */
  pgp: PgpInfo | null;
}

function toIso(value: string | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(value.replace(/\s*\([^)]*\)\s*$/, ''));
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function buildHeaders(h: Map<string, string>): ParsedHeaders {
  const one = (name: string) => h.get(name)?.split('\n')[0]?.trim() || null;
  const unsub = h.get('list-unsubscribe');
  const unsubPost = h.get('list-unsubscribe-post');
  return {
    messageId: one('message-id'),
    subject: decodeHeaderText(one('subject') ?? undefined),
    from: parseAddresses(h.get('from')),
    to: parseAddresses(h.get('to')),
    cc: parseAddresses(h.get('cc')),
    bcc: parseAddresses(h.get('bcc')),
    replyTo: parseAddresses(h.get('reply-to')),
    date: toIso(one('date') ?? undefined),
    inReplyTo: one('in-reply-to'),
    references: h.get('references')?.replaceAll('\n', ' ').trim() || null,
    listUnsubscribe: unsub ? decodeHeaderText(unsub.replaceAll('\n', ' ')) : null,
    listUnsubscribePost: unsubPost ? decodeHeaderText(unsubPost.replaceAll('\n', ' ')) : null,
  };
}

/** Headers only, without touching the body: cheap enough for list views. */
export function parseHeadersOnly(raw: Uint8Array): ParsedHeaders {
  return buildHeaders(readHeaders(raw));
}

function icalMethod(content: string): string | null {
  const m = /^METHOD:\s*([A-Za-z-]+)/im.exec(content);
  return m?.[1] ? m[1].toUpperCase() : null;
}

const isBodyText = (leaf: Leaf) =>
  (leaf.contentType === 'text/plain' || leaf.contentType === 'text/html') &&
  leaf.disposition !== 'attachment';

// Bidirectional overrides make "invoice<U+202E>gpj.exe" display as "invoiceexe.jpg"; control characters
// (a folded name keeps its CR/LF) have no place in a file name either.
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what is replaced
const CONTROLS = /[\u0000-\u001f\u007f]/g;
function cleanFilename(name: string | null | undefined): string | null {
  return name?.replace(BIDI_CONTROLS, '').replace(CONTROLS, ' ').trim() || null;
}

export async function parseMessage(raw: Uint8Array): Promise<ParsedMessage> {
  const email = await PostalMime.parse(keepChosenAlternatives(raw), {
    attachmentEncoding: 'arraybuffer',
    rfc822Attachments: true,
  });
  const leaves = walkLeaves(raw);
  let cursor = 0;
  const attachments: ParsedAttachment[] = [];
  const calendars: CalendarPart[] = [];

  for (const att of email.attachments) {
    // postal-mime reports attachments in document order and without part numbers: pair each
    // with the next structural leaf of the same type (and Content-ID when it has one). A text
    // part it read as body text is never one of them.
    const cid = att.contentId?.trim().replace(/^<|>$/g, '') || null;
    let idx = -1;
    for (let i = cursor; i < leaves.length; i++) {
      const leaf = leaves[i];
      if (
        leaf &&
        !isBodyText(leaf) &&
        leaf.contentType === att.mimeType &&
        (!cid || leaf.contentId === cid)
      ) {
        idx = i;
        break;
      }
    }
    const partId = idx >= 0 ? (leaves[idx]?.partId ?? '') : '';
    if (idx >= 0) cursor = idx + 1;
    // An attached message keeps its own parts: none of them is one of the attachments that follow.
    if (att.mimeType === 'message/rfc822') while (leaves[cursor]?.partId.startsWith(`${partId}.`)) cursor++;
    const bytes =
      typeof att.content === 'string' ? new TextEncoder().encode(att.content) : new Uint8Array(att.content);

    if (att.mimeType === 'text/calendar') {
      const content = new TextDecoder().decode(bytes);
      calendars.push({ partId, content, method: att.method ?? icalMethod(content) });
      if (!att.filename && att.disposition !== 'attachment') continue;
    }
    attachments.push({
      partId,
      filename: cleanFilename(att.filename),
      contentType: att.mimeType,
      size: bytes.byteLength,
      contentId: cid,
      disposition:
        att.disposition === 'attachment' ? 'attachment' : att.disposition === 'inline' ? 'inline' : null,
    });
  }

  const pgpMime = detectPgpMime(raw);
  let listed = attachments;
  if (pgpMime?.kind === 'encrypted') {
    // Part 1 only says "Version: 1": not a file. The ciphertext is never a body, whatever its part
    // claims to be (a text/html one is still only something to hand the browser), and stays listed.
    const id = pgpMime.encryptedPartId;
    listed = attachments.filter((a) => a.partId !== '1');
    const leaf = leaves.find((l) => l.partId === id);
    if (leaf && !listed.some((a) => a.partId === id)) {
      listed.unshift({
        partId: id,
        filename: null,
        contentType: leaf.contentType,
        size: Buffer.byteLength(pgpMime.ciphertext ?? ''),
        contentId: leaf.contentId,
        disposition: null,
      });
    }
  }
  const encrypted = pgpMime?.kind === 'encrypted';
  const text = encrypted ? null : (email.text ?? null);
  return {
    headers: buildHeaders(readHeaders(raw)),
    text,
    html: encrypted ? null : (email.html ?? null),
    attachments: listed,
    calendars,
    pgp: pgpMime ?? detectInlinePgp(text),
  };
}
