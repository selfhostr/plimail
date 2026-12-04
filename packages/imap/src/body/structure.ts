// Reads an IMAP BODYSTRUCTURE into what a body fetch needs: which parts are the text and HTML body,
// which are images the HTML may reference by Content-ID, and which are attachments.

import { RISKY_EXTENSIONS } from './riskyExtensions.ts';

/** The fields of imapflow's `MessageStructure` that the body fetch reads. */
export interface StructNode {
  part?: string;
  type?: string;
  parameters?: Record<string, string>;
  id?: string;
  /** Content-Location (BODYSTRUCTURE body-fld-loc). */
  location?: string;
  encoding?: string;
  size?: number;
  disposition?: string;
  dispositionParameters?: Record<string, string>;
  envelope?: { subject?: string };
  childNodes?: StructNode[];
}

/** One entry of the stored `attachments` array (the shape the reader and `getAttachment` use). */
export interface AttachmentEntry {
  part: string;
  filename: string;
  type: string;
  encoding: string;
  size: number;
  disposition: string;
  /** For an attached message: the files inside it, risky ones first. */
  contains?: { filename: string; type: string }[];
}

export interface BodyPart {
  part: string;
  type: 'text/plain' | 'text/html';
  charset: string | null;
  size: number;
}

export interface InlineCandidate {
  part: string;
  /** The Content-ID without its angle brackets, or '' for an image the HTML can name only by `names`. */
  cid: string;
  /** Inside a multipart/related: its Content-Location and file name, which the HTML may use as the URL (RFC 2557). */
  names: string[];
  /** What the structure says; the bytes decide whether it is shown as an image. */
  type: string;
  entry: AttachmentEntry;
  /**
   * Sent as `Content-Disposition: attachment` yet named by its Content-ID (some mailers mark every image so,
   * logos included): shown where the HTML references it, and still listed as the file the sender attached.
   */
  attached?: true;
}

export interface CalendarPart {
  part: string;
  charset: string | null;
}

/**
 * The body parts that were chosen, in the shape of the structure around them, so that `parseMessage` sees
 * which are versions of each other (a multipart/alternative) and which follow each other (anything else).
 */
export type BodyTree = { part: string; type: BodyPart['type'] } | { multipart: string; children: BodyTree[] };

export interface Analysis {
  /** The text and HTML the reader shows: of a multipart/alternative, only the versions it chooses. */
  bodyParts: BodyPart[];
  bodyTree: BodyTree | null;
  /** `text/calendar` parts that are not files: shown only when the message has no other body. */
  calendarParts: CalendarPart[];
  inline: InlineCandidate[];
  attachments: AttachmentEntry[];
}

export const MAX_ATTACHED_MESSAGES = 50;
const MAX_FILENAME = 255;
const MAX_RELATED_NAME = 1000;
// Bidi overrides and isolates, marks and controls: a name must not be able to reorder what the user reads.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f‪-‮⁦-⁩‏؜]/g;
const MAX_DEPTH = 50;
export const MAX_CONTAINED_ATTACHMENTS = 50;

const isRisky = (filename: string): boolean => {
  const dot = filename.lastIndexOf('.');
  return dot > 0 && RISKY_EXTENSIONS.has(filename.slice(dot + 1).toLowerCase());
};

export function cleanFilename(name: string): string {
  return name.replace(UNSAFE_NAME_CHARS, '').slice(0, MAX_FILENAME);
}

const RASTER_NAME = /\.(png|gif|jpe?g|jpe|jfif|webp|bmp|avif)$/i;

function isLikelyImage(type: string, filename: string): boolean {
  return type.startsWith('image/') || (type === 'application/octet-stream' && RASTER_NAME.test(filename));
}

/** Only a part marked as a file counts: a bounce report embeds the original without either mark, and showing it inline is the useful rendering. */
function isAttachedMessage(node: StructNode, type: string): boolean {
  if (type !== 'message/rfc822' || !node.childNodes?.length) return false;
  return (
    (node.disposition ?? '').toLowerCase() === 'attachment' ||
    Boolean(node.dispositionParameters?.filename || node.parameters?.name)
  );
}

