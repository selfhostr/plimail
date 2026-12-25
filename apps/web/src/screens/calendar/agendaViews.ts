// The arithmetic of the views: bars over their days (above the week's hours, and in the month), the days of the list. Pure, so the screens only draw what it says.
import type { Occurrence } from '../../app/api.ts';
import { occurrencesByDay, spanOf } from './layout.ts';
import { DAY_MS } from './zone.ts';

/** An occurrence over the columns it covers: `col` from 0, `span` days, stacked on `row`. */
export type DayBar = {
  occurrence: Occurrence;
  col: number;
  span: number;
  row: number;
  /** The event began before the first day on show, or goes on after the last: the bar is cut there. */
  continuesBefore: boolean;
  continuesAfter: boolean;
};

type Spanned = { occurrence: Occurrence; first: Date; last: Date };

/**
 * Occurrences laid over `days` (consecutive days): one bar each, on the first row where it fits. What began
 * first comes first, so a bar that goes on from a week to the next keeps its place among the others.
 */
function layBars(spans: readonly Spanned[], days: readonly Date[]): DayBar[] {
  const t0 = days[0]?.getTime();
  const t1 = days[days.length - 1]?.getTime();
  if (t0 === undefined || t1 === undefined) return [];
  const on = spans.filter((s) => s.last.getTime() >= t0 && s.first.getTime() <= t1);
  on.sort(
    (a, b) =>
      a.first.getTime() - b.first.getTime() ||
      b.last.getTime() - a.last.getTime() ||
      a.occurrence.summary.localeCompare(b.occurrence.summary) ||
      a.occurrence.id.localeCompare(b.occurrence.id),
  );
  const rowEnds: number[] = [];
  return on.map(({ occurrence, first, last }) => {
    const col = Math.max(0, Math.round((first.getTime() - t0) / DAY_MS));
    const end = Math.min(days.length - 1, Math.round((last.getTime() - t0) / DAY_MS));
    let row = rowEnds.findIndex((e) => e <= col);
    if (row === -1) row = rowEnds.length;
    rowEnds[row] = end + 1;
    return {
      occurrence,
      col,
      span: end - col + 1,
      row,
      continuesBefore: first.getTime() < t0,
      continuesAfter: last.getTime() > t1,
    };
  });
}

/** What lasts the day or more: above the hours in the week, one row per calendar. A night is not. */
export function isLong(o: Occurrence): boolean {
  return o.allDay || Date.parse(o.end) - Date.parse(o.start) >= DAY_MS;
}

/** The rows of one calendar above the week's hours: its own bars, never joined with another's. */
export type CalendarRows = { calendarId: string; bars: DayBar[]; rows: number };

/** For each calendar of `calendars` (in their order) that has something long on `days`, its bars. */
export function calendarRows(
  events: readonly Occurrence[],
  days: readonly Date[],
  calendars: readonly string[],
  zone: string,
): CalendarRows[] {
  const long = events.filter(isLong);
  const ids = [...new Set([...calendars, ...long.map((e) => e.calendarId)])];
  return ids.flatMap((calendarId) => {
    const bars = layBars(
      long.filter((e) => e.calendarId === calendarId).map((o) => ({ occurrence: o, ...spanOf(o, zone) })),
      days,
    );
    return bars.length > 0 ? [{ calendarId, bars, rows: Math.max(...bars.map((b) => b.row)) + 1 }] : [];
  });
}

/** The bars that cover the column `col`. */
export function barsOn(bars: readonly DayBar[], col: number): DayBar[] {
  return bars.filter((b) => b.col <= col && col < b.col + b.span);
}

/** One day of the month: the rows its bars take, the timed events under them, and how many are left out. */
export type MonthDay = { day: Date; rows: number; timed: Occurrence[]; more: number };
export type MonthWeek = { days: MonthDay[]; bars: DayBar[] };

