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

export async function readZipEntry(bytes: Uint8Array, e: ZipEntry, maxBytes: number): Promise<Uint8Array> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (e.offset + 30 > bytes.length || u32(v, e.offset) !== 0x04034b50) throw new Error('broken zip entry');
  const start = e.offset + 30 + u16(v, e.offset + 26) + u16(v, e.offset + 28);
  const data = bytes.subarray(start, start + e.compressedSize);
  if (data.length !== e.compressedSize) throw new Error('truncated zip entry');
  if (e.method === 0) {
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
      throw new Error('zip entry too large');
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
