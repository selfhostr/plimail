import { describe, expect, it } from 'vitest';
import { overflowOf } from './Formatting.tsx';

const widths = { history: 60, font: 100, size: 50, marks: 150, blocks: 100 };

describe('overflowOf', () => {
  it('folds nothing when the whole bar fits', () => {
    expect(overflowOf(widths, 460)).toEqual([]);
  });

  it('folds whole groups, the least used first, as few as needed', () => {
    expect(overflowOf(widths, 459)).toEqual(['blocks']);
    expect(overflowOf(widths, 350)).toEqual(['blocks', 'size']);
    expect(overflowOf(widths, 250)).toEqual(['blocks', 'size', 'font']);
  });

  it('keeps bold, italic and underline longest', () => {
    expect(overflowOf(widths, 150)).toEqual(['blocks', 'size', 'font', 'history']);
    expect(overflowOf(widths, 10)).toEqual(['blocks', 'size', 'font', 'history', 'marks']);
  });

  it('fits anything before the bar is laid out', () => {
    expect(overflowOf({ history: 0, font: 0, size: 0, marks: 0, blocks: 0 }, 0)).toEqual([]);
  });
});
