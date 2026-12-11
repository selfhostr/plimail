// What the reading pane needs of an attachment before the preview opens: the kind and the URLs. The preview itself
// (AttachmentPreview.tsx and preview/) loads when a first attachment is opened.
import { buildPath, route } from '@plimail/client';

export type Attachment = { part: string; filename: string; type: string; size: number };

export type PreviewKind = 'image' | 'pdf' | 'docx' | 'sheet' | 'csv' | 'pptx' | 'text' | 'markdown' | 'eml';

// The extension decides first: attachment types are often `application/octet-stream`, and a mail client's
// idea of a file's type is the one the viewer has to trust least. Then the declared type.
const BY_EXTENSION: Record<string, PreviewKind> = {
  pdf: 'pdf',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  avif: 'image',
  bmp: 'image',
  docx: 'docx',
  xlsx: 'sheet',
  xls: 'sheet',
  csv: 'csv',
  tsv: 'csv',
  pptx: 'pptx',
  txt: 'text',
  text: 'text',
  log: 'text',
  md: 'markdown',
  markdown: 'markdown',
  eml: 'eml',
};
// Files that can carry script (or macros): download only, whatever type they declare.
const NEVER = new Set(['svg', 'svgz', 'html', 'htm', 'xhtml', 'xml', 'js', 'mjs', 'docm', 'xlsm', 'pptm']);

const IMAGE = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i;
const BY_TYPE: [RegExp, PreviewKind][] = [
  [IMAGE, 'image'],
  [/^application\/pdf$/i, 'pdf'],
  [/^application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document$/i, 'docx'],
  [/^application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet$/i, 'sheet'],
  [/^application\/vnd\.ms-excel$/i, 'sheet'],
  [/^application\/vnd\.openxmlformats-officedocument\.presentationml\.presentation$/i, 'pptx'],
  [/^text\/(csv|tab-separated-values)$/i, 'csv'],
  [/^text\/(markdown|x-markdown)$/i, 'markdown'],
  [/^text\/plain$/i, 'text'],
  [/^message\/rfc822$/i, 'eml'],
];

export function previewKind(a: Pick<Attachment, 'type' | 'filename'>): PreviewKind | null {
  const ext = /\.([a-z0-9]+)$/i.exec(a.filename.trim())?.[1]?.toLowerCase() ?? '';
  if (NEVER.has(ext)) return null;
  const byExt = BY_EXTENSION[ext];
  if (byExt) return byExt;
  const type = a.type.split(';')[0]?.trim() ?? '';
  return BY_TYPE.find(([re]) => re.test(type))?.[1] ?? null;
}

export function attachmentUrl(id: string, part: string): string {
  return buildPath(route('mail.getAttachment').path, { id, part });
}

/**
 * The PDF frame shows the file inline: `inline=1` asks the server for `Content-Disposition: inline`
 * (asked on #49; a download disposition would make the frame download it instead), with the same sandbox
 * CSP, and only for PDFs and images.
 */
export function inlineUrl(id: string, part: string): string {
  return `${attachmentUrl(id, part)}?inline=1`;
}
