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

type Transfer = Pick<DataTransfer, 'setData' | 'effectAllowed'>;

/** Fills the drag of a tile that may download. `href` is relative to the page; the drag carries it absolute. */
export function fillFileDrag(
  dt: Transfer,
  file: { type: string; filename: string },
  href: string,
  origin: string,
): void {
  const url = new URL(href, origin).href;
  dt.effectAllowed = 'copy';
  dt.setData('DownloadURL', downloadUrlValue(file.type, file.filename, url));
  dt.setData('text/uri-list', url);
  dt.setData('text/plain', url);
}
