import { parseMessage, pgpBodyKind, pgpKindOfStructure } from '@plimail/mime';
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
}

export const EMPTY_BODY: ServerBody = {
  html: null,
  text: null,
  attachments: [],
  cidsComplete: true,
  pgp: null,
};

export async function readStream(stream: AsyncIterable<Buffer | string> | undefined): Promise<Buffer> {
  const chunks: Buffer[] = [];
  if (stream) for await (const c of stream) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks);
}

/** The decoded bytes of one part. The mailbox must already be selected. */
export async function downloadPart(client: ImapFlow, uid: number | string, part: string, maxBytes: number) {
  const { content } = await client.download(String(uid), part, { uid: true, maxBytes });
  return readStream(content);
}

const CID_REFERENCE = /(["'(]\s*)cid:([^"'\s)<>]+)/gi;

function referencedCids(html: string): Set<string> {
  const found = new Set<string>();
  for (const m of html.matchAll(CID_REFERENCE)) {
    const raw = m[2] ?? '';
    found.add(raw);
    try {
      found.add(decodeURIComponent(raw));
    } catch {
      // not percent-encoded
    }
  }
  return found;
}

function embedImages(html: string, images: Map<string, string>): string {
  const seen = new Set<string>();
  let repeated = 0;
  return html.replace(CID_REFERENCE, (match, lead: string, raw: string) => {
    let key = raw;
    if (!images.has(key)) {
      try {
        key = decodeURIComponent(raw);
      } catch {
        return match;
      }
    }
    const uri = images.get(key);
    if (!uri) return match;
    if (seen.has(key)) {
      if (repeated + uri.length > INLINE_IMAGE_REPEAT_BUDGET) return match;
      repeated += uri.length;
    } else seen.add(key);
    return `${lead}${uri}`;
  });
}

/** Fetches what a reader needs of one message: its text and HTML, referenced inline images, attachment list. */
export async function downloadBody(client: ImapFlow, uid: number | string): Promise<ServerBody | null> {
  const msg = await client.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true });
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

  const texts: DownloadedText[] = [];
  for (const p of analysis.bodyParts) {
    const bytes = await downloadPart(client, uid, p.part, MAX_TEXT_PART_BYTES);
    if (bytes.length > 0) texts.push({ type: p.type, bytes });
  }
  const parsed = texts.length > 0 ? await parseMessage(assembleBodyMessage(texts)) : null;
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
  const images = new Map<string, string>();
  const wanted = html ? referencedCids(html) : new Set<string>();
  for (const cand of analysis.inline) {
    const referenced = wanted.has(cand.cid) || [...wanted].some((w) => safeDecode(w) === cand.cid);
    if (!referenced || cand.entry.size > MAX_INLINE_IMAGE_BYTES) {
      attachments.push(cand.entry);
      continue;
    }
    const bytes = await downloadPart(client, uid, cand.part, MAX_INLINE_IMAGE_BYTES);
    if (bytes.length === 0) {
      cidsComplete = false;
      continue;
    }
    const type = sniffImageType(bytes);
    if (!type) {
      attachments.push(cand.entry); // its bytes are not an image: a file, not something to show
      continue;
    }
    images.set(cand.cid, `data:${type};base64,${bytes.toString('base64')}`);
  }
  if (html && images.size > 0) html = embedImages(html, images);
  attachments.sort((a, b) => partOrder(a.part, b.part));
  const pgp =
    rootPgp ??
    pgpBodyKind({
      pgp: parsed?.pgp ?? null,
      html,
      attachments: attachments.map((a) => ({ contentType: a.type })),
    });
  return { html, text, attachments, cidsComplete, pgp };
}

const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function partOrder(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
