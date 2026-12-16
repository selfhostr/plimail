import pngjs from 'pngjs';
import { describe, expect, it } from 'vitest';
import { icoAsPng } from './faviconIco.ts';

type Entry = { side: number; bpp: number; data: Uint8Array };

function ico(entries: Entry[]): Uint8Array {
  const head = 6 + entries.length * 16;
  const total = head + entries.reduce((n, e) => n + e.data.byteLength, 0);
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint16(2, 1, true);
  v.setUint16(4, entries.length, true);
  let at = head;
  entries.forEach((e, i) => {
    const d = 6 + i * 16;
    out[d] = e.side % 256;
    out[d + 1] = e.side % 256;
    v.setUint16(d + 4, 1, true);
    v.setUint16(d + 6, e.bpp, true);
    v.setUint32(d + 8, e.data.byteLength, true);
    v.setUint32(d + 12, at, true);
    out.set(e.data, at);
    at += e.data.byteLength;
  });
  return out;
}

/** A DIB entry: 32 bpp BGRA of one color, or 8 bpp with a palette and the AND mask making column 0 clear. */
function dib(side: number, bpp: 32 | 8, bgr: [number, number, number]): Uint8Array {
  const palette = bpp === 8 ? 256 : 0;
  const xorStride = Math.floor((side * bpp + 31) / 32) * 4;
  const andStride = Math.floor((side + 31) / 32) * 4;
  const out = new Uint8Array(40 + palette * 4 + (xorStride + andStride) * side);
  const v = new DataView(out.buffer);
  v.setUint32(0, 40, true);
  v.setInt32(4, side, true);
  v.setInt32(8, side * 2, true);
  v.setUint16(12, 1, true);
  v.setUint16(14, bpp, true);
  const pixels = 40 + palette * 4;
  if (bpp === 8) {
    out.set(bgr, 40 + 7 * 4);
    for (let y = 0; y < side; y++) out.fill(7, pixels + y * xorStride, pixels + y * xorStride + side);
    const mask = pixels + xorStride * side;
    for (let y = 0; y < side; y++) out[mask + y * andStride] = 0x80;
  } else {
    for (let p = 0; p < side * side; p++) out.set([...bgr, 255], pixels + p * 4);
  }
  return out;
}

const read = (b: Uint8Array) => pngjs.PNG.sync.read(Buffer.from(b));

describe('icoAsPng', () => {
  it('redraws the largest DIB entry as a PNG, whatever the order of the entries', () => {
    const file = ico([
      { side: 16, bpp: 32, data: dib(16, 32, [255, 0, 0]) },
      { side: 48, bpp: 32, data: dib(48, 32, [0, 0, 255]) },
      { side: 32, bpp: 32, data: dib(32, 32, [0, 255, 0]) },
    ]);
    const png = read(icoAsPng(file, 100 * 1024) as Uint8Array);
    expect([png.width, png.height]).toEqual([48, 48]);
    expect([...png.data.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
  });

  it('reads a paletted entry and its AND mask as transparency', () => {
    const png = read(
      icoAsPng(ico([{ side: 16, bpp: 8, data: dib(16, 8, [10, 20, 30]) }]), 1e6) as Uint8Array,
    );
    expect([png.width, png.height]).toEqual([16, 16]);
    expect([...png.data.subarray(0, 4)]).toEqual([30, 20, 10, 0]);
    expect([...png.data.subarray(4, 8)]).toEqual([30, 20, 10, 255]);
  });

  it('keeps an embedded PNG entry as it is', () => {
    const inner = new pngjs.PNG({ width: 64, height: 64 });
    const bytes = new Uint8Array(pngjs.PNG.sync.write(inner));
    const file = ico([
      { side: 16, bpp: 32, data: dib(16, 32, [1, 2, 3]) },
      { side: 64, bpp: 32, data: bytes },
    ]);
    expect(icoAsPng(file, 1e6)).toEqual(bytes);
  });

  it('falls back to a smaller entry past the size cap, and gives up on what it cannot read', () => {
    // 256 px of noise: its PNG is far past 4 KiB.
    const big = dib(256, 32, [4, 5, 6]);
    let seed = 1;
    for (let i = 40; i < big.length; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      big[i] = seed >>> 24;
    }
    const file = ico([
      { side: 16, bpp: 32, data: dib(16, 32, [1, 2, 3]) },
      { side: 0, bpp: 32, data: big },
    ]);
    expect(read(icoAsPng(file, 1e6) as Uint8Array).width).toBe(256);
    expect(read(icoAsPng(file, 4 * 1024) as Uint8Array).width).toBe(16);
    expect(icoAsPng(new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0]), 1e6)).toBeNull();
    expect(icoAsPng(new Uint8Array([1, 2, 3]), 1e6)).toBeNull();
  });
});
