import type { Occurrence } from '../../app/api.ts';
import { addDays, DAY_MINUTES, DAY_MS, instantAt, sameDay, wall } from './zone.ts';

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
export function allDaySpan(o: Pick<Occurrence, 'start' | 'end'>): { first: Date; last: Date } {
  const first = dayOfDate(o.start);
  const last = addDays(dayOfDate(o.end), -1);
  return { first, last: last.getTime() < first.getTime() ? first : last };
}

/** The days an occurrence is on, in `zone` (an end at midnight sharp belongs to the day before). */
export function spanOf(o: Occurrence, zone: string): { first: Date; last: Date } {
  if (o.allDay) return allDaySpan(o);
  const first = wall(new Date(o.start), zone).day;
  const end = wall(new Date(o.end), zone);
  const last = end.minutes === 0 ? addDays(end.day, -1) : end.day;
  return { first, last: last.getTime() < first.getTime() ? first : last };
}

/** The occurrences of each of `days` (keyed by its time): the all-day ones first, then the timed ones by start. */
export function occurrencesByDay(
  occurrences: readonly Occurrence[],
  days: readonly Date[],
  zone: string,
): Map<number, Occurrence[]> {
  const out = new Map<number, Occurrence[]>(days.map((d) => [d.getTime(), []]));
  const from = days[0]?.getTime() ?? 0;
  const to = days[days.length - 1]?.getTime() ?? -1;
  for (const o of occurrences) {
    const { first, last } = spanOf(o, zone);
    for (let t = Math.max(first.getTime(), from); t <= Math.min(last.getTime(), to); t += DAY_MS)
      out.get(t)?.push(o);
  }
  for (const list of out.values())
    list.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start));
  return out;
}

type Raw = { occurrence: Occurrence; start: number; end: number };

/** The timed occurrences of one day, cut at midnight (no lanes yet). */
function rawSegments(occurrences: Occurrence[], day: Date, zone: string): Raw[] {
  const raw: Raw[] = [];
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
  return raw;
}

/** Spreads segments that overlap over side-by-side lanes. */
function layLanes(raw: Raw[]): Segment[] {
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

/** The timed occurrences of one day, cut at midnight and spread over lanes when they overlap. */
export function daySegments(occurrences: Occurrence[], day: Date, zone: string): Segment[] {
  return layLanes(rawSegments(occurrences, day, zone));
}

/** The minutes of the day a grid shows, `from` included, `to` excluded. */
export type Hours = { from: number; to: number };

/**
 * One day's timed occurrences against the hours on show: those that touch them (the ones that cross an edge
 * keep their real minutes and are cut by the grid), spread over lanes among themselves, and the ones that lie
 * wholly before or after, for the strips above and below the grid.
 */
export function daySegmentsIn(
  occurrences: Occurrence[],
  day: Date,
  zone: string,
  hours: Hours,
): { inside: Segment[]; before: Segment[]; after: Segment[] } {
  const raw = rawSegments(occurrences, day, zone);
  const before = raw.filter((r) => r.end <= hours.from);
  const after = raw.filter((r) => r.start >= hours.to && r.end > hours.from);
  const rest = raw.filter((r) => !before.includes(r) && !after.includes(r));
  const alone = (list: Raw[]): Segment[] => list.map((r) => ({ ...r, lane: 0, lanes: 1 }));
  before.sort((a, b) => a.start - b.start);
  after.sort((a, b) => a.start - b.start);
  return { inside: layLanes(rest), before: alone(before), after: alone(after) };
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
