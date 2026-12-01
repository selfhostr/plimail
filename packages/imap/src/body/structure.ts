// Reads an IMAP BODYSTRUCTURE into what a body fetch needs: which parts are the text and HTML body,
// which are images the HTML may reference by Content-ID, and which are attachments.

/** The fields of imapflow's `MessageStructure` that the body fetch reads. */
export interface StructNode {
  part?: string;
  type?: string;
  parameters?: Record<string, string>;
  id?: string;
  encoding?: string;
  size?: number;
  disposition?: string;
  dispositionParameters?: Record<string, string>;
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
}

export interface BodyPart {
  part: string;
  type: 'text/plain' | 'text/html';
  charset: string | null;
  size: number;
}

export interface InlineCandidate {
  part: string;
  cid: string;
  /** What the structure says; the bytes decide whether it is shown as an image. */
  type: string;
  entry: AttachmentEntry;
}

export interface Analysis {
  bodyParts: BodyPart[];
  inline: InlineCandidate[];
  attachments: AttachmentEntry[];
}

export const MAX_ATTACHED_MESSAGES = 50;
const MAX_FILENAME = 255;
// Bidi overrides and isolates, marks and controls: a name must not be able to reorder what the user reads.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f‪-‮⁦-⁩‏؜]/g;
const MAX_DEPTH = 50;

export function cleanFilename(name: string): string {
  return name.replace(UNSAFE_NAME_CHARS, '').slice(0, MAX_FILENAME);
}

const RASTER_NAME = /\.(png|gif|jpe?g|jpe|jfif|webp|bmp|avif)$/i;

function isLikelyImage(type: string, filename: string): boolean {
  return type.startsWith('image/') || (type === 'application/octet-stream' && RASTER_NAME.test(filename));
}

export function analyzeStructure(root: StructNode): Analysis {
  const out: Analysis = { bodyParts: [], inline: [], attachments: [] };
  let attachedMessages = 0;

  const visit = (node: StructNode, depth: number) => {
    if (node.childNodes?.length && depth < MAX_DEPTH) {
      for (const child of node.childNodes) visit(child, depth + 1);
      return;
    }
    const part = node.part ?? '1';
    const type = (node.type ?? 'application/octet-stream').toLowerCase();
    const disposition = (node.disposition ?? '').toLowerCase();
    const rawName = node.dispositionParameters?.filename ?? node.parameters?.name ?? '';
    const filename = cleanFilename(rawName);
    const entry: AttachmentEntry = {
      part,
      filename,
      type,
      encoding: (node.encoding ?? '').toLowerCase(),
      size: node.size ?? 0,
      disposition,
    };

    if ((type === 'text/plain' || type === 'text/html') && disposition !== 'attachment' && !rawName) {
      if ((node.size ?? 1) > 0)
        out.bodyParts.push({ part, type, charset: node.parameters?.charset ?? null, size: node.size ?? 0 });
      return;
    }
    // An invitation that is not a named file is handled by the calendar code, not listed.
    if (type === 'text/calendar' && !rawName && disposition !== 'attachment') return;

    const cid = (node.id ?? '').trim().replace(/^<|>$/g, '');
    if (cid && disposition !== 'attachment' && isLikelyImage(type, rawName)) {
      out.inline.push({ part, cid, type, entry });
      return;
    }
    if (type === 'message/rfc822' && ++attachedMessages > MAX_ATTACHED_MESSAGES) return;
    out.attachments.push(entry);
  };
  visit(root, 0);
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
