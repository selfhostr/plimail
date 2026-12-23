// Runs in a worker thread (ai/fileText.ts), one file per thread: the text of a PDF, a Word document, a workbook or a
// text file, for the assistant. Files come from anyone (mail attachments), so everything is bounded: the bytes a ZIP
// may unfold to, the pages, the rows, the characters kept; and the thread itself in memory and in time.
import { parentPort, workerData } from 'node:worker_threads';
import { inflateRawSync } from 'node:zlib';
import { thumbnail } from '../mail/thumbnailWorker.ts';

export type FileKind = 'pdf' | 'docx' | 'xlsx' | 'text' | 'image';
/** Why a file gives nothing: a scan without text is `no_text`, never an empty answer. */
export type FileProblem = 'unsupported' | 'protected' | 'no_text' | 'broken' | 'too_large' | 'busy';

export type FileText =
  | { ok: true; kind: Exclude<FileKind, 'image'>; text: string; truncated: boolean; pages?: number }
  | { ok: true; kind: 'image'; mime: 'image/jpeg' | 'image/webp'; bytes: Uint8Array }
  | { ok: false; reason: FileProblem };

export type FileJob = { bytes: Uint8Array; maxChars: number };

export const MAX_PAGES = 300;
/** What a ZIP container may unfold to, all entries together, and how many entries it may hold. */
export const MAX_UNZIPPED = 60 * 1024 * 1024;
const MAX_ENTRIES = 5_000;
const MAX_ROWS = 2_000;
const MAX_COLUMNS = 60;
const MAX_IMAGE_PIXELS = 40_000_000;
/** Longest side of an image sent to a model: enough to read a screenshot, and no more to pay for. */
const IMAGE_SIDE = 1_600;
const MAX_WEBP_BYTES = 4 * 1024 * 1024;

class Problem extends Error {
  readonly reason: FileProblem;
  constructor(reason: FileProblem) {
    super(reason);
    this.reason = reason;
  }
}

const starts = (b: Uint8Array, sig: readonly number[], at = 0) => sig.every((x, i) => b[at + i] === x);
const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

// ── ZIP ──────────────────────────────────────────────────────────────────────

/** The entries of a ZIP by name, inflated on demand, all of them within MAX_UNZIPPED whatever their headers claim. */
export function openZip(b: Uint8Array): { names: string[]; read: (name: string) => string | null } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 66_000); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Problem('broken');
  const count = v.getUint16(end + 10, true);
  if (count > MAX_ENTRIES) throw new Problem('too_large');
  const entries = new Map<string, { at: number; size: number; method: number; encrypted: boolean }>();
  let at = v.getUint32(end + 16, true);
  for (let i = 0; i < count; i++) {
    if (at + 46 > b.length || v.getUint32(at, true) !== 0x02014b50) throw new Problem('broken');
    const nameLength = v.getUint16(at + 28, true);
    const name = new TextDecoder().decode(b.subarray(at + 46, at + 46 + nameLength));
    entries.set(name, {
      at: v.getUint32(at + 42, true),
      size: v.getUint32(at + 20, true),
      method: v.getUint16(at + 10, true),
      encrypted: (v.getUint16(at + 8, true) & 1) !== 0,
    });
    at += 46 + nameLength + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  // Two entries of one name: this reader and the workbook's could each take another one, past the bounds checked here.
  if (entries.size !== count) throw new Problem('broken');
  let left = MAX_UNZIPPED;
  const read = (name: string): string | null => {
    const e = entries.get(name);
    if (!e) return null;
    if (e.encrypted) throw new Problem('protected');
    if (e.at + 30 > b.length || v.getUint32(e.at, true) !== 0x04034b50) throw new Problem('broken');
    const from = e.at + 30 + v.getUint16(e.at + 26, true) + v.getUint16(e.at + 28, true);
    const raw = b.subarray(from, from + e.size);
    let out: Uint8Array;
    if (e.method === 0) out = raw;
    else if (e.method === 8) {
      try {
        // The declared size is the file's word: the real one is stopped here.
        out = inflateRawSync(raw, { maxOutputLength: Math.max(1, left) });
      } catch (err) {
        throw new Problem(
          (err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? 'too_large' : 'broken',
        );
      }
    } else throw new Problem('unsupported');
    if (out.byteLength > left) throw new Problem('too_large');
    left -= out.byteLength;
    return new TextDecoder().decode(out);
  };
  return { names: [...entries.keys()], read };
}

// ── XML (only what Office writes: no DTD, no entity of the document's own) ──────

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1]?.toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });

