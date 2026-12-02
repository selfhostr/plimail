import type { Occurrence } from '../../app/api.ts';
import { addDays, DAY_MINUTES, instantAt, sameDay, wall } from './zone.ts';

/** One day's slice of an occurrence, in minutes from midnight. */
export type Segment = {
  occurrence: Occurrence;
  start: number;
  end: number;
  /** Side-by-side lane of an overlapping group, and how many lanes the group has. */
  lane: number;
  lanes: number;
};

/** An all-day `YYYY-MM-DD` as a calendar day. */
function dayOfDate(value: string): Date {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

/** The days an all-day occurrence covers (its end is exclusive). */
export function allDaySpan(o: Occurrence): { first: Date; last: Date } {
  const first = dayOfDate(o.start);
  const last = addDays(dayOfDate(o.end), -1);
  return { first, last: last.getTime() < first.getTime() ? first : last };
}

/** The timed occurrences of one day, cut at midnight and spread over lanes when they overlap. */
export function daySegments(occurrences: Occurrence[], day: Date, zone: string): Segment[] {
  const raw: { occurrence: Occurrence; start: number; end: number }[] = [];
  for (const o of occurrences) {
    if (o.allDay) continue;
    const s = wall(new Date(o.start), zone);
    const e = wall(new Date(o.end), zone);
    const startsToday = sameDay(s.day, day);
    const endsToday = sameDay(e.day, day);
    const startsBefore = s.day.getTime() < day.getTime();
    const endsAfter = e.day.getTime() > day.getTime();
    if (!(startsToday || startsBefore) || !(endsToday || endsAfter)) continue;
    const start = startsToday ? s.minutes : 0;
    const end = endsToday ? e.minutes : DAY_MINUTES;
    if (end <= start && !startsToday) continue;
    raw.push({ occurrence: o, start, end: Math.max(end, start + 15) });
  }
  raw.sort((a, b) => a.start - b.start || b.end - a.end);

  const out: Segment[] = [];
  let group: Segment[] = [];
  let groupEnd = -1;
  let laneEnds: number[] = [];
  const close = () => {
    for (const seg of group) seg.lanes = laneEnds.length;
    out.push(...group);
    group = [];
    laneEnds = [];
  };
  for (const r of raw) {
    if (r.start >= groupEnd && group.length > 0) close();
    let lane = laneEnds.findIndex((end) => end <= r.start);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = r.end;
    group.push({ ...r, lane, lanes: 1 });
    groupEnd = Math.max(groupEnd, r.end);
  }
  close();
  return out;
}

/** The range to ask the API for: `days` whole days from `first` at 00:00, in `zone`. */
export function rangeOf(first: Date, days: number, zone: string): { from: string; to: string } {
  return {
    from: instantAt(first, 0, zone).toISOString(),
    to: instantAt(addDays(first, days), 0, zone).toISOString(),
  };
}

/** The week from Monday 00:00 to the next Monday 00:00. */
export function weekRange(monday: Date, zone: string): { from: string; to: string } {
  return rangeOf(monday, 7, zone);
}
