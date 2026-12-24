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
 *   warnings[]                      -> what had to be guessed or given up on (new)
 *
 * Hostile or broken mail never throws and never loses its visible text without a word: when the
 * MIME cannot be trusted, the raw body is returned as text and a warning says why.
 */
import PostalMime from 'postal-mime';
import { detectInlinePgp, detectPgpMime, type PgpInfo } from '../pgp/detect.ts';
import { keepChosenAlternatives } from './alternatives.ts';
import { type Fallback, mayNeedFallback, resolveUnknownCharsets } from './charset.ts';
import {
  type Addr,
  decodeHeaderText,
  decodeLine,
  isKnownCharset,
  parseAddresses,
  readHeaders,
  type Warn,
} from './headers.ts';
import { bodyOf, type Leaf, walkStructure } from './parts.ts';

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
  /** Decoding problems: each one is something the reader may see wrong or missing. */
  warnings: string[];
}

// A trailing "(comment)" such as "(CET)" is dropped before Date.parse. Found from the end, not with a
// regex: /\s*\([^)]*\)\s*$/ retries from every "(" and a header of thousands of them took minutes.
function toIso(value: string | undefined): string | null {
  if (!value) return null;
  let v = value.trimEnd();
  if (v.endsWith(')')) {
    const open = v.lastIndexOf('(');
    if (open !== -1 && v.indexOf(')', open) === v.length - 1) v = v.slice(0, open);
  }
  // No date is longer than this; a longer value is not one, and Date.parse need not read it all.
  if (v.length > 200) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function buildHeaders(h: Map<string, string>, warn?: Warn): ParsedHeaders {
  const one = (name: string) => h.get(name)?.split('\n')[0]?.trim() || null;
  const unsub = h.get('list-unsubscribe');
  const unsubPost = h.get('list-unsubscribe-post');
  const dateValue = one('date');
  const date = toIso(dateValue ?? undefined);
  if (dateValue && !date) warn?.('Date header could not be parsed');
  return {
    messageId: one('message-id'),
    subject: decodeHeaderText(one('subject') ?? undefined, warn),
    from: parseAddresses(h.get('from'), warn),
    to: parseAddresses(h.get('to'), warn),
    cc: parseAddresses(h.get('cc'), warn),
    bcc: parseAddresses(h.get('bcc'), warn),
    replyTo: parseAddresses(h.get('reply-to'), warn),
    date,
    inReplyTo: one('in-reply-to'),
    references: h.get('references')?.replaceAll('\n', ' ').trim() || null,
    listUnsubscribe: unsub ? decodeHeaderText(unsub.replaceAll('\n', ' '), warn) : null,
    listUnsubscribePost: unsubPost ? decodeHeaderText(unsubPost.replaceAll('\n', ' '), warn) : null,
  };
}

const MAX_WARNINGS = 20;

function warningList(): { warnings: string[]; warn: Warn } {
  const warnings: string[] = [];
  let dropped = 0;
  const warn: Warn = (message) => {
    if (warnings.includes(message)) return;
    if (warnings.length < MAX_WARNINGS) warnings.push(message);
    else if (++dropped === 1) warnings.push('further warnings omitted');
  };
  return { warnings, warn };
}

const isBlank = (s: string) => s.trim() === '';

// Is there visible text in this leaf that decoding could have lost? Quoted-printable soft line
// breaks are nothing; anything else that is not whitespace is something.
function leafHasText(leaf: Leaf): boolean {
  const text = decodeLine(leaf.body);
  return !isBlank(leaf.cte === 'quoted-printable' ? text.replace(/=\r?\n/g, '') : text);
}

const NOT_BASE64 = /[^A-Za-z0-9+/=\r\n]/g;
const latin1 = new TextDecoder('latin1');

/** Headers only, without touching the body: cheap enough for list views. */
export function parseHeadersOnly(raw: Uint8Array): ParsedHeaders {
  return buildHeaders(readHeaders(crOnlyAsCrlf(raw)));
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

// Mail that ends its lines with CR alone (old Mac clients) has no line a parser can see: the whole
// message reads as one header and its body vanishes. With no LF anywhere, every CR is a line end.
function crOnlyAsCrlf(raw: Uint8Array, warn?: Warn): Uint8Array {
  if (raw.indexOf(0x0a) !== -1 || raw.indexOf(0x0d) === -1) return raw;
  warn?.('lines end with CR alone; read as CRLF');
  let crs = 0;
  for (const b of raw) if (b === 0x0d) crs++;
  const out = new Uint8Array(raw.length + crs);
  let j = 0;
  for (const b of raw) {
    out[j++] = b;
    if (b === 0x0d) out[j++] = 0x0a;
  }
  return out;
}

/** Spaces and tabs before a line end go. Each run is read once, however long. */
const withoutLineEndBlanks = (text: string): string =>
  text.replace(/[ \t]+/g, (run, at: number) => {
    const next = at + run.length;
    return next === text.length || text[next] === '\n' || (text[next] === '\r' && text[next + 1] === '\n')
      ? ''
      : run;
  });

export async function parseMessage(input: Uint8Array): Promise<ParsedMessage> {
  const { warnings, warn } = warningList();
  const raw = crOnlyAsCrlf(input, warn);
  const headers = buildHeaders(readHeaders(raw), warn);
  // A first walk only to pick the fallback charsets, and only when a label calls for one: dropped before
  // postal-mime runs, so its leaves do not add to postal-mime's peak memory on a message with very many parts.
  const resolved = mayNeedFallback(raw)
    ? resolveUnknownCharsets(raw, walkStructure(raw).leaves)
    : { raw, chosen: new Map<string, Fallback>() };
  let email: Awaited<ReturnType<typeof PostalMime.parse>>;
  try {
    email = await PostalMime.parse(keepChosenAlternatives(resolved.raw), {
      attachmentEncoding: 'arraybuffer',
      rfc822Attachments: true,
    });
  } catch (err) {
    // postal-mime refuses past its limits (header size, nesting depth, part count). The message is
    // still the user's mail: show its source rather than nothing.
    warn(
      `MIME structure could not be parsed (${err instanceof Error ? err.message : String(err)}); showing the raw body`,
    );
    const body = decodeLine(bodyOf(raw));
    return {
      headers,
      text: isBlank(body) ? null : body,
      html: null,
      attachments: [],
      calendars: [],
      pgp: detectInlinePgp(isBlank(body) ? null : body),
      warnings,
    };
  }
  const structure = walkStructure(raw);
  for (const w of structure.warnings) warn(w);
  const leaves = structure.leaves;
  let cursor = 0;
  const attachments: ParsedAttachment[] = [];
  const attachmentBytes: Uint8Array[] = [];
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
    attachmentBytes.push(bytes);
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

  let text = email.text ?? null;
  let html = email.html ?? null;

  for (const leaf of leaves) {
    if (leaf.charset && !isKnownCharset(leaf.charset)) {
      const fallback = resolved.chosen.get(leaf.partId);
      const as =
        fallback === 'utf-8' ? '; read as UTF-8' : fallback ? '; read as windows-1252 (not valid UTF-8)' : '';
      warn(`part ${leaf.partId}: charset "${leaf.charset.slice(0, 64)}" is unknown${as}`);
    }
    if (!isBodyText(leaf) || leaf.cte !== 'base64') continue;
    const encoded = withoutLineEndBlanks(latin1.decode(leaf.body));
    const invalid = encoded.length - encoded.replace(NOT_BASE64, '').length;
    if (invalid === 0) continue;
    if (leaves.length === 1 && invalid > 4 && invalid * 100 > encoded.length) {
      // Not base64 at all, only labelled so: decoding it skips the junk and turns the rest into
      // noise. A single body part is shown as received instead.
      warn(`part ${leaf.partId}: body labelled base64 is not base64; showing it as received`);
      if (leaf.contentType === 'text/html') html = decodeLine(leaf.body);
      else text = decodeLine(leaf.body);
    } else warn(`part ${leaf.partId}: base64 body has characters outside base64; they were skipped`);
  }
  for (const att of attachments)
    if (!att.partId)
      warn(`attachment ${att.filename ?? att.contentType} could not be located in the MIME tree`);

  if (text === null && html === null) {
    // RFC 2045 5.2: a Content-Type that is not type/subtype is read as text/plain. postal-mime makes
    // such a part a nameless attachment, which hid the whole body behind a download.
    const idx = attachments.findIndex(
      (a) => !a.contentType.includes('/') && !a.filename && a.disposition !== 'attachment',
    );
    const att = attachments[idx];
    if (att) {
      warn(
        `part ${att.partId}: Content-Type "${att.contentType.slice(0, 64)}" is not a MIME type; read as text`,
      );
      text = decodeLine(attachmentBytes[idx] ?? new Uint8Array());
      attachments.splice(idx, 1);
      attachmentBytes.splice(idx, 1);
    }
  }

  if (text === null && html === null && attachments.length === 0 && calendars.length === 0) {
    // Nothing to show. That is right for an empty message, but if the source has text that
    // decoding dropped (a multipart whose boundary never appears, a body that is not the base64
    // it claims to be) the raw text is shown instead.
    const lost =
      leaves.length === 0
        ? isBlank(decodeLine(bodyOf(raw)))
          ? null
          : bodyOf(raw)
        : (leaves.find((l) => isBodyText(l) && leafHasText(l))?.body ?? null);
    if (lost) {
      warn('the message has text that could not be decoded; showing it as received');
      text = decodeLine(lost);
    }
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
    text = null;
    html = null;
  }
  return {
    headers,
    text,
    html,
    attachments: listed,
    calendars,
    pgp: pgpMime ?? detectInlinePgp(text),
    warnings,
  };
}
