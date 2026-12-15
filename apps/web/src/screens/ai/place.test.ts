import { describe, expect, it } from 'vitest';
import { dockBox, sameBox } from './place.ts';

const rect = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

describe('dockBox', () => {
  it('docks against the right edge of the window when there is room', () => {
    const b = dockBox(rect(100, 80, 600, 700), 1440, 900);
    expect(b).toMatchObject({ side: 'right', left: 700, top: 80, width: 360, height: 700, hidden: false });
  });
  it('goes on the left of a window at the right of the page', () => {
    const b = dockBox(rect(800, 100, 560, 700), 1440, 900);
    expect(b).toMatchObject({ side: 'left', left: 440, width: 360 });
    expect(b.left + b.width).toBe(800);
  });
  it('overlaps the right side of the window when neither side has room', () => {
    const b = dockBox(rect(200, 100, 700, 600), 1000, 900);
    expect(b).toMatchObject({ side: 'over', left: 540, width: 360, top: 152, height: 548 });
    expect(b.left + b.width).toBe(900);
  });
  it('never wider than a narrow window', () => {
    const b = dockBox(rect(10, 0, 300, 600), 320, 700);
    expect(b).toMatchObject({ side: 'over', left: 10, width: 300, top: 52 });
  });
  it('stays in the viewport vertically and hides while the window is a bar', () => {
    expect(dockBox(rect(0, 500, 400, 600), 1440, 900)).toMatchObject({ top: 500, height: 400 });
    expect(dockBox(rect(0, 856, 300, 44), 1440, 900).hidden).toBe(true);
  });
});

describe('sameBox', () => {
  it('ignores sub-pixel noise', () => {
    const a = dockBox(rect(100, 80, 600, 700), 1440, 900);
    expect(sameBox(a, { ...a, left: a.left + 0.2 })).toBe(true);
    expect(sameBox(a, { ...a, left: a.left + 2 })).toBe(false);
    expect(sameBox(a, null)).toBe(false);
    expect(sameBox(null, null)).toBe(true);
  });
});
