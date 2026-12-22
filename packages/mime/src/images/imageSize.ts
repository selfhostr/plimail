// The pixel size of a raster image, read from its header only (nothing is decoded): PNG (IHDR), GIF
// (logical screen), JPEG (first SOF marker), WebP (VP8, VP8L, VP8X) and ICO (largest directory entry).
// Used by the sender favicons (apps/api, to refuse icons too small to look sharp) and the images of stored bodies.

export type ImageSize = { width: number; height: number };

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

function pngSize(b: Uint8Array, v: DataView): ImageSize | null {
  if (b.length < 24 || ascii(b, 12, 16) !== 'IHDR') return null;
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

function jpegSize(b: Uint8Array, v: DataView): ImageSize | null {
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1] as number;
    // Fill bytes, then markers that carry no length (TEM, RSTn).
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    const length = v.getUint16(at + 2);
    if (length < 2) return null;
    // SOF0..SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > b.length) return null;
      return { width: v.getUint16(at + 7), height: v.getUint16(at + 5) };
    }
    if (marker === 0xda || marker === 0xd9) return null;
    at += 2 + length;
  }
  return null;
}

function webpSize(b: Uint8Array, v: DataView): ImageSize | null {
  const chunk = ascii(b, 12, 16);
  if (chunk === 'VP8 ' && b.length >= 30)
    return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff };
  if (chunk === 'VP8L' && b.length >= 25) {
    const bits = v.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X' && b.length >= 30) {
    const u24 = (at: number) =>
      (b[at] as number) | ((b[at + 1] as number) << 8) | ((b[at + 2] as number) << 16);
    return { width: u24(24) + 1, height: u24(27) + 1 };
  }
  return null;
}

function icoSize(b: Uint8Array, v: DataView): ImageSize | null {
  const count = v.getUint16(4, true);
  let best: ImageSize | null = null;
  for (let i = 0; i < count && 6 + (i + 1) * 16 <= b.length; i++) {
    const at = 6 + i * 16;
    const size = { width: b[at] || 256, height: b[at + 1] || 256 };
    if (!best || size.width * size.height > best.width * best.height) best = size;
  }
  return best;
}

/** Largest side accepted: a 1 KB header may announce 60000 x 60000, a decompression bomb for clients. */
export const IMAGE_MAX_SIDE = 4096;

function sizeOf(bytes: Uint8Array, type: string): ImageSize | null {
  if (bytes.length < 10) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  switch (type) {
    case 'image/png':
      return pngSize(bytes, v);
    case 'image/gif':
      return { width: v.getUint16(6, true), height: v.getUint16(8, true) };
    case 'image/jpeg':
      return jpegSize(bytes, v);
    case 'image/webp':
      return webpSize(bytes, v);
    case 'image/x-icon':
      return icoSize(bytes, v);
    default:
      return null;
  }
}

/**
 * Width and height of an image of a sniffed `type`, or null when its header does not say, declares a zero
 * side, or a side larger than `maxSide` (every format, checked here once).
 */
export function imageSize(
  bytes: Uint8Array,
  type: string,
  maxSide: number = IMAGE_MAX_SIDE,
): ImageSize | null {
  const size = sizeOf(bytes, type);
  if (!size) return null;
  const ok = (n: number) => Number.isInteger(n) && n > 0 && n <= maxSide;
  return ok(size.width) && ok(size.height) ? size : null;
}
