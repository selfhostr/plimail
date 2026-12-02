import { describe, expect, it } from 'vitest';
import { dayDiff, parseStart, whenLabel } from './when.ts';

const monday = new Date(2026, 10, 30, 9, 0);

describe('whenLabel', () => {
  it('says today, tomorrow, then the weekday, then the date', () => {
    expect(whenLabel(new Date(2026, 10, 30, 15, 0).toISOString(), false, monday)).toBe("Aujourd'hui, 15:00");
    expect(whenLabel(new Date(2026, 11, 1, 10, 0).toISOString(), false, monday)).toBe('Demain, 10:00');
    expect(whenLabel(new Date(2026, 11, 3, 14, 30).toISOString(), false, monday)).toBe('Jeudi, 14:30');
    expect(whenLabel(new Date(2026, 11, 9, 8, 5).toISOString(), false, monday)).toBe('9 déc., 08:05');
  });

  it('reads an all-day date as a local day, without a time', () => {
    expect(parseStart('2026-12-01', true).getDate()).toBe(1);
    expect(whenLabel('2026-12-01', true, monday)).toBe('Demain');
  });

  it('counts calendar days, not 24-hour spans', () => {
    expect(dayDiff(new Date(2026, 11, 1, 0, 5), new Date(2026, 10, 30, 23, 55))).toBe(1);
  });
});
