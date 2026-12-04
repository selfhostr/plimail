// What the reading pane needs of an attachment before the preview opens: the kind and the URLs. The preview itself
// (AttachmentPreview.tsx, with the image zoom) loads when a first attachment is opened.
import { buildPath, route } from '@plimail/client';

export type Attachment = { part: string; filename: string; type: string; size: number };

const IMAGE = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i;
const PDF = /^application\/pdf$/i;

export type PreviewKind = 'image' | 'pdf' | null;

export function previewKind(a: Pick<Attachment, 'type' | 'filename'>): PreviewKind {
  const type = a.type.split(';')[0]?.trim() ?? '';
  if (IMAGE.test(type)) return 'image';
  if (PDF.test(type) || (/octet-stream/i.test(type) && /\.pdf$/i.test(a.filename))) return 'pdf';
  return null;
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
