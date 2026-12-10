// "Demain, 10:00" labels of the upcoming block.

import { locale } from '../i18n/core.ts';
import { t } from '../strings.ts';

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Calendar days from `now` to `date`, in local time (DST-safe). */
export function dayDiff(date: Date, now: Date): number {
  return Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
}

/** An all-day `YYYY-MM-DD` as a local date; a timed ISO instant as is. */
export function parseStart(start: string, allDay: boolean): Date {
  const m = allDay ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(start) : null;
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(start);
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function dayLabel(date: Date, now: Date): string {
  const diff = dayDiff(date, now);
  if (diff === 0) return t.today;
  if (diff === 1) return t.tomorrow;
  if (diff > 1 && diff < 7) return capitalize(date.toLocaleDateString(locale(), { weekday: 'long' }));
  return date.toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
}

export function whenLabel(start: string, allDay: boolean, now: Date): string {
  const date = parseStart(start, allDay);
  const day = dayLabel(date, now);
  if (allDay) return day;
  const time = date.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  return `${day}, ${time}`;
}
