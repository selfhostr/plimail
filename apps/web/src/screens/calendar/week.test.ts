import { describe, expect, it } from 'vitest';
import { parseAgendaSearch, viewDays } from './week.ts';
import { isoDay, numericDay, parseIsoDay, parseNumericDay } from './zone.ts';

const day = (s: string) => parseIsoDay(s) as Date;

describe('the days of a view', () => {
  it('starts the week and the month grid on the first day of the settings', () => {
    const week = (firstDay?: number) => isoDay(viewDays('week', day('2026-12-02'), firstDay).first);
    expect(week()).toBe('2026-11-30');
    expect(week(0)).toBe('2026-11-29');
    const month = viewDays('month', day('2026-12-15'), 0);
    expect(isoDay(month.first)).toBe('2026-11-29');
    expect(month.count % 7).toBe(0);
  });
});

describe('an old address of the day view', () => {
  it('opens the week of that day', () => {
    expect(parseAgendaSearch({ week: '2026-12-03', view: 'day' })).toEqual({ week: '2026-12-03' });
  });
});

describe('a typed date', () => {
  it('is read in the order of the language, or as year, month and day', () => {
    expect(isoDay(parseNumericDay('23.12.2026') as Date)).toBe('2026-12-23');
    expect(isoDay(parseNumericDay('3/1/27') as Date)).toBe('2027-01-03');
    expect(isoDay(parseNumericDay('2026-12-23') as Date)).toBe('2026-12-23');
    expect(numericDay(day('2026-12-23'))).toBe('23/12/2026');
  });
  it('is refused when it is no day', () => {
    expect(parseNumericDay('31.02.2026')).toBeNull();
    expect(parseNumericDay('demain')).toBeNull();
  });
});
