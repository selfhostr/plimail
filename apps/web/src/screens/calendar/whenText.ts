import type { Occurrence } from '../../app/api.ts';
import { allDaySpan } from './layout.ts';
import { tc } from './moreStrings.ts';
import {
  addDays,
  DAY_MS,
  dayLong,
  dayMonth,
  dayMonthYear,
  rangeShort,
  timeLabel,
  timeRange,
  wall,
} from './zone.ts';

/** "mardi 1 décembre 2026, 10:00 – 11:00", or the days an all-day event covers. */
export function whenText(o: Pick<Occurrence, 'allDay' | 'start' | 'end'>, zone: string): string {
  if (o.allDay) {
    const { first, last } = allDaySpan(o);
    return first.getTime() === last.getTime() ? dayLong(first) : `${dayLong(first)} – ${dayLong(last)}`;
  }
  const start = new Date(o.start);
  const end = new Date(o.end);
  const from = wall(start, zone).day;
  const to = wall(end, zone).day;
  if (from.getTime() === to.getTime()) return `${dayLong(from)}, ${timeRange(start, end, zone)}`;
  return `${dayLong(from)}, ${timeLabel(start, zone)} – ${dayLong(to)}, ${timeLabel(end, zone)}`;
}

/** The same in a few words, for a menu: "23 – 27 déc.", or the hours. */
export function shortWhen(o: Occurrence, zone: string): string {
  if (!o.allDay) return timeRange(new Date(o.start), new Date(o.end), zone);
  const { first, last } = allDaySpan(o);
  return rangeShort(first, last);
}

/** "jusqu'au 3 janvier", with the year when that is not within the year that follows `from`. */
export function untilText(last: Date, from: Date): string {
  return tc.until(last.getTime() - from.getTime() < 330 * DAY_MS ? dayMonth(last) : dayMonthYear(last));
}

/** An all-day `YYYY-MM-DD` range with an exclusive end, in words. */
export function allDayText(start: string, end: string): string {
  const day = (v: string) => {
    const [y, m, d] = v.split('-').map(Number);
    return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  };
  const first = day(start);
  const last = addDays(day(end), -1);
  return last.getTime() <= first.getTime() ? dayLong(first) : `${dayLong(first)} – ${dayLong(last)}`;
}

/** The time as written in the event's own zone when that is not the zone shown, for a tooltip; else null. */
export function originText(o: Occurrence, zone: string): string | null {
  if (o.allDay || !o.timezone || o.timezone === zone) return null;
  try {
    const start = new Date(o.start);
    const end = new Date(o.end);
    const a = wall(start, o.timezone);
    const b = wall(end, o.timezone);
    const same = a.day.getTime() === b.day.getTime();
    const when = same
      ? `${dayLong(a.day)}, ${timeRange(start, end, o.timezone)}`
      : `${dayLong(a.day)}, ${timeLabel(start, o.timezone)} – ${dayLong(b.day)}, ${timeLabel(end, o.timezone)}`;
    return tc.originalTime(when, o.timezone);
  } catch {
    return null;
  }
}