/** Text collected up to a cap: `full` tells the reader to stop, and the result that it was cut. */
class Text {
  private readonly parts: string[] = [];
  private length = 0;
  full = false;
  private readonly max: number;
  constructor(max: number) {
    this.max = max;
  }
  add(s: string): void {
    if (this.full || !s) return;
    const room = this.max - this.length;
    if (s.length > room) {
      this.parts.push(s.slice(0, room));
      this.full = true;
    } else this.parts.push(s);
    this.length += Math.min(s.length, room);
  }
  toString(): string {
    return this.parts
      .join('')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
}

const readable = (
  kind: 'pdf' | 'docx' | 'xlsx' | 'text',
  out: Text,
  extra: { cut?: boolean; pages?: number } = {},
): FileText => {
  const text = out.toString();
  if (!text) return { ok: false, reason: 'no_text' };
  return {
    ok: true,
    kind,
    text,
    truncated: out.full || extra.cut === true,
    ...(extra.pages === undefined ? {} : { pages: extra.pages }),
  };
};

// ── Word ─────────────────────────────────────────────────────────────────────

/** The text of `word/document.xml`: paragraphs as lines, table cells apart, deleted text (`w:delText`) left out. */
function docx(xml: string, maxChars: number): FileText {
  const out = new Text(maxChars);
  const token =
    /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\s*\/>|<w:br(?:\s[^>]*)?\/>|<\/w:p>|<\/w:tc>|<\/w:tr>/g;
  for (const m of xml.matchAll(token)) {
    if (out.full) break;
    if (m[1] !== undefined) out.add(plain(m[1]));
    else out.add(/^<\/w:tc|^<w:tab/.test(m[0]) ? '\t' : '\n');
  }
  return readable('docx', out);
}

// ── Workbook ─────────────────────────────────────────────────────────────────

async function xlsx(bytes: Uint8Array, maxChars: number): Promise<FileText> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(bytes, {
    type: 'array',
    sheetRows: MAX_ROWS + 1,
    dense: true,
    cellFormula: false,
    cellStyles: false,
    cellHTML: false,
    cellNF: false,
  });
  const out = new Text(maxChars);
  let cut = false;
  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name];
    if (!sheet || out.full) continue;
    const rows = XLSX.utils.sheet_to_json<string[]>(sheet, {
      header: 1,
      raw: false,
      blankrows: false,
      defval: '',
    });
    if (!rows.length) continue;
    if (rows.length > MAX_ROWS) cut = true;
    out.add(`\n# ${name}\n`);
    for (const row of rows.slice(0, MAX_ROWS)) {
      if (row.length > MAX_COLUMNS) cut = true;
      out.add(`${row.slice(0, MAX_COLUMNS).join('\t').trimEnd()}\n`);
    }
  }
  return readable('xlsx', out, { cut });
}

// ── PDF ──────────────────────────────────────────────────────────────────────

async function pdf(bytes: Uint8Array, maxChars: number): Promise<FileText> {
  // The library names DOMMatrix when it loads, for drawing only: nothing is drawn here.
  const g = globalThis as { DOMMatrix?: unknown; pdfjsWorker?: unknown };
  g.DOMMatrix ??= class {};
  // Its own worker is this thread already: handed over, so that it looks for no file of its own.
  // @ts-expect-error: the package has no types for this file, which is only handed over.
  const worker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  g.pdfjsWorker = worker;
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: bytes,
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (err) {
    return { ok: false, reason: (err as Error).name === 'PasswordException' ? 'protected' : 'broken' };
  }
  const out = new Text(maxChars);
  const pages = Math.min(doc.numPages, MAX_PAGES);
  let read = 0;
  for (let n = 1; n <= pages && !out.full; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    for (const item of content.items) {
      if (!('str' in item)) continue;
      out.add(item.str + (item.hasEOL ? '\n' : ''));
    }
    out.add('\n\n');
    page.cleanup();
    read = n;
  }
  return readable('pdf', out, { cut: read < doc.numPages, pages: doc.numPages });
}

