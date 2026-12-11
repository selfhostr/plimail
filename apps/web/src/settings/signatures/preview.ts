// What a signature's HTML looks like as plain text. The HTML is parsed into an inert document (DOMParser
// runs no script and loads nothing) and only its text is read: it is never put in the page.

import { isRasterDataUrl } from './images.ts';

const BLOCKS = 'br,p,div,li,tr,h1,h2,h3,hr,blockquote';

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

/** The text of `html`, blocks and line breaks read as spaces, cut at `max` characters. */
export function plainPreview(html: string, max = 110): string {
  const doc = parse(html);
  for (const el of doc.body.querySelectorAll(BLOCKS)) el.after(' ');
  const text = (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * What the editor cannot keep: images that are not a raster picture or an uploaded, https or data: one,
 * tables and the other tags the library accepts but the bar lacks.
 */
export function hasUneditableContent(html: string): boolean {
  if (!html.trim()) return false;
  const body = parse(html).body;
  const badData = [...body.querySelectorAll('img[src^="data:" i]')].some(
    (img) => !isRasterDataUrl(img.getAttribute('src') ?? ''),
  );
  return (
    badData || body.querySelector('img:not([src]),table,font,center,hr,h1,h2,h3,u,s,del,[style]') !== null
  );
}