function attachedMessageEntry(node: StructNode, depth: number): AttachmentEntry {
  const rawName =
    node.dispositionParameters?.filename ||
    node.parameters?.name ||
    `${(node.envelope?.subject || 'message').slice(0, 80)}.eml`;
  const filename = cleanFilename(rawName.replace(/[\r\n\t]+/g, ' ')).trim() || 'message.eml';
  // The inner files are listed on the .eml itself, so a program hidden in a forward is still seen.
  const inner = analyze(node.childNodes ?? [], depth + 1);
  const all = inner.attachments.flatMap((a) => [
    { filename: a.filename, type: a.type },
    ...(a.contains ?? []),
  ]);
  const contains = [
    ...all.filter((f) => isRisky(f.filename)),
    ...all.filter((f) => !isRisky(f.filename)),
  ].slice(0, MAX_CONTAINED_ATTACHMENTS);
  return {
    part: node.part ?? '1',
    filename,
    type: 'message/rfc822',
    encoding: (node.encoding ?? '7bit').toLowerCase(),
    size: node.size ?? 0,
    disposition: (node.disposition ?? '').toLowerCase(),
    ...(contains.length ? { contains } : {}),
  };
}

export function analyzeStructure(root: StructNode): Analysis {
  return analyze([root], 0);
}

type Kind = BodyPart['type'];

function bodyKind(node: StructNode): Kind | null {
  const type = (node.type ?? '').toLowerCase();
  if (type !== 'text/plain' && type !== 'text/html') return null;
  if ((node.disposition ?? '').toLowerCase() === 'attachment') return null;
  if (node.dispositionParameters?.filename ?? node.parameters?.name) return null;
  return type;
}

// RFC 2046 5.1.4: the versions of a multipart/alternative come in increasing order of preference. The text
// is taken from the last version that has text and the HTML from the last that has HTML, at every level, so
// that an alternative nested in another, or two versions of one kind, never show as two bodies.
function choose(node: StructNode, kinds: readonly Kind[], depth: number, keep: Set<StructNode>): void {
  const type = (node.type ?? '').toLowerCase();
  if (isAttachedMessage(node, type) || type === 'message/rfc822') return; // a message chooses its own body
  if (node.childNodes?.length) {
    if (depth >= MAX_DEPTH) return;
    if (type !== 'multipart/alternative') {
      for (const child of node.childNodes) choose(child, kinds, depth + 1, keep);
      return;
    }
    for (const kind of kinds) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        const found = new Set<StructNode>();
        choose(node.childNodes[i] as StructNode, [kind], depth + 1, found);
        if (found.size === 0) continue;
        for (const n of found) keep.add(n);
        break;
      }
    }
    return;
  }
  const kind = bodyKind(node);
  if (kind && kinds.includes(kind) && (node.size ?? 1) > 0) keep.add(node);
}

function bodyTree(node: StructNode, keep: Set<StructNode>, depth: number): BodyTree | null {
  if (keep.has(node)) return { part: node.part ?? '1', type: bodyKind(node) as Kind };
  const type = (node.type ?? '').toLowerCase();
  if (!node.childNodes?.length || depth >= MAX_DEPTH || isAttachedMessage(node, type)) return null;
  const children = node.childNodes
    .map((c) => bodyTree(c, keep, depth + 1))
    .filter((c): c is BodyTree => c !== null);
  if (children.length === 0) return null;
  // An inline forwarded message is read as more of the body, after what precedes it.
  const multipart = type.startsWith('multipart/') ? type.slice('multipart/'.length) : 'mixed';
  return { multipart, children };
}

