// Readers of the few container formats the attachment scan looks into (attachmentScan.ts): the ZIP central
// directory, RAR and 7z headers, PDF names, OLE streams. Every reader takes untrusted bytes: each offset is
// checked against the length before it is read, loops are capped, and a reader that cannot make sense of its
// input says so (null or false) rather than throwing.
import { constants, inflateSync } from 'node:zlib';

const bytesView = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength);

function u16(b: Uint8Array, at: number): number {
  return (b[at] as number) | ((b[at + 1] as number) << 8);
}

function u32(b: Uint8Array, at: number): number {
  return (
    ((b[at] as number) | ((b[at + 1] as number) << 8) | ((b[at + 2] as number) << 16)) +
    (b[at + 3] as number) * 0x1000000
  );
}

/** A little-endian 64-bit value, or Infinity past 2^53 (no offset of a file held in memory gets there). */
function u64(b: Uint8Array, at: number): number {
  const high = u32(b, at + 4);
  return high >= 0x200000 ? Number.POSITIVE_INFINITY : high * 0x100000000 + u32(b, at);
}

export function startsWith(b: Uint8Array, sig: readonly number[], at = 0): boolean {
  if (at + sig.length > b.byteLength) return false;
  for (let i = 0; i < sig.length; i++) if (b[at + i] !== sig[i]) return false;
  return true;
}

/** Whether `needle` (ASCII, or UTF-16LE when `wide`) occurs in `b`. */
export function contains(b: Uint8Array, needle: string, wide = false): boolean {
  return bytesView(b).indexOf(Buffer.from(needle, wide ? 'utf16le' : 'latin1')) >= 0;
}

// ── ZIP ─────────────────────────────────────────────────────────────────────

export type ZipEntry = { name: string; encrypted: boolean };
/** `complete` is false when the listing stopped early (entry cap, or a damaged directory). */
export type ZipListing = { entries: ZipEntry[]; complete: boolean };

export const MAX_ZIP_ENTRIES = 10_000;

const CEN = 0x02014b50;
const LOC = 0x04034b50;
const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const EOCD64_LOCATOR = 0x07064b50;

export const isZip = (b: Uint8Array) =>
  startsWith(b, [0x50, 0x4b, 0x03, 0x04]) ||
  startsWith(b, [0x50, 0x4b, 0x05, 0x06]) ||
  startsWith(b, [0x50, 0x4b, 0x07, 0x08]);

/** Longest entry name kept. */
export const MAX_ENTRY_NAME = 1024;

/**
 * What a file name ends with without showing it or counting: white space, dots (Windows drops both) and direction
 * controls. Read from the end, character by character: a pattern anchored there starts again at each space.
 */
