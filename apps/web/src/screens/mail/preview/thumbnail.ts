// What a small tile of the reading pane shows of an attachment before it is opened: the first page of a PDF
// drawn to an image, or the first few lines of a Word or text-like file. Reached only by dynamic import, it never
// throws: anything it cannot show is `null` and the tile keeps its icon.
import type { PreviewKind } from '../attachmentFiles.ts';
import { decodeText } from './decode.ts';

export type Thumbnail = { kind: 'image'; url: string; blob: Blob } | { kind: 'text'; lines: string[] };

const MAX_LINES = 6;
const MAX_LINE = 48;
/** Bigger files than this are not read just to draw a tile. */
const MAX_THUMB_BYTES = 12 * 1024 * 1024;

/** The first `max` non-empty lines of `text`, each cut to a width a tile can hold; Markdown marks dropped. */
export function textLines(text: string, opts: { markdown?: boolean; max?: number } = {}): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/, 200)) {
    let line = raw.replace(/\t/g, ' ').trim();
    if (opts.markdown) line = line.replace(/^(#{1,6}\s+|>\s*|[-*+]\s+|```.*)/, '').replace(/[*_`]/g, '');
    if (!line) continue;
    out.push(line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line);
    if (out.length >= (opts.max ?? MAX_LINES)) break;
  }
  return out;
}

const aborted = (signal?: AbortSignal) => signal?.aborted === true;

export async function firstPageThumbnail(
  kind: PreviewKind,
  bytes: ArrayBuffer,
  width: number,
  signal?: AbortSignal,
): Promise<Thumbnail | null> {
  try {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_THUMB_BYTES || aborted(signal)) return null;
    const data = new Uint8Array(bytes);
    if (kind === 'pdf') {
      const { openPdf } = await import('./pdf.ts');
      const { doc, destroy } = await openPdf(data);
      try {
        const page = await doc.getPage(1);
        if (aborted(signal)) return null;
        const scale = Math.max(
          0.1,
          (width * Math.min(window.devicePixelRatio || 1, 2)) / page.getViewport({ scale: 1 }).width,
        );
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        await page.render({ canvas, viewport }).promise;
        const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
        if (!blob || aborted(signal)) return null;
        return { kind: 'image', url: URL.createObjectURL(blob), blob };
      } finally {
        destroy();
      }
    }
    if (kind === 'docx') {
      // Not mammoth: it converts the whole document, and nobody asked for this one yet.
      const { docxHead } = await import('./docx.ts');
      const lines = textLines(await docxHead(data));
      return lines.length && !aborted(signal) ? { kind: 'text', lines } : null;
    }
    if (kind === 'text' || kind === 'markdown' || kind === 'csv') {
      const lines = textLines(decodeText(data.subarray(0, 64 * 1024)), { markdown: kind === 'markdown' });
      return lines.length ? { kind: 'text', lines } : null;
    }
    return null;
  } catch {
    return null;
  }
}
