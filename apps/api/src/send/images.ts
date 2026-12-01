// Signature images (specs/api/mail-send.md, mailSend.uploadSignatureImage): the type is read from
// the bytes, the size from the image header, and the metadata blocks a recipient should never get
// (EXIF with its GPS position, text chunks) are cut out. No pixel is decoded: there is no image
// library in this backend, so images are neither scaled nor rotated (see the PR's open points).

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_STORED_BYTES = 1024 * 1024;

export type ImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export function sniffImage(b: Uint8Array): ImageType | null {
  const s = (i: number, text: string) =>
    Buffer.from(b.subarray(i, i + text.length)).toString('latin1') === text;
  if (b.length > 24 && b[0] === 0x89 && s(1, 'PNG\r\n\x1a\n')) return 'image/png';
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 10 && (s(0, 'GIF87a') || s(0, 'GIF89a'))) return 'image/gif';
  if (b.length > 30 && s(0, 'RIFF') && s(8, 'WEBP')) return 'image/webp';
  return null;
}

/** Width and height from the image header, or null when it cannot be read. */
export function imageSize(b: Buffer, type: ImageType): { width: number; height: number } | null {
  try {
    if (type === 'image/png') return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (type === 'image/gif') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    if (type === 'image/webp') {
      const kind = b.toString('latin1', 12, 16);
      if (kind === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
      if (kind === 'VP8L') {
        const bits = b.readUInt32LE(21);
        return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
      }
      if (kind === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
      return null;
    }
    // JPEG: the first start-of-frame marker.
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1] as number;
      const len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
    return null;
  } catch {
    return null;
  }
}

/** JPEG without APP1 to APP15 (EXIF, XMP, ...) and comments; PNG without text and EXIF chunks. */
export function stripMetadata(b: Buffer, type: ImageType): Buffer {
  if (type === 'image/jpeg') {
    const out: Buffer[] = [b.subarray(0, 2)];
    let i = 2;
    while (i + 4 <= b.length && b[i] === 0xff) {
      const marker = b[i + 1] as number;
      if (marker === 0xda) break; // start of scan: the rest is image data
      const len = b.readUInt16BE(i + 2);
      const drop = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
      if (!drop) out.push(b.subarray(i, i + 2 + len));
      i += 2 + len;
    }
    out.push(b.subarray(i));
    return Buffer.concat(out);
  }
  if (type === 'image/png') {
    const out: Buffer[] = [b.subarray(0, 8)];
    let i = 8;
    while (i + 12 <= b.length) {
      const len = b.readUInt32BE(i);
      const kind = b.toString('latin1', i + 4, i + 8);
      if (!['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME'].includes(kind)) out.push(b.subarray(i, i + 12 + len));
      i += 12 + len;
    }
    return Buffer.concat(out);
  }
  return b;
}