export function trimNameEnd(name: string): string {
  let end = name.length;
  while (end > 0 && /[\s.\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(name[end - 1] as string)) end--;
  return name.slice(0, end);
}

/** An entry's name; past MAX_ENTRY_NAME its end, which holds the extension, whatever pads it. */
function entryName(b: Uint8Array, at: number, length: number, utf8: boolean): string {
  // Not UTF-8: code page 437 by the format, which shares ASCII (all an extension needs) with latin1.
  const name = bytesView(b).toString(utf8 ? 'utf8' : 'latin1', at, at + length);
  return name.length > MAX_ENTRY_NAME ? trimNameEnd(name).slice(-MAX_ENTRY_NAME) : name;
}

/** The End Of Central Directory record, searched backwards over the longest comment a ZIP can have. */
function findEocd(b: Uint8Array): number {
  const stop = Math.max(0, b.byteLength - 22 - 0xffff);
  for (let at = b.byteLength - 22; at >= stop; at--) if (u32(b, at) === EOCD) return at;
  return -1;
}

function centralDirectory(b: Uint8Array): ZipListing | null {
  const eocd = findEocd(b);
  if (eocd < 0) return null;
  let count = u16(b, eocd + 10);
  let size = u32(b, eocd + 12);
  let offset = u32(b, eocd + 16);
  const locator = eocd - 20;
  if ((count === 0xffff || offset === 0xffffffff || size === 0xffffffff) && locator >= 0) {
    if (u32(b, locator) === EOCD64_LOCATOR) {
      const at = u64(b, locator + 8);
      if (at + 56 <= b.byteLength && u32(b, at) === EOCD64) {
        count = u64(b, at + 32);
        size = u64(b, at + 40);
        offset = u64(b, at + 48);
      }
    }
  }
  // Data before the archive (a self-extractor stub) shifts every offset: the directory ends at the EOCD.
  if (!(offset + 4 <= b.byteLength && u32(b, offset) === CEN) && size <= eocd) offset = eocd - size;
  if (!(offset + 4 <= b.byteLength && u32(b, offset) === CEN))
    return count === 0 ? { entries: [], complete: true } : null;
  const entries: ZipEntry[] = [];
  let at = offset;
  while (entries.length < Math.min(count, MAX_ZIP_ENTRIES)) {
    if (at + 46 > b.byteLength || u32(b, at) !== CEN) return { entries, complete: false };
    const flags = u16(b, at + 8);
    const nameLength = u16(b, at + 28);
    const next = at + 46 + nameLength + u16(b, at + 30) + u16(b, at + 32);
    if (next > b.byteLength) return { entries, complete: false };
    entries.push({
      name: entryName(b, at + 46, nameLength, (flags & 0x800) !== 0),
      encrypted: (flags & 1) !== 0,
    });
    at = next;
  }
  return { entries, complete: entries.length === count };
}

/** The local headers from the start, for an archive whose central directory is missing or damaged. */
function localHeaders(b: Uint8Array): ZipListing | null {
  const entries: ZipEntry[] = [];
  let at = 0;
  while (entries.length < MAX_ZIP_ENTRIES && at + 30 <= b.byteLength && u32(b, at) === LOC) {
    const flags = u16(b, at + 6);
    const compressed = u32(b, at + 18);
    const nameLength = u16(b, at + 26);
    const data = at + 30 + nameLength + u16(b, at + 28);
    if (data > b.byteLength) break;
    entries.push({
      name: entryName(b, at + 30, nameLength, (flags & 0x800) !== 0),
      encrypted: (flags & 1) !== 0,
    });
    // A size written after the data (bit 3) leaves no way to find the next header without inflating.
    if (flags & 8 && compressed === 0) return { entries, complete: false };
    at = data + compressed;
  }
  if (entries.length === 0) return null;
  return { entries, complete: at + 4 <= b.byteLength && u32(b, at) === CEN };
}

/** The entries of a ZIP: its central directory, else its local headers; null when neither reads. */
export function zipEntries(b: Uint8Array): ZipListing | null {
  const central = centralDirectory(b);
  if (central?.complete) return central;
  const local = localHeaders(b);
  if (!central) return local;
  if (!local) return central;
  // Both partial: the one that saw more, and an encryption flag either saw.
  const seen = [...central.entries, ...local.entries];
  return { entries: seen, complete: false };
}

// ── RAR ─────────────────────────────────────────────────────────────────────

const RAR4 = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00];
const RAR5 = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00];
const MAX_RAR_BLOCKS = 10_000;

export const isRar = (b: Uint8Array) => startsWith(b, RAR4) || startsWith(b, RAR5);

/** RAR 5 variable-length integer: the value and the offset after it, or null past the end or 8 bytes. */
function vint(b: Uint8Array, at: number): { value: number; next: number } | null {
  let value = 0;
  for (let i = 0; i < 8; i++) {
    if (at + i >= b.byteLength) return null;
    const byte = b[at + i] as number;
    value += (byte & 0x7f) * 2 ** (7 * i);
    if ((byte & 0x80) === 0) return { value, next: at + i + 1 };
  }
  return null;
}

function rar4Encrypted(b: Uint8Array): boolean {
  let at = RAR4.length;
  for (let n = 0; n < MAX_RAR_BLOCKS && at + 7 <= b.byteLength; n++) {
    const type = b[at + 2] as number;
    const flags = u16(b, at + 3);
    const size = u16(b, at + 5);
    if (size < 7) return false;
    if (type === 0x73 && flags & 0x0080) return true; // archive header: the headers are encrypted
    if (type === 0x74 && flags & 0x0004) return true; // file header: the file is encrypted
    if (type === 0x7b) return false; // end of archive
    const added = (flags & 0x8000 || type === 0x74) && at + 11 <= b.byteLength ? u32(b, at + 7) : 0;
    at += size + added;
  }
  return false;
}

