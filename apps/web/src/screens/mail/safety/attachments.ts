// Which attachments are asked about before they download. The list of risky extensions is the server's
// (`risk` on each attachment, asked on #49): it is not copied here. This side only adds what the name itself
// shows: direction controls that write `fdp.exe` for `exe.pdf`, which no extension list catches.
import type { AttachmentRisk } from './routes.ts';

// Bidirectional controls and marks: they reorder what follows them on screen, never in the file name.
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** The name as it really is, direction controls removed. */
export function plainName(filename: string): string {
  return filename.replace(BIDI, '');
}

export type Risk = {
  level: AttachmentRisk;
  /** The real extension, upper case (`EXE`), when it has one. */
  ext: string | null;
};

/**
 * Null when the file opens like any other. A name with direction controls counts as `warn` whatever its
 * extension says: it was written to look like something else.
 */
export function attachmentRisk(a: { filename: string; risk?: AttachmentRisk | null }): Risk | null {
  const name = plainName(a.filename);
  const disguised = name !== a.filename;
  const level = a.risk ?? (disguised ? 'warn' : null);
  if (!level) return null;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : null;
  return { level, ext };
}

/** Saves a file the way its link would, once the user said yes. */
export function saveFile(href: string, filename: string) {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
}
