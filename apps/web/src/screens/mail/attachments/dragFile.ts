// Dragging a tile out of the window. Chrome and Edge read `DownloadURL` (`<type>:<name>:<url>`) and drop the
// file itself on the desktop, in Explorer or in Finder, fetching it with the page's own cookie; the URL is the
// same-origin, attachment-disposition one of the Download button, with no token in it. Firefox and Safari have no
// `DownloadURL`: they take `text/uri-list` and `text/plain`, so a drop there is the link, not the file.

/** `<type>:<name>:<url>`. The browser splits at the first two colons and does not decode the name, so a colon, a
 * slash or a line break in the name would cut it short: they become `_`. Spaces and accents stay as they are. */
export function downloadUrlValue(type: string, filename: string, url: string): string {
  const mime = type.split(';')[0]?.trim().toLowerCase() ?? '';
  const safeType = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mime)
    ? mime
    : 'application/octet-stream';
  const name = filename.replace(/[:/\\\r\n\0]+/g, '_').trim() || 'attachment';
  return `${safeType}:${name}:${url}`;
}

/** What a tile carries for a compose window of this app: the message, the part and what the file looks like. */
export const ATTACHMENT_DRAG_TYPE = 'application/x-plimail-attachment';

export type AttachmentDrag = {
  messageId: string;
  attachmentId: string;
  name: string;
  size: number;
  type: string;
};

/** The attachment a drag carries, or null when it carries none (or something that is not ours). */
export function parseAttachmentDrag(dt: Pick<DataTransfer, 'getData'> | null): AttachmentDrag | null {
  if (!dt) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(dt.getData(ATTACHMENT_DRAG_TYPE));
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const v = raw as Record<string, unknown>;
  if (
    typeof v.messageId !== 'string' ||
    typeof v.attachmentId !== 'string' ||
    !v.messageId ||
    !v.attachmentId
  )
    return null;
  return {
    messageId: v.messageId,
    attachmentId: v.attachmentId,
    name: typeof v.name === 'string' && v.name ? v.name : 'attachment',
    size: typeof v.size === 'number' ? v.size : 0,
    type: typeof v.type === 'string' && v.type ? v.type : 'application/octet-stream',
  };
}

// A drop on another web page needs a real `File` in the drag, and a browser cannot make one from a URL while
// the drag starts. So the bytes are fetched ahead (pointer over the tile, or a press on it) and kept, small
// and few; `dragstart` then adds the file if it is already there, and goes without otherwise.
const PREFETCH_MAX_BYTES = 25 * 1024 * 1024;
const KEEP = 6;
const absolute = (href: string) => new URL(href, globalThis.location?.origin ?? 'http://localhost').href;
const kept = new Map<string, Promise<File>>();
const ready = new Map<string, File>();

/** The file for `url`, fetched once with the page's cookie; the same promise for every caller. */
export function fetchFile(href: string, name: string, type: string): Promise<File> {
  const url = absolute(href);
  const known = kept.get(url);
  if (known) return known;
  const p = fetch(url, { credentials: 'same-origin' }).then(async (res) => {
    if (!res.ok) throw new Error(`attachment ${res.status}`);
    const blob = await res.blob();
    const file = new File([blob], name, { type: type || blob.type || 'application/octet-stream' });
    ready.set(url, file);
    return file;
  });
  kept.set(url, p);
  p.catch(() => kept.delete(url));
  while (kept.size > KEEP) {
    const oldest = kept.keys().next().value as string;
    kept.delete(oldest);
    ready.delete(oldest);
  }
  return p;
}

/** Starts fetching a tile's file ahead of a drag, unless it is too large to hold. */
export function prefetchFile(href: string, file: { filename: string; type: string; size: number }): void {
  if (file.size > PREFETCH_MAX_BYTES || kept.has(absolute(href))) return;
  fetchFile(href, file.filename, file.type).catch(() => {});
}

/** The file, when the prefetch is over. */
export function peekFile(href: string): File | undefined {
  return ready.get(absolute(href));
}

/** For tests. */
export function forgetFiles(): void {
  kept.clear();
  ready.clear();
}

type Transfer = Pick<DataTransfer, 'setData' | 'effectAllowed'> & {
  items?: { add: (data: File) => unknown };
};

/**
 * Fills the drag of a tile that may download. `href` is relative to the page; the drag carries it absolute.
 * `internal` is the tile's identity for a compose window of this app; `file`, when the prefetch is over, is what
 * another web page (Odoo, a drop zone) takes.
 */
export function fillFileDrag(
  dt: Transfer,
  file: { type: string; filename: string },
  href: string,
  origin: string,
  extra?: { internal?: AttachmentDrag; file?: File },
): void {
  const url = new URL(href, origin).href;
  dt.effectAllowed = 'copy';
  dt.setData('DownloadURL', downloadUrlValue(file.type, file.filename, url));
  dt.setData('text/uri-list', url);
  dt.setData('text/plain', url);
  if (extra?.internal) dt.setData(ATTACHMENT_DRAG_TYPE, JSON.stringify(extra.internal));
  if (extra?.file && dt.items) {
    try {
      dt.items.add(extra.file);
    } catch {
      // A browser that refuses the file keeps the URL forms above.
    }
  }
}
