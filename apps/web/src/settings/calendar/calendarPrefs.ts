// The time zone and the first day of the week of the calendar. The contract's `Preferences` has no key for
// them yet, so they live in this browser (like `settings/prefs.ts` does for the other local settings).
// Proposed keys for the server: `calendarTimezone` (IANA name) and `weekStart` ('monday' | 'sunday' | 'saturday').
import { useSyncExternalStore } from 'react';

export type WeekStart = 'monday' | 'sunday' | 'saturday';
export type CalendarPrefs = { timezone: string; weekStart: WeekStart };

const KEY = 'plimail.settings.calendar';

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

const weekStarts: readonly string[] = ['monday', 'sunday', 'saturday'];

function read(): CalendarPrefs {
  const defaults: CalendarPrefs = { timezone: browserTimezone(), weekStart: 'monday' };
  try {
    const raw = localStorage.getItem(KEY);
    const stored = raw ? (JSON.parse(raw) as Partial<CalendarPrefs>) : {};
    return {
      timezone: typeof stored.timezone === 'string' && stored.timezone ? stored.timezone : defaults.timezone,
      weekStart: weekStarts.includes(stored.weekStart ?? '')
        ? (stored.weekStart as WeekStart)
        : defaults.weekStart,
    };
  } catch {
    return defaults;
  }
}

let snapshot = read();
const listeners = new Set<() => void>();

export function setCalendarPref<K extends keyof CalendarPrefs>(key: K, value: CalendarPrefs[K]) {
  snapshot = { ...snapshot, [key]: value };
  try {
    localStorage.setItem(KEY, JSON.stringify(snapshot));
  } catch {
    // Private mode or a full quota: the value holds for this page load.
  }
  for (const l of listeners) l();
}

/** Forgets what was stored (tests). */
export function resetCalendarPrefs() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing to forget
  }
  snapshot = read();
  for (const l of listeners) l();
}

/** For the Agenda screen: the chosen time zone and first day of the week. */
export function useCalendarPrefs(): CalendarPrefs {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snapshot,
  );
}

const firstDays: Record<WeekStart, number> = { sunday: 0, monday: 1, saturday: 6 };

/** What the agenda screen takes from these settings: its time zone and first day (0 Sunday … 6 Saturday). */
export function useCalendarView(): { zone: string; firstDay: number } {
  const prefs = useCalendarPrefs();
  return { zone: prefs.timezone, firstDay: firstDays[prefs.weekStart] };
}
