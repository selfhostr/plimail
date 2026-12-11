import { beforeEach, describe, expect, it } from 'vitest';
import { clampSize, foldToFit, MAX_SIZE, MIN_SIZE, resizeRect, storedSize, storeSize } from './windowSize.ts';

const view = { width: 1440, height: 900 };
const start = { left: 800, top: 200, width: 600, height: 700 };

beforeEach(() => localStorage.clear());

describe('clampSize', () => {
  it('keeps a size between the bounds', () => {
    expect(clampSize({ width: 100, height: 100 })).toEqual(MIN_SIZE);
    expect(clampSize({ width: 9000, height: 9000 })).toEqual(MAX_SIZE);
    expect(clampSize({ width: 700.4, height: 500 })).toEqual({ width: 700, height: 500 });
  });

  it('and within the viewport when one is given', () => {
    expect(clampSize({ width: 1300, height: 1000 }, { width: 1000, height: 600 })).toEqual({
      width: 968,
      height: 584,
    });
  });
});

describe('resizeRect', () => {
  it('grows from the left and the top, the opposite sides staying put', () => {
    expect(resizeRect(start, 'nw', -100, -50, view)).toEqual({
      left: 700,
      top: 150,
      width: 700,
      height: 750,
    });
  });

  it('grows from the right and the bottom, stopping at the viewport', () => {
    expect(resizeRect(start, 'se', 500, 500, view)).toEqual({ left: 800, top: 200, width: 640, height: 700 });
  });

  it('moves one side only for an edge', () => {
    expect(resizeRect(start, 'e', -50, 999, view)).toEqual({ ...start, width: 550 });
    expect(resizeRect(start, 'n', 999, 40, view)).toEqual({ ...start, top: 240, height: 660 });
  });

  it('never goes below the smallest size', () => {
    const r = resizeRect(start, 'nw', 1000, 1000, view);
    expect(r).toEqual({ left: 980, top: 540, width: MIN_SIZE.width, height: MIN_SIZE.height });
  });
});

describe('the size kept', () => {
  it('is none at first, then the last one stored, within bounds', () => {
    expect(storedSize()).toBeNull();
    storeSize({ width: 800, height: 640 });
    expect(storedSize()).toEqual({ width: 800, height: 640 });
    localStorage.setItem('plimail.compose.size', JSON.stringify({ width: 50, height: 99999 }));
    expect(storedSize()).toEqual({ width: MIN_SIZE.width, height: MAX_SIZE.height });
  });

  it('ignores what does not read', () => {
    localStorage.setItem('plimail.compose.size', '{nope');
    expect(storedSize()).toBeNull();
    localStorage.setItem('plimail.compose.size', JSON.stringify({ width: 'wide' }));
    expect(storedSize()).toBeNull();
  });
});

describe('foldToFit', () => {
  const win = (key: number, front: number, minimized = false) => ({ key, front, minimized, width: 620 });

  it('folds nothing while the windows fit side by side', () => {
    expect(foldToFit([win(1, 1), win(2, 2)], 1392, 8)).toEqual([]);
  });

  it('folds the window brought forward longest ago first, until the row fits', () => {
    // 3 × 620 + 2 × 8 = 1876 > 1392; with the oldest a bar: 160 + 1240 + 16 = 1416, still too wide.
    expect(foldToFit([win(1, 1), win(2, 3), win(3, 2)], 1392, 8)).toEqual([1, 3]);
    expect(foldToFit([win(1, 1), win(2, 3), win(3, 2)], 1500, 8)).toEqual([1]);
  });

  it('counts a folded window as its narrowest bar', () => {
    expect(foldToFit([win(1, 1, true), win(2, 2), win(3, 3)], 160 + 1240 + 16, 8)).toEqual([]);
  });

  it('keeps the window in front open, even alone in too small a room', () => {
    expect(foldToFit([win(1, 1), win(2, 2)], 500, 8)).toEqual([1]);
    expect(foldToFit([win(1, 1)], 300, 8)).toEqual([]);
  });

  it('does nothing when the room is unknown', () => {
    expect(foldToFit([win(1, 1), win(2, 2)], Number.NaN, 8)).toEqual([]);
  });
});
