// The best image of a favicon.ico, as a PNG: the iPhone app decodes an ICO by its first entry only (often
// 16 px), and big multi-size files go past the served size cap. An entry is either a PNG (kept as is) or a
// Windows DIB (BITMAPINFOHEADER, then the XOR pixels bottom-up, then the 1-bit AND mask), redrawn here with
// pngjs. Anything this does not read is left to the caller, which serves the ICO unchanged.

import pngjs from 'pngjs';

const MAX_SIDE = 256;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

type IcoEntry = { width: number; height: number; bpp: number; offset: number; size: number };

function entriesOf(b: Uint8Array): IcoEntry[] {
  if (b.length < 6) return [];
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint16(0, true) !== 0 || v.getUint16(2, true) !== 1) return [];
  const count = v.getUint16(4, true);
  const out: IcoEntry[] = [];
  for (let i = 0; i < count && 6 + (i + 1) * 16 <= b.length; i++) {
    const at = 6 + i * 16;
    const offset = v.getUint32(at + 12, true);
    const size = v.getUint32(at + 8, true);
    if (size === 0 || offset + size > b.length) continue;
    out.push({
      width: b[at] || 256,
      height: b[at + 1] || 256,
      bpp: v.getUint16(at + 6, true),
      offset,
      size,
    });
  }
  return out;
}

const isPng = (b: Uint8Array) => b.length > 8 && PNG_SIGNATURE.every((x, i) => b[i] === x);

/** A DIB entry as RGBA, or null when its header is not one this reads. */
function decodeDib(b: Uint8Array): { width: number; height: number; rgba: Buffer } | null {
  if (b.length < 40) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const headerSize = v.getUint32(0, true);
  const width = v.getInt32(4, true);
  const doubled = v.getInt32(8, true);
  const bpp = v.getUint16(14, true);
  const compression = v.getUint32(16, true);
  const used = v.getUint32(32, true);
  const height = Math.abs(doubled) / 2;
  if (headerSize < 40 || headerSize > b.length || width <= 0 || width > MAX_SIDE) return null;
  if (!Number.isInteger(height) || height <= 0 || height > MAX_SIDE) return null;
  if (![1, 4, 8, 24, 32].includes(bpp)) return null;
  // BI_RGB, or BI_BITFIELDS with the usual BGRA masks at 32 bits.
  if (!(compression === 0 || (compression === 3 && bpp === 32))) return null;
  const paletteSize = bpp <= 8 ? used || 1 << bpp : 0;
  if (paletteSize > 1 << bpp) return null;
  const pixelsAt = headerSize + paletteSize * 4;
  const xorStride = Math.floor((width * bpp + 31) / 32) * 4;
  const andStride = Math.floor((width + 31) / 32) * 4;
  const andAt = pixelsAt + xorStride * height;
  const hasMask = andAt + andStride * height <= b.length;
  if (andAt > b.length) return null;
  const topDown = doubled < 0;
  const rgba = Buffer.alloc(width * height * 4);
  let alphaSeen = false;
  for (let y = 0; y < height; y++) {
    const row = topDown ? y : height - 1 - y;
    const src = pixelsAt + row * xorStride;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      let blue: number;
      let green: number;
      let red: number;
      let alpha = 255;
      if (bpp === 32 || bpp === 24) {
        const p = src + x * (bpp / 8);
        blue = b[p] as number;
        green = b[p + 1] as number;
        red = b[p + 2] as number;
        if (bpp === 32) {
          alpha = b[p + 3] as number;
          if (alpha) alphaSeen = true;
        }
      } else {
        const bit = x * bpp;
        const byte = b[src + (bit >> 3)] as number;
        const index = (byte >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1);
        if (index >= paletteSize) return null;
        const p = headerSize + index * 4;
        blue = b[p] as number;
        green = b[p + 1] as number;
        red = b[p + 2] as number;
      }
      rgba[o] = red;
      rgba[o + 1] = green;
      rgba[o + 2] = blue;
      rgba[o + 3] = alpha;
    }
  }
  // Below 32 bits, and at 32 bits with an alpha channel left all zero, transparency is the AND mask.
  if (hasMask && (bpp < 32 || !alphaSeen)) {
    for (let y = 0; y < height; y++) {
      const row = topDown ? y : height - 1 - y;
      const src = andAt + row * andStride;
      for (let x = 0; x < width; x++) {
        const masked = ((b[src + (x >> 3)] as number) >> (7 - (x & 7))) & 1;
        rgba[(y * width + x) * 4 + 3] = masked ? 0 : 255;
      }
    }
  }
  return { width, height, rgba };
}

/**
 * The best entry of an ICO (largest, then deepest color) that fits in `maxBytes`, as a PNG; null when no
 * entry is one this reads.
 */
export function icoAsPng(bytes: Uint8Array, maxBytes: number): Uint8Array | null {
  const entries = entriesOf(bytes).sort((a, b) => b.width * b.height - a.width * a.height || b.bpp - a.bpp);
  for (const e of entries) {
    const data = bytes.subarray(e.offset, e.offset + e.size);
    if (isPng(data)) {
      if (data.byteLength <= maxBytes) return data.slice();
      continue;
    }
    const dib = decodeDib(data);
    if (!dib) continue;
    const png = new pngjs.PNG({ width: dib.width, height: dib.height });
    dib.rgba.copy(png.data);
    const out = pngjs.PNG.sync.write(png);
    if (out.byteLength <= maxBytes) return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }
  return null;
}
