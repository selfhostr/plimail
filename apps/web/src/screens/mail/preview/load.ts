// Turns the bytes of an attachment into what the viewer shows. Every library is imported here, on demand, so that
// opening a PDF never loads the spreadsheet reader and a mail that is only read loads none of them.
import { decodeText } from './decode.ts';
import type { EmlLabels } from './eml.ts';
import { renderMarkdown } from './markdown.ts';
import type { PDFDocumentProxy } from './pdf.ts';
import { frameDocument, sanitizePreviewHtml } from './sanitize.ts';
import { csvTable, type SheetTable, workbookTables } from './sheet.ts';

export type Loaded =
  | { type: 'pdf'; doc: PDFDocumentProxy; destroy: () => void }
  | { type: 'html'; srcDoc: string }
  | { type: 'sheets'; sheets: SheetTable[] }
  | { type: 'slides'; slides: string[][] }
  | { type: 'text'; text: string };

/** Files above this are not read in the browser: the preview offers the download. */
export const MAX_PREVIEW_BYTES = 25 * 1024 * 1024;

export type NonImageKind = 'pdf' | 'docx' | 'sheet' | 'csv' | 'pptx' | 'text' | 'markdown' | 'eml';

export async function docxHtml(bytes: Uint8Array): Promise<string> {
  const mammoth = await import('mammoth');
  const { value } = await mammoth.convertToHtml({
    arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  });
  return sanitizePreviewHtml(value);
}

export async function loadPreview(kind: NonImageKind, bytes: Uint8Array, labels: EmlLabels): Promise<Loaded> {
  switch (kind) {
    case 'pdf':
      return { type: 'pdf', ...(await (await import('./pdf.ts')).openPdf(bytes)) };
    case 'docx':
      return { type: 'html', srcDoc: frameDocument(await docxHtml(bytes)) };
    case 'markdown':
      return { type: 'html', srcDoc: frameDocument(sanitizePreviewHtml(renderMarkdown(decodeText(bytes)))) };
    case 'eml': {
      const { emlMarkup } = await import('./eml.ts');
      return { type: 'html', srcDoc: frameDocument(await emlMarkup(bytes, labels)) };
    }
    case 'sheet':
      return { type: 'sheets', sheets: await workbookTables(bytes) };
    case 'csv':
      return { type: 'sheets', sheets: [csvTable(bytes)] };
    case 'pptx':
      return { type: 'slides', slides: await (await import('./pptx.ts')).pptxSlides(bytes) };
    case 'text':
      return { type: 'text', text: decodeText(bytes) };
  }
}
