import { describe, expect, it } from 'vitest';
import { viewDays } from './week.ts';
import { isoDay, parseIsoDay } from './zone.ts';

const day = (s: string) => parseIsoDay(s) as Date;

describe('the days of a view', () => {
  it('starts the week and the month grid on the first day of the settings', () => {
    const week = (firstDay?: number) => isoDay(viewDays('week', day('2026-12-02'), firstDay).first);
    expect(week()).toBe('2026-11-30');
    expect(week(0)).toBe('2026-11-29');
    const month = viewDays('month', day('2026-12-15'), 0);
    expect(isoDay(month.first)).toBe('2026-11-29');
    expect(month.count % 7).toBe(0);
    expect(isoDay(viewDays('day', day('2026-12-02'), 0).first)).toBe('2026-12-02');
  });
});
