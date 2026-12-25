// Calendar dates and times through `Intl` only. A calendar day is a `Date` at UTC midnight (arithmetic on
// it never meets a DST change); an instant is read in a zone with `Intl.DateTimeFormat`.

import { locale, timeOptions } from '../../i18n/core.ts';

export const DAY_MS = 86_400_000;
export const DAY_MINUTES = 1440;

export function browserZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

const wallFormats = new Map<string, Intl.DateTimeFormat>();

function wallFormat(zone: string): Intl.DateTimeFormat {
  let f = wallFormats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
    wallFormats.set(zone, f);
  }
  return f;
}

/** The wall clock of `instant` in `zone`: its calendar day (UTC midnight) and minutes since midnight. */
export function wall(instant: Date, zone: string): { day: Date; minutes: number } {
  const p: Record<string, number> = {};
  for (const part of wallFormat(zone).formatToParts(instant)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  return {
    day: new Date(Date.UTC(p.year ?? 1970, (p.month ?? 1) - 1, p.day ?? 1)),
    minutes: (p.hour ?? 0) * 60 + (p.minute ?? 0),
  };
}

/** The instant at which the wall clock of `zone` reads `minutes` on `day`. */
export function instantAt(day: Date, minutes: number, zone: string): Date {
  const wallAsUtc = day.getTime() + minutes * 60_000;
  let guess = wallAsUtc;
  for (let i = 0; i < 2; i++) {
    const w = wall(new Date(guess), zone);
    guess += wallAsUtc - (w.day.getTime() + w.minutes * 60_000);
  }
  return new Date(guess);
}

export function addDays(day: Date, n: number): Date {
  return new Date(day.getTime() + n * DAY_MS);
}

export function sameDay(a: Date, b: Date): boolean {
  return a.getTime() === b.getTime();
}

/** `YYYY-MM-DD`. */
export function isoDay(day: Date): string {
  return day.toISOString().slice(0, 10);
}

export function parseIsoDay(value: string | undefined): Date | null {
  const m = value ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return isoDay(d) === value ? d : null;
}

/** The Monday of the week holding `day`. */
export function mondayOf(day: Date): Date {
  return startOfWeek(day, 1);
}

/** The first day of the week holding `day`, the week starting on `firstDay` (0 Sunday, 1 Monday, 6 Saturday). */
export function startOfWeek(day: Date, firstDay: number): Date {
  return addDays(day, -((day.getUTCDay() - firstDay + 7) % 7));
}

export function startOfMonth(day: Date): Date {
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1));
}

export function addMonths(month: Date, n: number): Date {
  return new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + n, 1));
}

export function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const utc = { timeZone: 'UTC' } as const;

export function monthTitle(month: Date): string {
  return capitalize(
    new Intl.DateTimeFormat(locale(), { ...utc, month: 'long', year: 'numeric' }).format(month),
  );
}

/** "7–13 décembre 2026", "30 novembre – 6 décembre 2026": what both ends share is written once. */
export function weekTitle(monday: Date): string {
  const f = new Intl.DateTimeFormat(locale(), { ...utc, day: 'numeric', month: 'long', year: 'numeric' });
  // ICU sets the dash between thin spaces; the rest of the interface uses plain ones.
  return f.formatRange(monday, addDays(monday, 6)).replaceAll('\u2009', ' ');
}

export function weekdayShort(day: Date): string {
  return new Intl.DateTimeFormat(locale(), { ...utc, weekday: 'short' }).format(day);
}

export function weekdayNarrow(day: Date): string {
  return new Intl.DateTimeFormat(locale(), { ...utc, weekday: 'narrow' }).format(day).toUpperCase();
}

export function dayNumber(day: Date): string {
  return new Intl.DateTimeFormat(locale(), { ...utc, day: 'numeric' }).format(day);
}

/** "mercredi 23 décembre". */
export function weekdayDayMonth(day: Date): string {
  return new Intl.DateTimeFormat(locale(), { ...utc, weekday: 'long', day: 'numeric', month: 'long' }).format(
    day,
  );
}

