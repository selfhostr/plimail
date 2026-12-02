import type { Occurrence } from '../../app/api.ts';
import { allDaySpan } from './layout.ts';
import { dayLong, timeLabel, timeRange, wall } from './zone.ts';

/** "mardi 1 décembre 2026, 10:00 – 11:00", or the days an all-day event covers. */
export function whenText(o: Occurrence, zone: string): string {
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
