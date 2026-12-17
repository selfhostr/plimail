import { describe, expect, it } from 'vitest';
import { cropRect, photoProblem } from './photo.ts';

describe('cropRect', () => {
  it('cuts the largest square from the middle of a landscape picture', () => {
    expect(cropRect(1200, 800, 1)).toEqual({ sx: 200, sy: 0, side: 800 });
  });

  it('cuts it from the middle of a portrait one, and a zoom shrinks it around the same centre', () => {
    expect(cropRect(600, 900, 1)).toEqual({ sx: 0, sy: 150, side: 600 });
    expect(cropRect(600, 900, 2)).toEqual({ sx: 150, sy: 300, side: 300 });
  });

  it('never zooms out past the picture or in past the largest zoom', () => {
    expect(cropRect(800, 800, 0.2).side).toBe(800);
    expect(cropRect(800, 800, 99).side).toBeCloseTo(800 / 3);
  });
});

describe('photoProblem', () => {
  it('takes a JPEG or a PNG of at most 5 MB', () => {
    expect(photoProblem({ type: 'image/jpeg', size: 1000 })).toBeNull();
    expect(photoProblem({ type: 'image/png', size: 5 * 1024 * 1024 })).toBeNull();
  });

  it('refuses another type, and a file that is too large', () => {
    expect(photoProblem({ type: 'image/gif', size: 10 })).toBe('type');
    expect(photoProblem({ type: 'image/png', size: 5 * 1024 * 1024 + 1 })).toBe('too_large');
  });
});
