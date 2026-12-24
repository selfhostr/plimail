import {
  c1ToWindows1252,
  decodeUndeclared,
  isWindows1252Label,
  parseMessage,
  pgpBodyKind,
  pgpKindOfStructure,
  trimPartialUtf8,
} from '@plimail/mime';
import type { ImapFlow } from 'imapflow';
import { assembleBodyMessage, type DownloadedText } from './assemble.ts';
import { renderCalendarInvite } from './calendarInvite.ts';
import { type AttachmentEntry, analyzeStructure, type StructNode, sniffImageType } from './structure.ts';

/** One referenced image may be this big to be embedded; larger ones stay listed as attachments. */
export const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;
/** Total size of data URIs for repeated references to one image; the first reference is always embedded. */
export const INLINE_IMAGE_REPEAT_BUDGET = 4 * 1024 * 1024;
const MAX_TEXT_PART_BYTES = 10 * 1024 * 1024;

export interface ServerBody {
  /** Not sanitized, cid: references already replaced by data: URIs where they could be. */
  html: string | null;
  text: string | null;
  attachments: AttachmentEntry[];
  /** Every referenced inline image was read (or deliberately left out), so a later view need not refetch. */
  cidsComplete: boolean;
  /** OpenPGP mail, for the browser to decrypt or verify from the raw message (the old body route's `pgp`). */
  pgp: 'encrypted' | 'signed' | null;
  /** What the MIME parser guessed or gave up on (`ParsedMessage.warnings`). */
  warnings: string[];
  /** The Message-ID header from the envelope, for log correlation only. */
  messageId: string | null;
}

export const EMPTY_BODY: ServerBody = {
  html: null,
  text: null,
  attachments: [],
  cidsComplete: true,
  pgp: null,
  warnings: [],
  messageId: null,
};

export async function readStream(stream: AsyncIterable<Buffer | string> | undefined): Promise<Buffer> {
  const chunks: Buffer[] = [];
  if (stream) for await (const c of stream) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks);
}

/**
 * The text of one body part, as UTF-8 bytes. imapflow undoes the transfer encoding, converts every charset
 * it knows to UTF-8 and then calls the part utf-8; a part without a charset, labelled us-ascii, or labelled
 * with one it does not know comes as received, and is read as UTF-8 when valid, else as windows-1252 (INV-13).
 * imapflow (iconv-lite) reads iso-8859-1 as true Latin-1, where browsers and mail clients read windows-1252:
 * `declaredCharset` (the part's BODYSTRUCTURE charset) lets the C1 controls that gives be read again as
 * windows-1252. A part cut at `maxBytes` inside a character loses that character, never ends in U+FFFD.
 * Both the reader and the snippet indexer read text parts here, so they always agree.
 */
export async function downloadText(
  client: ImapFlow,
  uid: number | string,
  part: string,
  maxBytes: number,
  declaredCharset?: string | null,
): Promise<Buffer> {
  const { meta, content } = await client.download(String(uid), part, { uid: true, maxBytes });
  const bytes = await readStream(content);
  if (!/^utf-?8$/i.test(meta?.charset?.trim() ?? '')) return Buffer.from(decodeUndeclared(bytes), 'utf8');
  const whole = Buffer.from(trimPartialUtf8(bytes));
  if (!isWindows1252Label(declaredCharset)) return whole;
  return Buffer.from(c1ToWindows1252(whole.toString('utf8')), 'utf8');
}

/** The decoded bytes of one part. The mailbox must already be selected. */
export async function downloadPart(client: ImapFlow, uid: number | string, part: string, maxBytes: number) {
  const { content } = await client.download(String(uid), part, { uid: true, maxBytes });
  return readStream(content);
}

