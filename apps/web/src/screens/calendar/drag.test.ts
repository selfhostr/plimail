import { describe, expect, it } from 'vitest';
import { columnAt, moveSpan, resizeSpan, slotFromGesture, snap } from './drag.ts';

describe('snapping', () => {
  it('goes to the nearest quarter of an hour', () => {
    expect(snap(7)).toBe(0);
    expect(snap(8)).toBe(15);
    expect(snap(547)).toBe(540);
  });
});

describe('a gesture on an empty grid', () => {
  it('makes an hour from the half hour a click is in', () => {
    expect(slotFromGesture(545, 545, false)).toEqual({ start: 540, end: 600 });
    expect(slotFromGesture(560, 560, false)).toEqual({ start: 570, end: 630 });
  });

  it('keeps a click near midnight inside the day', () => {
    expect(slotFromGesture(1430, 1430, false)).toEqual({ start: 1380, end: 1440 });
  });

  it('makes the dragged span, up or down, at least a quarter of an hour', () => {
    expect(slotFromGesture(540, 660, true)).toEqual({ start: 540, end: 660 });
    expect(slotFromGesture(660, 540, true)).toEqual({ start: 540, end: 660 });
    expect(slotFromGesture(540, 545, true)).toEqual({ start: 540, end: 555 });
  });
});

describe('moving and resizing', () => {
  it('moves a block keeping its length, within the day', () => {
    expect(moveSpan({ start: 540, end: 600 }, 62)).toEqual({ start: 600, end: 660 });
    expect(moveSpan({ start: 540, end: 600 }, -900)).toEqual({ start: 0, end: 60 });
    expect(moveSpan({ start: 1300, end: 1360 }, 500)).toEqual({ start: 1380, end: 1440 });
  });

  it('resizes the bottom edge, never under a quarter of an hour', () => {
    expect(resizeSpan({ start: 540, end: 600 }, 30)).toEqual({ start: 540, end: 630 });
    expect(resizeSpan({ start: 540, end: 600 }, -200)).toEqual({ start: 540, end: 555 });
    expect(resizeSpan({ start: 540, end: 600 }, 2000)).toEqual({ start: 540, end: 1440 });
  });
});

describe('columnAt', () => {
  const cols = [
    { left: 0, right: 100 },
    { left: 100, right: 200 },
    { left: 200, right: 264 },
  ];
  it('finds the column under a point, clamping outside the grid', () => {
    expect(columnAt(cols, 50)).toBe(0);
    expect(columnAt(cols, 100)).toBe(1);
    expect(columnAt(cols, 263)).toBe(2);
    expect(columnAt(cols, -20)).toBe(0);
    expect(columnAt(cols, 900)).toBe(2);
    expect(columnAt([], 5)).toBe(-1);
  });
});