function rar5Encrypted(b: Uint8Array): boolean {
  let at = RAR5.length;
  for (let n = 0; n < MAX_RAR_BLOCKS; n++) {
    const size = vint(b, at + 4); // after the header CRC32
    if (!size || size.value === 0) return false;
    const end = size.next + size.value;
    const type = vint(b, size.next);
    const flags = type && vint(b, type.next);
    if (!type || !flags) return false;
    if (type.value === 4) return true; // archive encryption header: everything after it is encrypted
    if (type.value === 5) return false; // end of archive
    let next = flags.next;
    let extra = 0;
    let data = 0;
    if (flags.value & 1) {
      const v = vint(b, next);
      if (!v) return false;
      extra = v.value;
      next = v.next;
    }
    if (flags.value & 2) {
      const v = vint(b, next);
      if (!v) return false;
      data = v.value;
    }
    // A file or service header ends with its extra area, a list of records; record type 1 is encryption.
    if ((type.value === 2 || type.value === 3) && extra > 0 && extra <= size.value) {
      let rec = end - extra;
      while (rec < end) {
        const length = vint(b, rec);
        const recType = length && vint(b, length.next);
        if (!length || !recType || length.value === 0) break;
        if (recType.value === 1) return true;
        rec = length.next + length.value;
      }
    }
    at = end + data;
    if (at >= b.byteLength) return false;
  }
  return false;
}

/** Whether a RAR (4 or 5) has encrypted headers or an encrypted file. */
export function rarEncrypted(b: Uint8Array): boolean {
  if (startsWith(b, RAR5)) return rar5Encrypted(b);
  if (startsWith(b, RAR4)) return rar4Encrypted(b);
  return false;
}

// ── 7z ──────────────────────────────────────────────────────────────────────

const SEVEN_Z = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c];
const AES_CODER = [0x06, 0xf1, 0x07, 0x01];

export const isSevenZip = (b: Uint8Array) => startsWith(b, SEVEN_Z);

/**
 * Whether the header of a 7z names the AES coder (06 F1 07 01). The header is read where the start header
 * points; when it is itself compressed (files encrypted, names not), the coder is inside and not seen.
 */
export function sevenZipEncrypted(b: Uint8Array): boolean {
  if (!isSevenZip(b) || b.byteLength < 32) return false;
  const start = 32 + u64(b, 12);
  const size = u64(b, 20);
  if (!Number.isFinite(start) || start >= b.byteLength) return false;
  const end = Math.min(b.byteLength, start + (Number.isFinite(size) ? size : 0));
  for (let at = Math.max(start, 1); at + AES_CODER.length <= end; at++) {
    // A coder id is preceded by its flags byte, whose low nibble is the id size (4).
    if (startsWith(b, AES_CODER, at) && ((b[at - 1] as number) & 0x0f) === 4) return true;
  }
  return false;
}

// ── PDF ─────────────────────────────────────────────────────────────────────

const PDF_ACTIONS = new Set(['JavaScript', 'JS', 'OpenAction', 'AA', 'Launch']);
/** A name: `/` then regular characters (anything but white space and delimiters). */
const NAME = /\/([^\s\0()<>[\]{}/%]+)/g;
const FLATE = '/FlateDecode';
/** Object streams tried, read or not. */
const MAX_OBJECT_STREAMS = 256;
const MAX_INFLATED_STREAM = 8 * 1024 * 1024;
const MAX_INFLATED_TOTAL = 32 * 1024 * 1024;

/** `%PDF-` within the first KiB, where readers look for it. */
export function isPdf(b: Uint8Array): boolean {
  const head = bytesView(b).subarray(0, 1024);
  return head.indexOf('%PDF-', 0, 'latin1') >= 0;
}