function analyze(roots: StructNode[], startDepth: number): Analysis {
  const out: Analysis = { bodyParts: [], bodyTree: null, calendarParts: [], inline: [], attachments: [] };
  const keep = new Set<StructNode>();
  const chooseMessages = (node: StructNode, depth: number) => {
    const type = (node.type ?? '').toLowerCase();
    if (depth >= MAX_DEPTH || isAttachedMessage(node, type)) return;
    if (type === 'message/rfc822')
      for (const c of node.childNodes ?? []) choose(c, ['text/plain', 'text/html'], depth + 1, keep);
    for (const c of node.childNodes ?? []) chooseMessages(c, depth + 1);
  };
  for (const r of roots) {
    choose(r, ['text/plain', 'text/html'], startDepth, keep);
    chooseMessages(r, startDepth);
  }
  const trees = roots.map((r) => bodyTree(r, keep, startDepth)).filter((t): t is BodyTree => t !== null);
  out.bodyTree = trees.length > 1 ? { multipart: 'mixed', children: trees } : (trees[0] ?? null);
  let attachedMessages = 0;

  const visit = (node: StructNode, depth: number, inRelated: boolean) => {
    if (isAttachedMessage(node, (node.type ?? '').toLowerCase()) && depth < MAX_DEPTH) {
      if (++attachedMessages <= MAX_ATTACHED_MESSAGES)
        out.attachments.push(attachedMessageEntry(node, depth));
      return;
    }
    if (node.childNodes?.length && depth < MAX_DEPTH) {
      const related = inRelated || (node.type ?? '').toLowerCase() === 'multipart/related';
      for (const child of node.childNodes) visit(child, depth + 1, related);
      return;
    }
    const part = node.part ?? '1';
    const type = (node.type ?? 'application/octet-stream').toLowerCase();
    const disposition = (node.disposition ?? '').toLowerCase();
    const rawName = node.dispositionParameters?.filename ?? node.parameters?.name ?? '';
    // A nameless file is listed as "attachment", as the old backend named it.
    const filename = cleanFilename(rawName).trim() || 'attachment';
    const entry: AttachmentEntry = {
      part,
      filename,
      type,
      encoding: (node.encoding ?? '').toLowerCase(),
      size: node.size ?? 0,
      disposition,
    };

    if ((type === 'text/plain' || type === 'text/html') && disposition !== 'attachment' && !rawName) {
      // A version its alternative did not choose is neither shown nor a file.
      if (keep.has(node))
        out.bodyParts.push({ part, type, charset: node.parameters?.charset ?? null, size: node.size ?? 0 });
      return;
    }
    // An invitation that is not a named file is handled by the calendar code, not listed.
    if (type === 'text/calendar' && !rawName && disposition !== 'attachment') {
      out.calendarParts.push({ part, charset: node.parameters?.charset ?? null });
      return;
    }

    const cid = (node.id ?? '').trim().replace(/^<|>$/g, '');
    const names = inRelated
      ? [(node.location ?? '').trim(), rawName.trim()].filter((n) => n && n.length <= MAX_RELATED_NAME)
      : [];
    if ((cid || names.length) && disposition !== 'attachment' && isLikelyImage(type, rawName)) {
      out.inline.push({ part, cid, names, type, entry });
      return;
    }
    // Only by its Content-ID: a file name or a location of an attachment is no proof the HTML means it.
    if (cid && disposition === 'attachment' && isLikelyImage(type, rawName)) {
      out.inline.push({ part, cid, names: [], type, entry, attached: true });
      return;
    }
    if (type === 'message/rfc822' && ++attachedMessages > MAX_ATTACHED_MESSAGES) return;
    out.attachments.push(entry);
  };
  for (const r of roots) visit(r, startDepth, false);
  return out;
}

/** The raster type the first bytes show, or '' (an HTML page, an SVG or a PDF named photo.png is not an image). */
export function sniffImageType(bytes: Uint8Array): string {
  if (bytes.length < 3) return '';
  const head = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp';
  if (head.startsWith('BM')) return 'image/bmp';
  if (head.slice(4, 8) === 'ftyp' && ['avif', 'avis'].includes(head.slice(8, 12))) return 'image/avif';
  return '';
}
