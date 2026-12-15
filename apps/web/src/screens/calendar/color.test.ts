import { describe, expect, it } from 'vitest';
import { calendarColor, calendarVars, inkOn, luminance } from './color.ts';

describe('calendarVars', () => {
  it('passes a hex color as --cal', () => {
    expect(calendarVars({ color: '#6366f1' })).toEqual({ '--cal': '#6366f1' });
  });
  it('ignores a missing calendar or a value that is not a hex color', () => {
    expect(calendarVars(undefined)).toEqual({});
    expect(calendarVars({ color: 'red; background: url(x)' })).toEqual({});
    expect(calendarVars({ color: '' })).toEqual({});
  });
  it('gives the month view only a hex color for its dot', () => {
    expect(calendarColor({ color: ' #6366f1 ' })).toBe('#6366f1');
    expect(calendarColor({ color: 'red; background: url(x)' })).toBeUndefined();
  });
});

describe('inkOn', () => {
  it('picks dark ink on light colors and light ink on dark ones', () => {
    expect(inkOn('#ffffff')).toBe('#000000');
    expect(inkOn('#f2b033')).toBe('#000000');
    expect(inkOn('#000000')).toBe('#ffffff');
    expect(inkOn('#123456')).toBe('#ffffff');
    expect(inkOn('#c9cdd3')).toBe('#000000');
  });
  it('reads short hex and treats junk as black', () => {
    expect(luminance('#fff')).toBeCloseTo(1, 2);
    expect(luminance('nope')).toBe(0);
  });
  it('always reaches a 4.5:1 contrast, over a sweep of colors', () => {
    for (let r = 0; r < 256; r += 51)
      for (let g = 0; g < 256; g += 51)
        for (let b = 0; b < 256; b += 51) {
          const hex = `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
          const l = luminance(hex);
          const li = luminance(inkOn(hex));
          const ratio = (Math.max(l, li) + 0.05) / (Math.min(l, li) + 0.05);
          expect(ratio, hex).toBeGreaterThanOrEqual(4.5);
        }
  });
});
