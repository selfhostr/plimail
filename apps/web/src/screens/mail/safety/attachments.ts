// Which attachments are asked about before they download. The list of risky extensions is the server's
// (`risk` on each attachment, asked on #49): it is not copied here. This side only adds what the name itself
// shows: direction controls that write `fdp.exe` for `exe.pdf`, which no extension list catches.
import type { AttachmentScanReason } from '@plimail/contract';
import type { AttachmentRisk } from './routes.ts';
import { type AttachmentScan, scanLevel } from './scan.ts';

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
  /** What the server's scan found, when it has a verdict for the file. */
  reasons?: AttachmentScanReason[];
};

const RANK: Record<AttachmentRisk, number> = { warn: 1, block: 2 };

/**
 * Null when the file opens like any other. A name with direction controls counts as `warn` whatever its
 * extension says: it was written to look like something else. The server's scan, when given, raises the level
 * to `block` on a `danger` verdict; a `warn` verdict only shows its badge and asks nothing by itself. When only
 * the scan asks, its reasons are the question's.
 */
export function attachmentRisk(
  a: { filename: string; risk?: AttachmentRisk | null },
  scan?: AttachmentScan | null,
): Risk | null {
  const name = plainName(a.filename);
  const disguised = name !== a.filename;
  const named = a.risk ?? (disguised ? 'warn' : null);
  const scanned = scan?.verdict === 'danger' ? scanLevel(scan) : null;
  const level = named && scanned ? (RANK[scanned] > RANK[named] ? scanned : named) : (named ?? scanned);
  if (!level) return null;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : null;
  // Asked only because of the bytes: the question gives the scan's reasons, the name has nothing to say.
  return !named && scan?.reasons.length ? { level, ext, reasons: scan.reasons } : { level, ext };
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
