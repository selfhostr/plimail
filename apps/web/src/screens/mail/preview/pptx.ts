// The text of a .pptx, slide by slide, read straight from the slides' XML: one list of paragraphs per slide.
// Shapes, pictures and notes are not drawn. The slide order is the one of presentation.xml, not the file names.
import { listZip, readZipEntry, type ZipEntry } from './zip.ts';

export const MAX_SLIDES = 500;
const MAX_XML = 4 * 1024 * 1024;
const MAX_TOTAL = 40 * 1024 * 1024;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code =
        e[1]?.toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** The paragraphs of one slide's XML. */
export function slideParagraphs(xml: string): string[] {
  const out: string[] = [];
  for (const p of xml.matchAll(/<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g)) {
    let text = '';
    for (const t of (p[1] as string).matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\s*\/?>/g)) {
      text += t[0].startsWith('<a:br') ? '\n' : unescapeXml(t[1] ?? '');
    }
    text = text.trim();
    if (text) out.push(text);
  }
  return out;
}

function attr(tag: string, name: string): string | undefined {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
}

/** Slide entries in presentation order; the file names' order when the relationships cannot be read. */
function orderedSlides(entries: ZipEntry[], presentation: string | null, rels: string | null): ZipEntry[] {
  const slides = new Map(
    entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name)).map((e) => [e.name, e]),
  );
  const byNumber = () =>
    [...slides.values()].sort(
      (a, b) => Number(/(\d+)\.xml$/.exec(a.name)?.[1]) - Number(/(\d+)\.xml$/.exec(b.name)?.[1]),
    );
  if (!presentation || !rels) return byNumber();
  const targets = new Map<string, string>();
  for (const r of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(r[0], 'Id');
    const target = attr(r[0], 'Target');
    if (id && target) targets.set(id, target.startsWith('/') ? target.slice(1) : `ppt/${target}`);
  }
  const ordered: ZipEntry[] = [];
  for (const s of presentation.matchAll(/<p:sldId\b[^>]*>/g)) {
    const rid = attr(s[0], 'r:id');
    const entry = rid ? slides.get(targets.get(rid) ?? '') : undefined;
    if (entry) ordered.push(entry);
  }
  return ordered.length ? ordered : byNumber();
}

export async function pptxSlides(bytes: Uint8Array): Promise<string[][]> {
  const entries = listZip(bytes);
  const find = (name: string) => entries.find((e) => e.name === name);
  const text = async (name: string) => {
    const e = find(name);
    return e ? new TextDecoder().decode(await readZipEntry(bytes, e, MAX_XML)) : null;
  };
  const slides = orderedSlides(
    entries,
    await text('ppt/presentation.xml'),
    await text('ppt/_rels/presentation.xml.rels'),
  );
  if (slides.length === 0) throw new Error('no slides');
  const out: string[][] = [];
  let total = 0;
  for (const e of slides.slice(0, MAX_SLIDES)) {
    total += e.size;
    if (total > MAX_TOTAL) break;
    out.push(slideParagraphs(new TextDecoder().decode(await readZipEntry(bytes, e, MAX_XML))));
  }
  return out;
}
