import { afterEach, describe, expect, it } from 'vitest';
import { formatDate, setTimeFormat } from '../../i18n/core.ts';
import {
  addMonths,
  clockLabel,
  hourLabel,
  instantAt,
  isoDay,
  mondayOf,
  monthTitle,
  parseIsoDay,
  startOfMonth,
  startOfWeek,
  timeLabel,
  timeRange,
  wall,
  weekdayNarrow,
  weekTitle,
} from './zone.ts';

const day = (s: string) => parseIsoDay(s) as Date;

describe('clock setting', () => {
  const at = new Date('2026-12-01T13:05:00Z');
  afterEach(() => setTimeFormat('auto'));
  it('prints times on 24 h or 12 h as chosen, everywhere a time shows', () => {
    setTimeFormat('24');
    expect(timeLabel(at, 'UTC')).toBe('13:05');
    expect(clockLabel(8 * 60)).toBe('08:00');
    expect(clockLabel(8 * 60 + 30)).toBe('08:30');
    expect(hourLabel(13)).toMatch(/13:00/);
    setTimeFormat('12');
    expect(timeLabel(at, 'UTC')).toMatch(/0?1:05\s?PM/i);
    expect(hourLabel(13)).toMatch(/0?1:00\s?PM/i);
    expect(formatDate(at, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })).toMatch(/PM/i);
  });
});

describe('zone', () => {
  it('reads the wall clock of an instant in a zone', () => {
    const w = wall(new Date('2026-12-01T23:30:00Z'), 'Europe/Zurich');
    expect(isoDay(w.day)).toBe('2026-12-02');
    expect(w.minutes).toBe(30);
    expect(isoDay(wall(new Date('2026-12-01T23:30:00Z'), 'America/New_York').day)).toBe('2026-12-01');
  });

  it('finds the instant of a wall time, across a DST change', () => {
    expect(instantAt(day('2026-12-01'), 9 * 60, 'Europe/Zurich').toISOString()).toBe(
      '2026-12-01T08:00:00.000Z',
    );
    expect(instantAt(day('2026-07-01'), 9 * 60, 'Europe/Zurich').toISOString()).toBe(
      '2026-07-01T07:00:00.000Z',
    );
    // Zurich leaves summer time on 25 October 2026: midnight is still +02:00, the next one +01:00.
    expect(instantAt(day('2026-10-25'), 0, 'Europe/Zurich').toISOString()).toBe('2026-10-24T22:00:00.000Z');
    expect(instantAt(day('2026-10-26'), 0, 'Europe/Zurich').toISOString()).toBe('2026-10-25T23:00:00.000Z');
  });

  it('rejects dates that do not exist', () => {
    expect(parseIsoDay('2026-02-30')).toBeNull();
    expect(parseIsoDay('hier')).toBeNull();
    expect(parseIsoDay(undefined)).toBeNull();
  });

  it('starts weeks on Monday', () => {
    expect(isoDay(mondayOf(day('2026-12-06')))).toBe('2026-11-30');
    expect(isoDay(mondayOf(day('2026-11-30')))).toBe('2026-11-30');
  });

  it('starts weeks on Sunday or Saturday when asked', () => {
    expect(isoDay(startOfWeek(day('2026-12-02'), 0))).toBe('2026-11-29');
    expect(isoDay(startOfWeek(day('2026-11-29'), 0))).toBe('2026-11-29');
    expect(isoDay(startOfWeek(day('2026-12-02'), 6))).toBe('2026-11-28');
    expect(isoDay(startOfWeek(day('2026-12-05'), 6))).toBe('2026-12-05');
  });

  it('writes titles in French', () => {
    expect(weekTitle(day('2026-11-30'))).toBe('30 novembre – 6 décembre 2026');
    expect(weekTitle(day('2026-12-07'))).toBe('7–13 décembre 2026');
    expect(weekTitle(day('2026-12-28'))).toBe('28 décembre 2026 – 3 janvier 2027');
    expect(monthTitle(startOfMonth(day('2026-12-15')))).toBe('Décembre 2026');
    expect(isoDay(addMonths(startOfMonth(day('2026-12-15')), 1))).toBe('2027-01-01');
    expect(weekdayNarrow(day('2026-12-01'))).toBe('M');
    expect(
      timeRange(new Date('2026-12-01T08:00:00Z'), new Date('2026-12-01T09:30:00Z'), 'Europe/Zurich'),
    ).toBe('09:00 – 10:30');
  });
});
