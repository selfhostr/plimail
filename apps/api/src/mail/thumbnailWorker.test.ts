import { describe, expect, it } from 'vitest';
import { centreSquare } from './thumbnailWorker.ts';

describe('centreSquare', () => {
  const image = (w: number, h: number) => {
    const data = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) data[i * 4] = i;
    return { width: w, height: h, data };
  };

  it('keeps the middle columns of a wide image and the middle rows of a tall one', () => {
    const wide = centreSquare(image(4, 2));
    expect([wide.width, wide.height]).toEqual([2, 2]);
    expect([wide.data[0], wide.data[4], wide.data[8], wide.data[12]]).toEqual([1, 2, 5, 6]);
    const tall = centreSquare(image(2, 4));
    expect([tall.width, tall.height]).toEqual([2, 2]);
    expect([tall.data[0], tall.data[4], tall.data[8], tall.data[12]]).toEqual([2, 3, 4, 5]);
  });

  it('returns a square image as it is', () => {
    const square = image(3, 3);
    expect(centreSquare(square)).toBe(square);
  });
});