// ── Text and images ──────────────────────────────────────────────────────────

function plainText(bytes: Uint8Array, maxChars: number): FileText {
  let text: string;
  if (starts(bytes, [0xff, 0xfe])) text = new TextDecoder('utf-16le').decode(bytes);
  else if (starts(bytes, [0xfe, 0xff])) text = new TextDecoder('utf-16be').decode(bytes);
  else {
    // A text file holds no NUL and hardly any control character: anything else is a format this does not read.
    const head = bytes.subarray(0, 64 * 1024);
    let odd = 0;
    for (const c of head) {
      if (c === 0) return { ok: false, reason: 'unsupported' };
      if (c < 0x20 && c !== 9 && c !== 10 && c !== 12 && c !== 13 && c !== 27) odd++;
    }
    if (odd * 50 > head.length) return { ok: false, reason: 'unsupported' };
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder('windows-1252').decode(bytes);
    }
  }
  const out = new Text(maxChars);
  out.add(text.replace(/\r\n?/g, '\n'));
  return readable('text', out);
}

function image(bytes: Uint8Array, kind: 'jpeg' | 'png'): FileText {
  try {
    // Scaled down and written again: no EXIF (where the picture was taken) goes to anyone.
    const out = thumbnail({
      bytes,
      kind,
      size: IMAGE_SIDE,
      orientation: 1,
      maxPixels: MAX_IMAGE_PIXELS,
      quality: 85,
    });
    return { ok: true, kind: 'image', mime: 'image/jpeg', bytes: out };
  } catch {
    return { ok: false, reason: 'broken' };
  }
}

/** What a file is, from its bytes and never from its name, then its text. */
export async function readFileText({ bytes, maxChars }: FileJob): Promise<FileText> {
  try {
    if (!bytes.length) return { ok: false, reason: 'no_text' };
    // A PDF may have a few bytes before its header.
    if (ascii(bytes, 0, Math.min(1024, bytes.length)).includes('%PDF-')) return await pdf(bytes, maxChars);
    if (starts(bytes, [0x89, 0x50, 0x4e, 0x47])) return image(bytes, 'png');
    if (starts(bytes, [0xff, 0xd8, 0xff])) return image(bytes, 'jpeg');
    if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
      return bytes.length > MAX_WEBP_BYTES
        ? { ok: false, reason: 'too_large' }
        : { ok: true, kind: 'image', mime: 'image/webp', bytes: bytes.slice() };
    }
    if (starts(bytes, [0x50, 0x4b, 0x03, 0x04])) {
      const zip = openZip(bytes);
      const word = zip.read('word/document.xml');
      if (word !== null) return docx(word, maxChars);
      if (zip.names.includes('xl/workbook.xml')) {
        // Unfolded once within bounds before the workbook reader, which has none, sees it.
        for (const name of zip.names) zip.read(name);
        return await xlsx(bytes, maxChars);
      }
      return { ok: false, reason: 'unsupported' };
    }
    // An OLE container: an old .doc or .xls, or a new one behind a password.
    if (starts(bytes, [0xd0, 0xcf, 0x11, 0xe0])) {
      const locked = Buffer.from(bytes).includes(Buffer.from('EncryptedPackage', 'utf16le'));
      return { ok: false, reason: locked ? 'protected' : 'unsupported' };
    }
    return plainText(bytes, maxChars);
  } catch (err) {
    return { ok: false, reason: err instanceof Problem ? err.reason : 'broken' };
  }
}

if (parentPort && workerData === 'plimail-file-text') {
  const port = parentPort;
  port.once('message', (job: FileJob) => {
    void readFileText(job).then((result) => {
      port.postMessage(
        result,
        result.ok && result.kind === 'image' ? [result.bytes.buffer as ArrayBuffer] : [],
      );
    });
  });
}