/**
 * The month week by week, `shown` lines a day: first the bars (the all-day events, and the timed ones that go on
 * past their day), then the timed events of the day in what is left.
 */
export function monthWeeks(
  events: readonly Occurrence[],
  days: readonly Date[],
  zone: string,
  shown: number,
): MonthWeek[] {
  const long: Spanned[] = [];
  const short: Occurrence[] = [];
  for (const occurrence of events) {
    const span = spanOf(occurrence, zone);
    if (occurrence.allDay || span.last.getTime() > span.first.getTime()) long.push({ occurrence, ...span });
    else short.push(occurrence);
  }
  const timed = occurrencesByDay(short, days, zone);
  return Array.from({ length: Math.ceil(days.length / 7) }, (_, w) => {
    const week = days.slice(w * 7, w * 7 + 7);
    const all = layBars(long, week);
    return {
      bars: all.filter((b) => b.row < shown),
      days: week.map((day, col) => {
        const here = barsOn(all, col);
        const drawn = here.filter((b) => b.row < shown);
        const rows = Math.max(0, ...drawn.map((b) => b.row + 1));
        const list = timed.get(day.getTime()) ?? [];
        const visible = list.slice(0, shown - rows);
        return {
          day,
          rows,
          timed: visible,
          more: here.length - drawn.length + list.length - visible.length,
        };
      }),
    };
  });
}

/** Saturday and Sunday, whichever day the week starts on. */
export function isWeekend(day: Date): boolean {
  return day.getUTCDay() % 6 === 0;
}

/** The days `first` to `last` are more than one, and more than a night: an evening that ends past midnight is not. */
function lasts(o: Occurrence, first: Date, last: Date): boolean {
  if (last.getTime() <= first.getTime()) return false;
  return o.allDay || Date.parse(o.end) - Date.parse(o.start) >= DAY_MS;
}

/** What the list draws: what runs over several days on the first one, and each occurrence on the day it begins. */
export type ListDays = { running: Occurrence[]; byDay: Map<number, Occurrence[]> };

/**
 * Each occurrence once, however long it lasts: the ones that began before the first day, or that last from it,
 * are `running`; the others are on the day they begin, the all-day ones first, then by start.
 */
export function listDays(occurrences: readonly Occurrence[], days: readonly Date[], zone: string): ListDays {
  const from = days[0]?.getTime() ?? 0;
  const byDay = new Map<number, Occurrence[]>(days.map((d) => [d.getTime(), []]));
  const running: { o: Occurrence; first: Date; last: Date }[] = [];
  for (const o of occurrences) {
    const { first, last } = spanOf(o, zone);
    if (last.getTime() < from) continue;
    if (first.getTime() < from || (o.allDay && first.getTime() === from && lasts(o, first, last)))
      running.push({ o, first, last });
    else byDay.get(first.getTime())?.push(o);
  }
  running.sort((a, b) => a.first.getTime() - b.first.getTime() || a.last.getTime() - b.last.getTime());
  for (const list of byDay.values())
    list.sort((a, b) => Number(b.allDay) - Number(a.allDay) || Date.parse(a.start) - Date.parse(b.start));
  return { running: running.map((r) => r.o), byDay };
}

/** The last day of an occurrence that lasts more than its day (a night past midnight does not), else null. */
export function lastDayOf(o: Occurrence, zone: string): Date | null {
  const { first, last } = spanOf(o, zone);
  return lasts(o, first, last) ? last : null;
}

/** The timed occurrence under way at `now` that began last, if any. */
export function underWay(occurrences: readonly Occurrence[], now: Date): Occurrence | null {
  let best: Occurrence | null = null;
  for (const o of occurrences) {
    if (o.allDay || Date.parse(o.start) > now.getTime() || Date.parse(o.end) <= now.getTime()) continue;
    if (!best || Date.parse(o.start) > Date.parse(best.start)) best = o;
  }
  return best;
}
