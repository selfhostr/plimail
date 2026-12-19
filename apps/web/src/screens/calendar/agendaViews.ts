// The arithmetic of the week, day and list views: all-day bars over their days, the hours on show, the load of
// a day, the weeks of the list. Pure, so the screens only draw what it says.
import type { Occurrence } from '../../app/api.ts';
import type { WorkingHours } from '../../settings/calendar/calendarPrefs.ts';
import { allDaySpan, daySegments, type Hours } from './layout.ts';
import { DAY_MINUTES, DAY_MS, startOfWeek, wall } from './zone.ts';

/** An all-day occurrence over the columns it covers: `col` from 0, `span` days, stacked on `row`. */
export type AllDayBar = {
  occurrence: Occurrence;
  col: number;
  span: number;
  row: number;
  /** The event began before the first day on show, or goes on after the last: the bar is cut there. */
  continuesBefore: boolean;
  continuesAfter: boolean;
};

/** The all-day occurrences laid over `days` (consecutive days): one bar each, on the first row where it fits. */
export function allDayBars(events: Occurrence[], days: Date[]): AllDayBar[] {
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last) return [];
  const t0 = first.getTime();
  const t1 = last.getTime();
  const items = events
    .filter((e) => e.allDay)
    .map((occurrence) => ({ occurrence, ...allDaySpan(occurrence) }))
    .filter(({ first: a, last: b }) => b.getTime() >= t0 && a.getTime() <= t1)
    .map(({ occurrence, first: a, last: b }) => {
      const col = Math.max(0, Math.round((a.getTime() - t0) / DAY_MS));
      const end = Math.min(days.length - 1, Math.round((b.getTime() - t0) / DAY_MS));
      return {
        occurrence,
        col,
        span: end - col + 1,
        continuesBefore: a.getTime() < t0,
        continuesAfter: b.getTime() > t1,
      };
    });
  items.sort(
    (a, b) =>
      a.col - b.col ||
      b.span - a.span ||
      a.occurrence.summary.localeCompare(b.occurrence.summary) ||
      a.occurrence.id.localeCompare(b.occurrence.id),
  );
  const rowEnds: number[] = [];
  return items.map((it) => {
    let row = rowEnds.findIndex((end) => end <= it.col);
    if (row === -1) row = rowEnds.length;
    rowEnds[row] = it.col + it.span;
    return { ...it, row };
  });
}

/** Saturday and Sunday, whichever day the week starts on. */
export function isWeekend(day: Date): boolean {
  return day.getUTCDay() % 6 === 0;
}

/** The columns of the grid: the weekend narrower than the weekdays, as in the mockup. */
export function columnWidths(days: Date[]): string {
  if (days.length === 1) return 'minmax(0, 1fr)';
  return days.map((d) => (isWeekend(d) ? 'minmax(0, 0.64fr)' : 'minmax(0, 1fr)')).join(' ');
}

/** The hours the week grid shows: the working hours, whole hours of the day. */
export function weekHours(working: WorkingHours): Hours {
  return { from: working.start * 60, to: working.end * 60 };
}

/**
 * The hours the day grid shows: the working hours, widened to the whole hours that hold an event of the day, so
 * a day that runs late is not cut (the day has room for it, the week gathers it in a strip).
 */
export function dayHours(working: WorkingHours, occurrences: Occurrence[], day: Date, zone: string): Hours {
  let from = working.start * 60;
  let to = working.end * 60;
  for (const seg of daySegments(occurrences, day, zone)) {
    from = Math.min(from, Math.floor(seg.start / 60) * 60);
    to = Math.max(to, Math.ceil(seg.end / 60) * 60);
  }
  return { from, to: Math.min(to, DAY_MINUTES) };
}

/** How many occurrences touch `day`: the all-day ones that cover it and the timed ones that are on it. */
export function dayCount(occurrences: Occurrence[], day: Date, zone: string): number {
  const t = day.getTime();
  const allDay = occurrences.filter((o) => {
    if (!o.allDay) return false;
    const { first, last } = allDaySpan(o);
    return t >= first.getTime() && t <= last.getTime();
  }).length;
  return allDay + daySegments(occurrences, day, zone).length;
}

/** The height of a day's bar for `count` occurrences: a stub for none, then four pixels more for each, to `max`. */
export function loadHeight(count: number, max = 29): number {
  return count === 0 ? 10 : Math.min(max, 8 + count * 4);
}

/** The first and last day of the list's weeks, from the week that holds `anchor` over `span` days. */
export function weeksFrom(anchor: Date, span: number, firstDay: number): { first: Date; count: number } {
  const first = startOfWeek(anchor, firstDay);
  const lead = Math.round((anchor.getTime() - first.getTime()) / DAY_MS);
  return { first, count: Math.ceil((lead + span) / 7) * 7 };
}

/** `days` cut in weeks, each of up to seven days starting on `firstDay`. */
export function weekGroups(days: Date[], firstDay: number): Date[][] {
  const out: Date[][] = [];
  for (const d of days) {
    const key = startOfWeek(d, firstDay).getTime();
    const last = out[out.length - 1];
    if (last && startOfWeek(last[0] as Date, firstDay).getTime() === key) last.push(d);
    else out.push([d]);
  }
  return out;
}

/** What the list draws for a run of days: one with its occurrences, or a run of days with nothing. */
export type ListBlock<T> = { kind: 'day'; day: Date; item: T } | { kind: 'free'; days: Date[] };

/** The days of a week from `from` on: the busy ones as they are, the consecutive free ones in one block. */
export function listBlocks<T>(days: Date[], from: Date, busy: (day: Date) => T | null): ListBlock<T>[] {
  const out: ListBlock<T>[] = [];
  for (const day of days) {
    if (day.getTime() < from.getTime()) continue;
    const item = busy(day);
    if (item !== null) {
      out.push({ kind: 'day', day, item });
      continue;
    }
    const last = out[out.length - 1];
    if (last?.kind === 'free') last.days.push(day);
    else out.push({ kind: 'free', days: [day] });
  }
  return out;
}

/** The minutes until the first timed occurrence of today that starts after `now`, and which it is. */
export function nextUp(
  occurrences: Occurrence[],
  now: Date,
  zone: string,
): { occurrence: Occurrence; minutes: number } | null {
  const today = wall(now, zone);
  let best: { occurrence: Occurrence; start: number } | null = null;
  for (const seg of daySegments(occurrences, today.day, zone)) {
    if (seg.start <= today.minutes) continue;
    if (!best || seg.start < best.start) best = { occurrence: seg.occurrence, start: seg.start };
  }
  if (!best) return null;
  // The real gap, so a change of offset between now and then is counted.
  const minutes = Math.round((new Date(best.occurrence.start).getTime() - now.getTime()) / 60_000);
  return minutes > 0 ? { occurrence: best.occurrence, minutes } : null;
}
