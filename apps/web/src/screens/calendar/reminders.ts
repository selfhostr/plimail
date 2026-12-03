// Reminders of an event: before its start (relative) or at a given instant (absolute), as the form edits them.
import { t } from '../../strings.ts';
import { dayLong, timeLabel, wall } from './zone.ts';

export type Reminder = { kind: 'relative'; minutes: number } | { kind: 'absolute'; at: string };

export const MAX_REMINDERS = 5;
export const PRESETS = [0, 5, 10, 15, 30, 60, 1440] as const;
export const MAX_MINUTES = 100_000;

export function relative(minutes: number): Reminder {
  return { kind: 'relative', minutes };
}

/** What the contract's single `reminderMinutes` carries: the first relative reminder, or null. */
export function legacyMinutes(list: Reminder[]): number | null {
  const first = list.find((r) => r.kind === 'relative');
  return first && first.kind === 'relative' ? first.minutes : null;
}

/** A list that `reminderMinutes` alone can hold: nothing, or one relative reminder. */
export function fitsLegacy(list: Reminder[]): boolean {
  return list.length === 0 || (list.length === 1 && list[0]?.kind === 'relative');
}

const key = (r: Reminder) => (r.kind === 'relative' ? `r${r.minutes}` : `a${r.at}`);

export function sameReminders(a: Reminder[], b: Reminder[]): boolean {
  return a.length === b.length && a.every((r, i) => key(r) === (b[i] ? key(b[i] as Reminder) : ''));
}

/** The same reminders without duplicates, the relative ones from the farthest to the nearest, then the absolute ones by date. */
export function normalize(list: Reminder[]): Reminder[] {
  const seen = new Set<string>();
  const out = list.filter((r) => {
    const k = key(r);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return out;
}

export function reminderLabel(minutes: number): string {
  const r = t.agenda.form.reminders;
  if (minutes === 0) return r.atStart;
  if (minutes === 60) return r.hour;
  if (minutes === 1440) return r.day;
  return r.minutes(minutes);
}

export type Unit = 'minutes' | 'hours' | 'days';
export const UNIT_MINUTES: Record<Unit, number> = { minutes: 1, hours: 60, days: 1440 };

/** The unit a number of minutes reads best in: whole days, whole hours, else minutes. */
export function unitOf(minutes: number): Unit {
  if (minutes > 0 && minutes % 1440 === 0) return 'days';
  if (minutes > 0 && minutes % 60 === 0) return 'hours';
  return 'minutes';
}

/** "mercredi 2 décembre 2026, 09:00" for a reminder at an instant. */
export function absoluteText(at: string, zone: string): string {
  const d = new Date(at);
  return `${dayLong(wall(d, zone).day)}, ${timeLabel(d, zone)}`;
}

/** When a reminder of an event starting at `start` is due; null for an unreadable absolute date. */
export function dueAt(r: Reminder, start: Date): Date | null {
  if (r.kind === 'relative') return new Date(start.getTime() - r.minutes * 60_000);
  const at = new Date(r.at);
  return Number.isNaN(at.getTime()) ? null : at;
}