/** A name with its `#xx` escapes decoded (`/J#61vaScript` is `/JavaScript`). */
function decodeName(raw: string): string {
  return raw.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function hasActionName(text: string): boolean {
  for (const m of text.matchAll(NAME)) {
    const name = m[1] as string;
    // Longer than the longest action with every character escaped: not one of them.
    if (name.length <= 30 && PDF_ACTIONS.has(name.includes('#') ? decodeName(name) : name)) return true;
  }
  return false;
}

/** Finds `word` in `text` for positions asked in increasing order: the text is read once, however many asks. */
class Finder {
  private readonly text: string;
  private readonly word: string;
  private next: number;
  private found = -1;

  constructor(text: string, word: string) {
    this.text = text;
    this.word = word;
    this.next = text.indexOf(word);
  }

  /** The first place at or after `at`, or -1. */
  first(at: number): number {
    if (this.next >= 0 && this.next < at) this.next = this.text.indexOf(this.word, at);
    return this.next;
  }

  /** The last place at or before `at`, or -1. */
  last(at: number): number {
    while (this.next >= 0 && this.next <= at) {
      this.found = this.next;
      this.next = this.text.indexOf(this.word, this.next + 1);
    }
    return this.found;
  }
}

/**
 * The decompressed object streams of a PDF (PDF 1.5+ packs dictionaries in them, `/OpenAction` included).
 * Only Flate, with a cap per stream and in all, so a small file cannot make the scan inflate gigabytes. One pass
 * over the file, and the streams that do not inflate count towards the caps like the others.
 */
function objectStreams(b: Uint8Array, text: string): string[] {
  const out: string[] = [];
  let tried = 0;
  let read = 0;
  let total = 0;
  let previous = -1;
  const streams = new Finder(text, 'stream');
  const ends = new Finder(text, 'endstream');
  const objects = new Finder(text, 'obj');
  const filters = new Finder(text, FLATE);
  const kinds = /\/Type\s*\/ObjStm\b/g;
  for (const m of text.matchAll(kinds)) {
    if (tried >= MAX_OBJECT_STREAMS || total >= MAX_INFLATED_TOTAL || read > 2 * b.byteLength) break;
    const keyword = streams.first(m.index);
    if (keyword < 0) break;
    // `previous`: several names before one stream are one stream.
    if (keyword - m.index > 4096 || keyword === previous) continue;
    // The dictionary, from its `obj` to the stream, names the filter.
    const filter = filters.last(keyword - FLATE.length);
    if (filter < 0 || filter < objects.last(m.index)) continue;
    previous = keyword;
    let start = keyword + 'stream'.length;
    if (text[start] === '\r') start++;
    if (text[start] === '\n') start++;
    const end = ends.first(start);
    if (end < 0) break;
    tried++;
    read += end - start;
    const cap = Math.min(MAX_INFLATED_STREAM, MAX_INFLATED_TOTAL - total);
    try {
      const inflated = inflateSync(b.subarray(start, end), {
        maxOutputLength: cap,
        finishFlush: constants.Z_SYNC_FLUSH,
      });
      total += inflated.byteLength;
      out.push(inflated.toString('latin1'));
    } catch {
      // Not Flate after all, damaged, or over the cap: what is in it is not seen, and what it may have unfolded to
      // before it failed (a byte of Flate gives 1032 at most) is charged all the same.
      total += Math.min(cap, (end - start) * 1032);
    }
  }
  return out;
}

/** Whether a PDF names JavaScript or an automatic action, in its plain objects or its object streams. */
export function pdfHasActions(b: Uint8Array): boolean {
  const text = bytesView(b).toString('latin1');
  if (hasActionName(text)) return true;
  return objectStreams(b, text).some(hasActionName);
}

// ── OLE (Compound File Binary: .doc, .xls, .ppt, and encrypted OOXML) ───────

export const isOle = (b: Uint8Array) => startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/** The VBA project's stream name, stored UTF-16 in the directory (`_VBA_PROJECT`, `_VBA_PROJECT_CUR`). */
export const oleHasMacros = (b: Uint8Array) => contains(b, '_VBA_PROJECT', true);

/** An Office file saved with a password: an OLE container holding `EncryptedPackage`. */
export const oleIsEncryptedPackage = (b: Uint8Array) => contains(b, 'EncryptedPackage', true);

// ── Programs ────────────────────────────────────────────────────────────────

/** A Windows PE (MZ then `PE\0\0` where the DOS header points), an ELF or a Mach-O. */
export function isProgram(b: Uint8Array): boolean {
  if (startsWith(b, [0x4d, 0x5a]) && b.byteLength >= 64) {
    const pe = u32(b, 0x3c);
    if (pe + 4 <= b.byteLength && startsWith(b, [0x50, 0x45, 0, 0], pe)) return true;
    if (contains(b.subarray(0, 512), 'This program cannot be run in DOS mode')) return true;
  }
  if (startsWith(b, [0x7f, 0x45, 0x4c, 0x46])) return true;
  const machO = [
    [0xfe, 0xed, 0xfa, 0xce],
    [0xfe, 0xed, 0xfa, 0xcf],
    [0xce, 0xfa, 0xed, 0xfe],
    [0xcf, 0xfa, 0xed, 0xfe],
  ];
  return machO.some((sig) => startsWith(b, sig));
}
