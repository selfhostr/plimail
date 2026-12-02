import { describe, expect, it } from 'vitest';
import { calendarColor, calendarVars } from './color.ts';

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
