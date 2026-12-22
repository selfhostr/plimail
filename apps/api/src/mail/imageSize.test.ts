import { extractInlineImages, imageSize, saveInlineImages } from '@plimail/mime';
import pngjs from 'pngjs';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';

describe('imageSize', () => {
  it('reads PNG, GIF, JPEG, WebP and ICO headers', () => {
    const png = new Uint8Array(pngjs.PNG.sync.write(new pngjs.PNG({ width: 70, height: 65 })));
    expect(imageSize(png, 'image/png')).toEqual({ width: 70, height: 65 });
    const gif = new Uint8Array([...new TextEncoder().encode('GIF89a'), 96, 0, 80, 0, 0, 0, 0]);
    expect(imageSize(gif, 'image/gif')).toEqual({ width: 96, height: 80 });
    // SOI, an APP0 segment of 4 bytes, then SOF0: precision, height 120, width 100.
    const jpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 120, 0, 100, 1,
    ]);
    expect(imageSize(jpeg, 'image/jpeg')).toEqual({ width: 100, height: 120 });
    const riff = (chunk: string, tail: number[]) =>
      new Uint8Array([...new TextEncoder().encode(`RIFF\0\0\0\0WEBP${chunk}`), ...tail]);
    const vp8x = riff('VP8X', [0, 0, 0, 0, 0, 0, 0, 0, 127, 0, 0, 63, 0, 0]);
    expect(imageSize(vp8x, 'image/webp')).toEqual({ width: 128, height: 64 });
    const vp8 = riff('VP8 ', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 72, 0, 72, 0]);
    expect(imageSize(vp8, 'image/webp')).toEqual({ width: 72, height: 72 });
    const bits = 199 | (99 << 14);
    const vp8l = riff('VP8L', [
      0,
      0,
      0,
      0,
      0x2f,
      bits & 255,
      (bits >> 8) & 255,
      (bits >> 16) & 255,
      bits >>> 24,
    ]);
    expect(imageSize(vp8l, 'image/webp')).toEqual({ width: 200, height: 100 });
    const ico = new Uint8Array(6 + 32);
    ico.set([0, 0, 1, 0, 2, 0, 16, 16]);
    ico[22] = 0; // 0 means 256
    ico[23] = 0;
    expect(imageSize(ico, 'image/x-icon')).toEqual({ width: 256, height: 256 });
  });

  it('refuses a side over 4096 px or of zero, in every format', () => {
    const pngHeader = (w: number, h: number) => {
      const b = new Uint8Array(33);
      b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
      new DataView(b.buffer).setUint32(16, w);
      new DataView(b.buffer).setUint32(20, h);
      return b;
    };
    expect(imageSize(pngHeader(4096, 4096), 'image/png')).toEqual({ width: 4096, height: 4096 });
    expect(imageSize(pngHeader(60000, 60000), 'image/png')).toBeNull();
    expect(imageSize(pngHeader(64, 4097), 'image/png')).toBeNull();
    expect(imageSize(pngHeader(0, 64), 'image/png')).toBeNull();
    const gif = new Uint8Array([...new TextEncoder().encode('GIF89a'), 0x60, 0xea, 64, 0, 0, 0, 0]);
    expect(imageSize(gif, 'image/gif')).toBeNull();
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0x13, 0x88, 0, 100, 1]);
    expect(imageSize(jpeg, 'image/jpeg')).toBeNull();
    const vp8x = new Uint8Array([
      ...new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8X'),
      ...[0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 63, 0, 0],
    ]);
    expect(imageSize(vp8x, 'image/webp')).toBeNull();
  });

  it('answers null for a header that does not say', () => {
    expect(
      imageSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), 'image/png'),
    ).toBeNull();
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 4, 0, 0, 0, 0, 0]), 'image/jpeg')).toBeNull();
    expect(imageSize(new Uint8Array(20), 'image/bmp')).toBeNull();
  });
});

describe('the images of stored bodies', () => {
  let t: TestDb;
  afterEach(() => t.close());

  it('keeps the size an image shows at, beyond the limit of the icons too', async () => {
    t = await createTestDb();
    const gif = Buffer.concat([
      Buffer.from('GIF89a'),
      Buffer.from([0x2c, 0x01, 0x40, 0x1f, 0, 0, 0]),
      // The first frame, as large as the screen.
      Buffer.from([0x2c, 0, 0, 0, 0, 0x2c, 0x01, 0x40, 0x1f, 0]),
      Buffer.alloc(3000),
    ]);
    const uri = (b: Buffer, type: string) => `<img src="data:${type};base64,${b.toString('base64')}">`;
    const { images } = extractInlineImages(uri(gif, 'image/gif') + uri(Buffer.alloc(3000, 1), 'image/png'));
    await saveInlineImages(t.db, images);
    await saveInlineImages(t.db, images);
    const { rows } = await t.pool.query('SELECT type, width, height FROM mail_inline_images ORDER BY type');
    expect(rows).toEqual([
      { type: 'image/gif', width: 300, height: 8000 },
      { type: 'image/png', width: null, height: null },
    ]);
  });
});
