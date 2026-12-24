// The guards around a .docx: what the tile reads of it, and what may be handed to mammoth, whose time grows with the
// number of XML elements (tens of microseconds each) while a few KB of ZIP can hold millions.
import { unescapeXml } from './pptx.ts';
import { listZip, readZipEntry, unfoldZip } from './zip.ts';

/** Most XML elements converted: a book of several hundred pages. */
export const MAX_ELEMENTS = 300_000;
/** How much of the document's XML the tile reads: far more than its few lines need. */
const MAX_HEAD = 512 * 1024;

function countElements(b: Uint8Array): number {
  let n = 0;
  for (let i = b.indexOf(0x3c); i >= 0; i = b.indexOf(0x3c, i + 1)) {
    const next = (b[i + 1] ?? 0) | 0x20;
    if (next >= 0x61 && next <= 0x7a) n++;
  }
  return n;
}

/** The file as it may be given to mammoth; throws when it unfolds to too much. */
export async function safeDocx(bytes: Uint8Array): Promise<ArrayBuffer> {
  const zip = await unfoldZip(bytes);
  if (countElements(zip) > MAX_ELEMENTS) throw new Error('document too large');
  return zip.buffer;
}

/** The start of a document's text, a line per paragraph, from the first MAX_HEAD of its XML. */
export async function docxHead(bytes: Uint8Array): Promise<string> {
  const entries = listZip(bytes);
  const main =
    entries.find((e) => e.name === 'word/document.xml') ??
    entries.find((e) => /^word\/document\d*\.xml$/.test(e.name));
  if (!main) throw new Error('no document');
  const xml = new TextDecoder().decode(await readZipEntry(bytes, main, MAX_HEAD, { truncate: true }));
  let out = '';
  /** Inside mc:Choice: the same content follows in mc:Fallback. */
  let choice = 0;
  // Every part stops at the next `<`, so the text is read once.
  for (const [, close, tag, rest, text] of xml.matchAll(
    /<(\/?)(w:p|w:t|w:tab|w:br|w:cr|w:noBreakHyphen|mc:Choice)(?=[\s/>])([^<>]*)>([^<]*)/g,
  )) {
    if (tag === 'mc:Choice') choice += close ? -1 : rest?.endsWith('/') ? 0 : 1;
    else if (choice > 0) continue;
    else if (close) out += tag === 'w:p' ? '\n' : '';
    else if (tag === 'w:t') out += unescapeXml(text as string);
    else if (tag === 'w:tab') out += '\t';
    else if (tag === 'w:br' || tag === 'w:cr') out += '\n';
    else if (tag === 'w:noBreakHyphen') out += '\u2011';
  }
  return out;
}
