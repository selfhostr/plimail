// The size a browser shows an image at when nothing on the page sets one, from its bytes alone. A page reserves the
// room of an image with it before the image is there, so a wrong one would distort the image for good: whatever a
// browser may read otherwise (a density in the metadata, an orientation in a format where browsers differ, a first
// frame larger than its GIF) is null, not a guess.
import { type ImageSize, imageSize } from './imageSize.ts';
import { sniffImageType } from './sniffImageType.ts';

type Exif = { orientation: number; pixels: ImageSize | null; dpi: { x: number; y: number } | null };

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** The fields of an EXIF block (a TIFF header and its first directories) that change the shown size. */
function readExif(tiff: Uint8Array): Exif | null {
  const v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const order = ascii(tiff, 0, 2);
  if (order !== 'II' && order !== 'MM') return null;
  const little = order === 'II';
  const out: Exif = { orientation: 1, pixels: null, dpi: null };
  let unit = 2;
  const pixels = { width: 0, height: 0 };
  const dpi = { x: 0, y: 0 };
  const directory = (at: number, nested: boolean) => {
    const count = v.getUint16(at, little);
    for (let i = 0; i < count; i++) {
      const entry = at + 2 + i * 12;
      const tag = v.getUint16(entry, little);
      const short = v.getUint16(entry + 2, little) === 3;
      const number = () => (short ? v.getUint16(entry + 8, little) : v.getUint32(entry + 8, little));
      const rational = () => {
        const where = v.getUint32(entry + 8, little);
        return v.getUint32(where, little) / v.getUint32(where + 4, little);
      };
      if (tag === 0x0112) out.orientation = number();
      else if (tag === 0x011a) dpi.x = rational();
      else if (tag === 0x011b) dpi.y = rational();
      else if (tag === 0x0128) unit = number();
      else if (tag === 0xa002) pixels.width = number();
      else if (tag === 0xa003) pixels.height = number();
      else if (tag === 0x8769 && !nested) directory(number(), true);
    }
  };
  try {
    directory(v.getUint32(4, little), false);
  } catch {
    // Cut short: what was read before counts, as browsers do.
  }
  if (pixels.width && pixels.height) out.pixels = pixels;
  if (unit === 2 && dpi.x > 0 && dpi.y > 0) out.dpi = dpi;
  return out;
}

function jpegExif(b: Uint8Array): Exif | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 2;
  while (at + 10 <= b.length && b[at] === 0xff) {
    const marker = b[at + 1] as number;
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker === 0xda || (marker >= 0xc0 && marker <= 0xc3)) return null;
    const length = v.getUint16(at + 2);
    if (marker === 0xe1 && ascii(b, at + 4, at + 10) === 'Exif\0\0')
      return readExif(b.subarray(at + 10, at + 2 + length));
    at += 2 + length;
  }
  return null;
}

/** The HTML standard's density-corrected size: the pixels the metadata announces, when the density agrees. */
function hasDensity(exif: Exif, { width, height }: ImageSize): boolean {
  if (!exif.pixels || !exif.dpi) return false;
  if (exif.pixels.width === width && exif.pixels.height === height) return false;
  return (
    Math.round((width * 72) / exif.dpi.x) === exif.pixels.width &&
    Math.round((height * 72) / exif.dpi.y) === exif.pixels.height
  );
}

/** Whether a PNG or a WebP carries EXIF, which browsers do not all apply. */
function hasExifChunk(b: Uint8Array, type: string): boolean {
  if (type === 'image/webp') return ascii(b, 12, 16) === 'VP8X' && ((b[20] as number) & 0x08) !== 0;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let at = 8; at + 12 <= b.length; at += 12 + v.getUint32(at))
    if (ascii(b, at + 4, at + 8) === 'eXIf') return true;
  return false;
}

/** Whether the first frame of a GIF goes past its screen, which browsers then enlarge. */
function gifFrameOverflows(b: Uint8Array, screen: ImageSize): boolean {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const flags = b[10] as number;
  let at = 13 + (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  while (b[at] === 0x21) {
    at += 2;
    while (b[at]) at += (b[at] as number) + 1;
    at++;
  }
  if (b[at] !== 0x2c || at + 9 > b.length) return true;
  const end = (offset: number, side: number) => v.getUint16(at + offset, true) + v.getUint16(at + side, true);
  return end(1, 5) > screen.width || end(3, 7) > screen.height;
}

/** The size of an image as shown, or null when its bytes do not settle it. */
export function shownSize(bytes: Uint8Array, maxSide: number): ImageSize | null {
  // The declared type is the sender's word (`image/jpg`, a PNG called a GIF); browsers go by the bytes.
  const type = sniffImageType(bytes);
  // An icon holds several images, and browsers do not pick the same one.
  if (!type || type === 'image/x-icon') return null;
  const size = imageSize(bytes, type, maxSide);
  if (!size) return null;
  if (type === 'image/gif') return gifFrameOverflows(bytes, size) ? null : size;
  if (type !== 'image/jpeg') return hasExifChunk(bytes, type) ? null : size;
  const exif = jpegExif(bytes);
  if (!exif) return size;
  if (hasDensity(exif, size)) return null;
  // Orientations 5 to 8 turn the image by a quarter.
  return exif.orientation >= 5 && exif.orientation <= 8 ? { width: size.height, height: size.width } : size;
}