// RFC 2392: a cid: URL is the Content-ID, percent-encoded, without its angle brackets; some senders
// keep the brackets anyway. Content-IDs are compared case-insensitively, as mail clients do.
const CID_REFERENCE = /(["'(]\s*)cid:(?:<([^"'\s)<>]+)>|([^"'\s)<>]+))/gi;
// A URL an image is loaded from: src and background attributes, CSS url(). Runs on a stranger's raw HTML, up to
// MAX_TEXT_PART_BYTES: every branch must stop at the character that opens another match. An unquoted url() holds no
// "(" (CSS syntax); allowing it read to the end of the mail again from each "url(", which froze the process.
const NAME_REFERENCE =
  /(\s(?:src|background)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))|(\burl\(\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'()]+))\s*\)/gi;

function cidKey(raw: string): string {
  try {
    return decodeURIComponent(raw).toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}

function referencedCids(html: string): Set<string> {
  const found = new Set<string>();
  for (const m of html.matchAll(CID_REFERENCE)) found.add(cidKey(m[2] ?? m[3] ?? ''));
  return found;
}

function referencedNames(html: string): Set<string> {
  const found = new Set<string>();
  for (const m of html.matchAll(NAME_REFERENCE)) {
    const url = m[2] ?? m[3] ?? m[4] ?? m[6] ?? m[7] ?? m[8];
    if (url?.trim()) found.add(url.trim());
  }
  return found;
}

function embedImages(html: string, byCid: Map<string, string>, byName: Map<string, string>): string {
  const seen = new Set<string>();
  let repeated = 0;
  const embed = (key: string, uri: string | undefined): string | null => {
    if (!uri) return null;
    if (seen.has(key)) {
      if (repeated + uri.length > INLINE_IMAGE_REPEAT_BUDGET) return null;
      repeated += uri.length;
    } else seen.add(key);
    return uri;
  };
  let out = html;
  if (byCid.size > 0)
    out = out.replace(CID_REFERENCE, (match, lead: string, bracketed?: string, bare?: string) => {
      const key = cidKey(bracketed ?? bare ?? '');
      const uri = embed(`cid ${key}`, byCid.get(key));
      return uri ? `${lead}${uri}` : match;
    });
  if (byName.size > 0)
    out = out.replace(NAME_REFERENCE, (match, ...g: (string | undefined)[]) => {
      const lead = g[0] ?? g[4] ?? '';
      const url = (g[1] ?? g[2] ?? g[3] ?? g[5] ?? g[6] ?? g[7] ?? '').trim();
      const uri = embed(`name ${url}`, byName.get(url));
      if (!uri) return match;
      // A data: URI has no quote, space or parenthesis: unquoted inside url() it cannot end a style attribute.
      return g[0] !== undefined ? `${lead}"${uri}"` : `${lead}${uri})`;
    });
  return out;
}

/** Fetches what a reader needs of one message: its text and HTML, referenced inline images, attachment list. */
export async function downloadBody(client: ImapFlow, uid: number | string): Promise<ServerBody | null> {
  const msg = await client.fetchOne(
    String(uid),
    { uid: true, bodyStructure: true, envelope: true },
    { uid: true },
  );
  const structure = msg ? msg.bodyStructure : undefined;
  if (!structure) return null;
  const analysis = analyzeStructure(structure as unknown as StructNode);
  // PGP/MIME is read from the root only: body parts are downloaded alone and lose it. An encrypted
  // message has no body to show, only its ciphertext part (2) to list; part 1 just says "Version: 1".
  const rootPgp = pgpKindOfStructure(structure);
  if (rootPgp === 'encrypted') {
    analysis.attachments = analysis.attachments.filter((a) => a.part !== '1');
    for (const p of analysis.bodyParts) {
      if (p.part !== '1') {
        analysis.attachments.push({
          part: p.part,
          filename: '',
          type: p.type,
          encoding: '',
          size: p.size,
          disposition: '',
        });
      }
    }
    analysis.bodyParts = [];
  }

  const texts = new Map<string, DownloadedText>();
  for (const p of analysis.bodyParts) {
    const bytes = await downloadText(client, uid, p.part, MAX_TEXT_PART_BYTES, p.charset);
    if (bytes.length > 0) texts.set(p.part, { type: p.type, bytes });
  }
  const assembled = analysis.bodyTree ? assembleBodyMessage(analysis.bodyTree, texts) : null;
  const parsed = assembled ? await parseMessage(assembled) : null;
  let html = parsed?.html ?? null;
  let text = parsed?.text ?? null;

  // An invitation with no other body (an Outlook forwarded meeting): a readable card, or the raw
  // calendar text when it has no event to render, rather than nothing.
  if (!html && !text) {
    for (const p of analysis.calendarParts) {
      const bytes = await downloadPart(client, uid, p.part, MAX_TEXT_PART_BYTES);
      if (bytes.length === 0) continue;
      const source = bytes.toString('utf8');
      const invite = renderCalendarInvite(source);
      if (invite) {
        ({ html, text } = invite);
        break;
      }
      text ??= source;
    }
  }

  const attachments = [...analysis.attachments];
  let cidsComplete = true;
  const byCid = new Map<string, string>();
  const byName = new Map<string, string>();
  const wantedCids = html ? referencedCids(html) : new Set<string>();
  const wantedNames = html ? referencedNames(html) : new Set<string>();
  for (const cand of analysis.inline) {
    const cid = cand.cid.toLowerCase();
    const names = cand.names.filter((n) => wantedNames.has(n) && !byName.has(n));
    const referenced = (cid !== '' && wantedCids.has(cid) && !byCid.has(cid)) || names.length > 0;
    if (!referenced || cand.entry.size > MAX_INLINE_IMAGE_BYTES) {
      attachments.push(cand.entry);
      continue;
    }
    const bytes = await downloadPart(client, uid, cand.part, MAX_INLINE_IMAGE_BYTES);
    if (bytes.length === 0) {
      cidsComplete = false;
      if (cand.attached) attachments.push(cand.entry);
      continue;
    }
    const type = sniffImageType(bytes);
    if (!type) {
      attachments.push(cand.entry); // its bytes are not an image: a file, not something to show
      continue;
    }
    const uri = `data:${type};base64,${bytes.toString('base64')}`;
    if (cid && !byCid.has(cid)) byCid.set(cid, uri);
    for (const n of names) byName.set(n, uri);
    if (cand.attached) attachments.push(cand.entry);
  }
  if (html && (byCid.size > 0 || byName.size > 0)) html = embedImages(html, byCid, byName);
  attachments.sort((a, b) => partOrder(a.part, b.part));
  const pgp =
    rootPgp ??
    pgpBodyKind({
      pgp: parsed?.pgp ?? null,
      html,
      attachments: attachments.map((a) => ({ contentType: a.type })),
    });
  const messageId = msg ? (msg.envelope?.messageId ?? null) : null;
  return { html, text, attachments, cidsComplete, pgp, warnings: parsed?.warnings ?? [], messageId };
}

function partOrder(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
