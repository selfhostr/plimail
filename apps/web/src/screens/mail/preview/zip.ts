// A minimal reader of ZIP files (.pptx is one), on the platform's own inflate: central directory, stored and
// deflated entries, no ZIP64, no encryption. Sizes are capped while inflating, so a zip bomb stops at the cap.

export type ZipEntry = { name: string; method: number; compressedSize: number; size: number; offset: number };

const u16 = (v: DataView, o: number) => v.getUint16(o, true);
const u32 = (v: DataView, o: number) => v.getUint32(o, true);

export function listZip(bytes: Uint8Array): ZipEntry[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (u32(v, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = u16(v, eocd + 10);
  let p = u32(v, eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new Error('zip64 is not supported');
  const names = new TextDecoder();
  const out: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || u32(v, p) !== 0x02014b50) throw new Error('broken zip directory');
    const nameLen = u16(v, p + 28);
    out.push({
      name: names.decode(bytes.subarray(p + 46, p + 46 + nameLen)),
      method: u16(v, p + 10),
      compressedSize: u32(v, p + 20),
      size: u32(v, p + 24),
      offset: u32(v, p + 42),
    });
    p += 46 + nameLen + u16(v, p + 30) + u16(v, p + 32);
  }
  return out;
}

/** An entry's bytes. Past `maxBytes` it throws or, with `truncate`, gives the first `maxBytes`. */
export async function readZipEntry(
  bytes: Uint8Array,
  e: ZipEntry,
  maxBytes: number,
  { truncate = false } = {},
): Promise<Uint8Array> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (e.offset + 30 > bytes.length || u32(v, e.offset) !== 0x04034b50) throw new Error('broken zip entry');
  const start = e.offset + 30 + u16(v, e.offset + 26) + u16(v, e.offset + 28);
  const data = bytes.subarray(start, start + e.compressedSize);
  if (data.length !== e.compressedSize) throw new Error('truncated zip entry');
  if (e.method === 0 || data.length === 0) {
    if (data.length > maxBytes && truncate) return data.subarray(0, maxBytes);
    if (data.length > maxBytes) throw new Error('zip entry too large');
    return data;
  }
  if (e.method !== 8) throw new Error(`unsupported zip method ${e.method}`);
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(data);
      c.close();
    },
  }).pipeThrough(
    new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
  );
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      if (!truncate) throw new Error('zip entry too large');
      chunks.push(value.subarray(0, value.length - (total - maxBytes)));
      total = maxBytes;
      break;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** What an Office file may unfold to, all its entries together, to be opened by a library. */
export const MAX_UNZIPPED = 40 * 1024 * 1024;

/**
 * The same files in a ZIP without compression, for the libraries that inflate whatever they are given; throws when
 * they unfold to more than `maxTotal`, whatever their headers claim. The library gets this copy and not the original:
 * two readers can see different files in one crafted ZIP, and the ones measured here must be the ones it opens.
 */
export async function unfoldZip(
  bytes: Uint8Array,
  maxTotal = MAX_UNZIPPED,
): Promise<Uint8Array<ArrayBuffer>> {
  const files: { name: Uint8Array; data: Uint8Array; offset: number }[] = [];
  const encoder = new TextEncoder();
  let left = maxTotal;
  let offset = 0;
  let directory = 0;
  for (const e of listZip(bytes)) {
    const data = await readZipEntry(bytes, e, left);
    left -= data.length;
    const name = encoder.encode(e.name);
    files.push({ name, data, offset });
    offset += 30 + name.length + data.length;
    directory += 46 + name.length;
  }
  const out = new Uint8Array(offset + directory + 22);
  const v = new DataView(out.buffer);
  /** What the local header and the directory say alike, from the version to the length of the name; no CRC. */
  const header = (at: number, name: Uint8Array, size: number) => {
    v.setUint16(at, 20, true);
    v.setUint16(at + 2, 0x0800, true); // the name is UTF-8
    v.setUint32(at + 14, size, true);
    v.setUint32(at + 18, size, true);
    v.setUint16(at + 22, name.length, true);
  };
  let p = offset;
  for (const { name, data, offset: at } of files) {
    v.setUint32(at, 0x04034b50, true);
    header(at + 4, name, data.length);
    out.set(name, at + 30);
    out.set(data, at + 30 + name.length);
    v.setUint32(p, 0x02014b50, true);
    v.setUint16(p + 4, 20, true);
    header(p + 6, name, data.length);
    v.setUint32(p + 42, at, true);
    out.set(name, p + 46);
    p += 46 + name.length;
  }
  v.setUint32(p, 0x06054b50, true);
  v.setUint16(p + 8, files.length, true);
  v.setUint16(p + 10, files.length, true);
  v.setUint32(p + 12, directory, true);
  v.setUint32(p + 16, offset, true);
  return out;
}
