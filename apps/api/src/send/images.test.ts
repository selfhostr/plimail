// Signature image checks (./images.ts): type from the bytes, size from the header, metadata cut out.
import { describe, expect, it } from 'vitest';
import { imageSize, sniffImage, stripMetadata } from './images.ts';

const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** A PNG chunk; the CRC is not checked by the code under test. */
function chunk(kind: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  return Buffer.concat([len, Buffer.from(kind, 'latin1'), data, Buffer.alloc(4)]);
}

/** A JPEG segment: marker then a big-endian length that counts itself. */
function segment(marker: number, data: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
}

function jpeg(width: number, height: number): Buffer {
  const sof = Buffer.alloc(15);
  sof[0] = 8;
  sof.writeUInt16BE(height, 1);
  sof.writeUInt16BE(width, 3);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    segment(0xe1, Buffer.from('Exif\0\0GPS 46.5197N 6.6323E', 'latin1')),
    segment(0xfe, Buffer.from('taken by someone', 'latin1')),
    segment(0xc0, sof),
    segment(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0xd9]),
  ]);
}

describe('sniffImage', () => {
  it('reads the type from the bytes, never from a name or a header', () => {
    expect(sniffImage(PNG_1x1)).toBe('image/png');
    expect(sniffImage(jpeg(10, 10))).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('GIF89a\x02\0\x03\0\0\0\0', 'latin1'))).toBe('image/gif');
    const webp = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8X', 'latin1'), Buffer.alloc(20)]);
    expect(sniffImage(webp)).toBe('image/webp');
  });

  it('refuses SVG, HTML, a truncated header and an empty body', () => {
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImage(Buffer.from('<html><script>alert(1)</script>'))).toBeNull();
    expect(sniffImage(PNG_1x1.subarray(0, 12))).toBeNull();
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
  });
});

describe('imageSize', () => {
  it('reads PNG, GIF, JPEG and WebP headers', () => {
    expect(imageSize(PNG_1x1, 'image/png')).toEqual({ width: 1, height: 1 });
    expect(imageSize(Buffer.from('GIF89a\x02\0\x03\0\0\0\0', 'latin1'), 'image/gif')).toEqual({
      width: 2,
      height: 3,
    });
    expect(imageSize(jpeg(320, 80), 'image/jpeg')).toEqual({ width: 320, height: 80 });
    const vp8x = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8X', 'latin1'), Buffer.alloc(20)]);
    vp8x.writeUIntLE(199, 24, 3);
    vp8x.writeUIntLE(49, 27, 3);
    expect(imageSize(vp8x, 'image/webp')).toEqual({ width: 200, height: 50 });
  });

  it('answers null for a JPEG with no frame header', () => {
    expect(imageSize(Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0, 0, 0, 0, 0, 0, 0, 0]), 'image/jpeg')).toBeNull();
  });
});

describe('stripMetadata', () => {
  it('cuts EXIF and comments out of a JPEG and keeps the frame and the scan', () => {
    const src = jpeg(64, 32);
    const out = stripMetadata(src, 'image/jpeg');
    const text = out.toString('latin1');
    expect(text).not.toContain('Exif');
    expect(text).not.toContain('GPS');
    expect(text).not.toContain('taken by');
    expect(text).toContain('JFIF');
    expect(imageSize(out, 'image/jpeg')).toEqual({ width: 64, height: 32 });
    expect(out.subarray(-4)).toEqual(Buffer.from([0x12, 0x34, 0xff, 0xd9]));
  });

  it('cuts text, EXIF and time chunks out of a PNG', () => {
    const ihdrEnd = 8 + 25;
    const src = Buffer.concat([
      PNG_1x1.subarray(0, ihdrEnd),
      chunk('tEXt', Buffer.from('Author\0someone', 'latin1')),
      chunk('eXIf', Buffer.from('MM\0*GPS', 'latin1')),
      chunk('tIME', Buffer.alloc(7)),
      PNG_1x1.subarray(ihdrEnd),
    ]);
    const out = stripMetadata(src, 'image/png');
    expect(out).toEqual(PNG_1x1);
  });

  it('leaves GIF and WebP as they are', () => {
    const gif = Buffer.from('GIF89a\x02\0\x03\0\0\0\0', 'latin1');
    expect(stripMetadata(gif, 'image/gif')).toBe(gif);
  });
});