/** "mardi 1 décembre 2026". */
export function dayLong(day: Date): string {
  return new Intl.DateTimeFormat(locale(), {
    ...utc,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(day);
}

export function timeLabel(instant: Date, zone: string): string {
  return new Intl.DateTimeFormat(locale(), {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    ...timeOptions(),
  }).format(instant);
}

/** "09:00 – 10:00". */
export function timeRange(start: Date, end: Date, zone: string): string {
  return `${timeLabel(start, zone)} – ${timeLabel(end, zone)}`;
}

/** "08:00" for the label of an hour row. */
export function hourLabel(hour: number): string {
  return new Intl.DateTimeFormat(locale(), {
    timeZone: 'UTC',
    hour: 'numeric',
    minute: '2-digit',
    ...timeOptions(),
  }).format(Date.UTC(2000, 0, 1, hour));
}

/** "16 décembre": the day and its month, without the weekday or the year. */
export function dayMonth(day: Date): string {
  return new Intl.DateTimeFormat(locale(), { ...utc, day: 'numeric', month: 'long' }).format(day);
}

/** "3 janvier 2028". */
export function dayMonthYear(day: Date): string {
  return new Intl.DateTimeFormat(locale(), { ...utc, day: 'numeric', month: 'long', year: 'numeric' }).format(
    day,
  );
}

/** "janvier". */
export function monthName(day: Date): string {
  return new Intl.DateTimeFormat(locale(), { ...utc, month: 'long' }).format(day);
}

/** "mercredi". */
export function weekdayLong(day: Date): string {
  return new Intl.DateTimeFormat(locale(), { ...utc, weekday: 'long' }).format(day);
}

/** "14 – 20 déc.", "28 déc. – 3 janv.": a month shared by both ends is written once. */
export function rangeShort(first: Date, last: Date): string {
  const f = new Intl.DateTimeFormat(locale(), { ...utc, day: 'numeric', month: 'short' });
  return f.formatRange(first, last).replaceAll('\u2009', ' ');
}

/** "Mercredi 16": the day of the list, the weekday capitalised by the stylesheet. */
export function dayTitle(day: Date): string {
  return new Intl.DateTimeFormat(locale(), { ...utc, weekday: 'long', day: 'numeric' }).format(day);
}

/** "08:00" for a minute of the day, in the user's clock (12 or 24 hours), whatever the date. */
export function clockLabel(minutes: number): string {
  return new Intl.DateTimeFormat(locale(), {
    timeZone: 'UTC',
    hour: '2-digit',
    minute: '2-digit',
    ...timeOptions(),
  }).format(Date.UTC(2000, 0, 1, 0, minutes));
}

function numeric(): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(locale(), { ...utc, day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** "23.12.2026", as the person writes a date. */
export function numericDay(day: Date): string {
  return numeric().format(day);
}

/** A typed date, in the person's order of day, month and year, or as `YYYY-MM-DD`; else null. */
export function parseNumericDay(text: string): Date | null {
  const found = /^\D*(\d{1,4})\D+(\d{1,2})\D+(\d{1,4})\D*$/.exec(text.trim());
  if (!found) return null;
  const typed = found.slice(1) as [string, string, string];
  const order =
    typed[0].length === 4
      ? ['year', 'month', 'day']
      : numeric()
          .formatToParts(Date.UTC(2000, 10, 22))
          .map((part) => part.type)
          .filter((type) => type === 'day' || type === 'month' || type === 'year');
  const of = (type: string) => typed[order.indexOf(type)] ?? '';
  const year = of('year').length <= 2 ? 2000 + Number(of('year')) : Number(of('year'));
  return parseIsoDay(`${year}-${of('month').padStart(2, '0')}-${of('day').padStart(2, '0')}`);
}

/** "Perso, selfhostr et Famille". */
export function listText(items: readonly string[]): string {
  return new Intl.ListFormat(locale(), { type: 'conjunction' }).format(items);
}
