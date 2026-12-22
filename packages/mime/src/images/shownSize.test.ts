// The sizes themselves are checked against browsers by apps/api/test/inlineImageLayout.e2e.ts.
import { describe, expect, it } from 'vitest';
import { shownSize } from './shownSize.ts';

const MAX = 65_535;
const text = (s: string) => Buffer.from(s, 'latin1');
const u16 = (n: number) => [n >> 8, n & 255];

type Entry = [tag: number, type: 3 | 4 | 5, value: number];
/** A TIFF block: a directory, and one it points to (EXIF) when `nested` is given. */
function tiff(entries: Entry[], nested?: Entry[], little = false): Buffer {
  const b = Buffer.alloc(600);
  const w16 = (v: number, at: number) => (little ? b.writeUInt16LE(v, at) : b.writeUInt16BE(v, at));
  const w32 = (v: number, at: number) => (little ? b.writeUInt32LE(v, at) : b.writeUInt32BE(v, at));
  b.write(little ? 'II' : 'MM', 0);
  w16(42, 2);
  w32(8, 4);
  let free = 400;
  const directory = (list: Entry[], at: number) => {
    w16(list.length, at);
    list.forEach(([tag, type, value], i) => {
      const e = at + 2 + i * 12;
      w16(tag, e);
      w16(type, e + 2);
      w32(1, e + 4);
      if (type === 3) w16(value, e + 8);
      else if (type === 4) w32(value, e + 8);
      else {
        w32(free, e + 8);
        w32(value, free);
        w32(1, free + 4);
        free += 8;
      }
    });
  };
  directory(nested ? [...entries, [0x8769, 4, 200]] : entries, 8);
  if (nested) directory(nested, 200);
  return b;
}
const segment = (marker: number, body: Buffer) =>
  Buffer.concat([Buffer.from([0xff, marker, ...u16(body.length + 2)]), body]);
const jpeg = (width: number, height: number, ...before: Buffer[]) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, text('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')),
    ...before,
    segment(0xc0, Buffer.from([8, ...u16(height), ...u16(width), 1, 1, 0x11, 0])),
    Buffer.alloc(20),
  ]);
const exif = (block: Buffer) => segment(0xe1, Buffer.concat([text('Exif\0\0'), block]));

const chunk = (type: string, body: Buffer) => {
  const b = Buffer.alloc(12 + body.length);
  b.writeUInt32BE(body.length, 0);
  b.write(type, 4, 'latin1');
  body.copy(b, 8);
  return b;
};
const png = (width: number, height: number, ...more: Buffer[]) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  return Buffer.concat([
    text('\x89PNG\r\n\x1a\n'),
    chunk('IHDR', ihdr),
    ...more,
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

const le = (n: number) => [n & 255, n >> 8];
const gif = (screen: [number, number], frame: [number, number], { palette = false, at = [0, 0] } = {}) =>
  Buffer.from([
    ...text('GIF89a'),
    ...le(screen[0]),
    ...le(screen[1]),
    palette ? 0x81 : 0,
    0,
    0,
    ...(palette ? Array(12).fill(0x2c) : []),
    // A comment and a graphic control extension before the frame.
    0x21,
    0xfe,
    3,
    0x2c,
    0x2c,
    0x2c,
    0,
    0x21,
    0xf9,
    4,
    0,
    0,
    0,
    0,
    0,
    0x2c,
    ...le(at[0] as number),
    ...le(at[1] as number),
    ...le(frame[0]),
    ...le(frame[1]),
    0,
  ]);
const webp = (flags: number) =>
  Buffer.from([...text('RIFF\0\0\0\0WEBPVP8X'), 10, 0, 0, 0, flags, 0, 0, 0, 127, 0, 0, 63, 0, 0]);

describe('shownSize', () => {
  it('is the size of the header, by the bytes', () => {
    expect(shownSize(png(70, 65), MAX)).toEqual({ width: 70, height: 65 });
    expect(shownSize(jpeg(300, 200), MAX)).toEqual({ width: 300, height: 200 });
    expect(shownSize(webp(0), MAX)).toEqual({ width: 128, height: 64 });
    expect(shownSize(png(70, 65), 69)).toBeNull();
    expect(shownSize(png(0, 65), MAX)).toBeNull();
  });

  it('is unknown for what is no image, or an icon of several', () => {
    expect(shownSize(text(`<svg width="10" height="10">${' '.repeat(50)}</svg>`), MAX)).toBeNull();
    expect(shownSize(Buffer.from([0, 0, 1, 0, 1, 0, 16, 16, ...Array(30).fill(0)]), MAX)).toBeNull();
  });

  it('turns a JPEG its EXIF turns by a quarter', () => {
    for (const little of [false, true])
      for (const o of [1, 2, 3, 4, 5, 6, 7, 8, 9])
        expect(
          shownSize(jpeg(300, 200, exif(tiff([[0x0112, 3, o]], undefined, little))), MAX),
          `${o}`,
        ).toEqual(o >= 5 && o <= 8 ? { width: 200, height: 300 } : { width: 300, height: 200 });
  });

  it('is unknown when the density of a JPEG changes it, and only then', () => {
    const dense = (dpi: number, w: number, h: number) =>
      shownSize(
        jpeg(
          300,
          200,
          exif(
            tiff(
              [
                [0x011a, 5, dpi],
                [0x011b, 5, dpi],
                [0x0128, 3, 2],
              ],
              [
                [0xa002, 4, w],
                [0xa003, 4, h],
              ],
            ),
          ),
        ),
        MAX,
      );
    expect(dense(144, 150, 100)).toBeNull();
    // An editor that shrank the photo and left the old numbers: browsers ignore them.
    expect(dense(144, 4000, 3000)).toEqual({ width: 300, height: 200 });
    expect(dense(72, 300, 200)).toEqual({ width: 300, height: 200 });
  });

  it('survives an EXIF block that lies', () => {
    const cut = tiff([[0x0112, 3, 6]]).subarray(0, 16);
    expect(shownSize(jpeg(300, 200, exif(cut)), MAX)).toEqual({ width: 300, height: 200 });
    const loop = tiff([[0x8769, 4, 8]]);
    expect(shownSize(jpeg(300, 200, exif(loop)), MAX)).toEqual({ width: 300, height: 200 });
  });

  it('is unknown for a PNG or a WebP with EXIF, which browsers do not all apply', () => {
    expect(shownSize(png(70, 65, chunk('eXIf', tiff([[0x0112, 3, 6]]))), MAX)).toBeNull();
    expect(shownSize(png(70, 65, chunk('tEXt', text('eXIf'))), MAX)).toEqual({ width: 70, height: 65 });
    expect(shownSize(webp(0x08), MAX)).toBeNull();
  });

  it('is unknown for a GIF whose first frame goes past its screen', () => {
    expect(shownSize(gif([50, 40], [50, 40]), MAX)).toEqual({ width: 50, height: 40 });
    expect(shownSize(gif([50, 40], [50, 40], { palette: true }), MAX)).toEqual({ width: 50, height: 40 });
    expect(shownSize(gif([50, 40], [60, 40]), MAX)).toBeNull();
    expect(shownSize(gif([50, 40], [50, 40], { at: [0, 1] }), MAX)).toBeNull();
    expect(shownSize(gif([50, 40], [50, 40]).subarray(0, 20), MAX)).toBeNull();
  });
});
