// A message body read from its blob (RFC 8621 Email.blobId: the raw message): parsed by @plimail/mime, the
// same parser the corpus differential holds to what IMAP reports, so part ids, attachment names and the
// text are those of an IMAP account. The caller sanitizes the HTML and stores it as the IMAP engine does.
import {
  type AttachmentEntry,
  MAX_INLINE_IMAGE_BYTES,
  renderCalendarInvite,
  sniffImageType,
} from '@plimail/imap';
import { type Leaf, type ParsedAttachment, parseMessage, pgpBodyKind, walkLeaves } from '@plimail/mime';

export type RawBody = {
  /** Not sanitized; `cid:` references to images in the message replaced by data: URIs. */
  html: string | null;
  text: string | null;
  attachments: Array<AttachmentEntry & { contentId?: string }>;
  cidsComplete: boolean;
  pgp: 'encrypted' | 'signed' | null;
  warnings: string[];
  messageId: string | null;
};

const CID_REFERENCE = /(["'(]\s*)cid:(?:<([^"'\s)<>]+)>|([^"'\s)<>]+))/gi;

function cidKey(raw: string): string {
  try {
    return decodeURIComponent(raw).toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}

function decodeQuotedPrintable(bytes: Uint8Array): Uint8Array {
  const s = Buffer.from(bytes)
    .toString('latin1')
    .replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x3d && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      out.push(Number.parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(c & 0xff);
  }
  return Uint8Array.from(out);
}

/** A leaf's bytes without its transfer encoding. */
export function decodeTransfer(body: Uint8Array, cte: string | null): Uint8Array {
  if (cte === 'base64') return new Uint8Array(Buffer.from(Buffer.from(body).toString('latin1'), 'base64'));
  if (cte === 'quoted-printable') return decodeQuotedPrintable(body);
  return body;
}

export type RawPart = { partId: string; contentType: string; filename: string | null; data: Uint8Array };

/** Parts of a raw message by IMAP part id, transfer encoding removed; a part id that does not exist is left out. */
export async function partsOfRaw(raw: Uint8Array, partIds: readonly string[]): Promise<RawPart[]> {
  const leaves = new Map(walkLeaves(raw).map((l) => [l.partId, l]));
  const names = new Map<string, string | null>();
  if (partIds.some((p) => leaves.has(p))) {
    for (const a of (await parseMessage(raw)).attachments) names.set(a.partId, a.filename);
  }
  const out: RawPart[] = [];
  for (const partId of partIds) {
    const leaf = leaves.get(partId);
    if (!leaf) continue;
    out.push({
      partId,
      contentType: leaf.contentType,
      filename: names.get(partId) ?? null,
      data: decodeTransfer(leaf.body, leaf.cte),
    });
  }
  return out;
}

// The size is the part's encoded size, as IMAP's BODYSTRUCTURE gives it, so both engines show the same.
const entry = (a: ParsedAttachment, leaf: Leaf | undefined): AttachmentEntry & { contentId?: string } => ({
  part: a.partId,
  filename: a.filename ?? '',
  type: a.contentType,
  encoding: leaf?.cte ?? '',
  size: leaf ? leaf.body.byteLength : a.size,
  disposition: a.disposition ?? '',
  ...(a.contentId ? { contentId: a.contentId } : {}),
});

/** What a reader needs of a raw message: text, HTML with its referenced inline images, the attachment list. */
export async function bodyOfRaw(raw: Uint8Array): Promise<RawBody> {
  const parsed = await parseMessage(raw);
  let html = parsed.html;
  let text = parsed.text;
  if (!html && !text) {
    // An invitation with no other body: a readable card, as the IMAP reader shows it.
    for (const cal of parsed.calendars) {
      const invite = renderCalendarInvite(cal.content);
      if (invite) {
        ({ html, text } = invite);
        break;
      }
      text ??= cal.content;
    }
  }
  const leaves = new Map(walkLeaves(raw).map((l) => [l.partId, l]));
  const wanted = new Set<string>();
  if (html) for (const m of html.matchAll(CID_REFERENCE)) wanted.add(cidKey(m[2] ?? m[3] ?? ''));
  const byCid = new Map<string, string>();
  let cidsComplete = true;
  const attachments: RawBody['attachments'] = [];
  for (const a of parsed.attachments) {
    const leaf = leaves.get(a.partId);
    const cid = a.contentId?.toLowerCase() ?? '';
    const inline = cid !== '' && wanted.has(cid) && !byCid.has(cid) && a.contentType.startsWith('image/');
    if (inline && leaf && a.size <= MAX_INLINE_IMAGE_BYTES) {
      const bytes = decodeTransfer(leaf.body, leaf.cte);
      const type = bytes.byteLength > 0 ? sniffImageType(bytes) : '';
      if (type) {
        byCid.set(cid, `data:${type};base64,${Buffer.from(bytes).toString('base64')}`);
        if (a.disposition === 'attachment') attachments.push(entry(a, leaf));
        continue;
      }
      if (bytes.byteLength === 0) cidsComplete = false;
    }
    attachments.push(entry(a, leaf));
  }
  if (html && byCid.size > 0) {
    html = html.replace(CID_REFERENCE, (match, lead: string, bracketed?: string, bare?: string) => {
      const uri = byCid.get(cidKey(bracketed ?? bare ?? ''));
      return uri ? `${lead}${uri}` : match;
    });
  }
  const pgp = pgpBodyKind({
    pgp: parsed.pgp,
    html,
    attachments: attachments.map((a) => ({ contentType: a.type })),
  });
  return {
    html,
    text,
    attachments,
    cidsComplete,
    pgp,
    warnings: parsed.warnings,
    messageId: parsed.headers.messageId,
  };
}
