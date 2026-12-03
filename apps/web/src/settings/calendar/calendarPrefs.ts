// The time zone and the first day of the week of the calendar: the `calendarTimezone` and `weekStart` keys of
// the user's preferences (contract `Preferences`). Absent keys read as the browser's zone and Monday.
import { usePatchPreferences, usePreferencesQuery } from '../prefs.ts';

export type WeekStart = 'monday' | 'sunday' | 'saturday';
export type CalendarPrefs = { timezone: string; weekStart: WeekStart };

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** For the Agenda screen and its settings: the chosen time zone and first day of the week. */
export function useCalendarPrefs(): CalendarPrefs {
  const p = usePreferencesQuery().data;
  return { timezone: p?.calendarTimezone || browserTimezone(), weekStart: p?.weekStart ?? 'monday' };
}

/** Writes one of the two settings: the cache changes at once and goes back if the server refuses. */
export function useSetCalendarPref() {
  const patch = usePatchPreferences();
  return {
    error: patch.isError,
    setTimezone: (calendarTimezone: string) => patch.mutate({ calendarTimezone }),
    setWeekStart: (weekStart: WeekStart) => patch.mutate({ weekStart }),
  };
}

const firstDays: Record<WeekStart, number> = { sunday: 0, monday: 1, saturday: 6 };

/** What the agenda screen takes from these settings: its time zone and first day (0 Sunday … 6 Saturday). */
export function useCalendarView(): { zone: string; firstDay: number } {
  const prefs = useCalendarPrefs();
  return { zone: prefs.timezone, firstDay: firstDays[prefs.weekStart] };
}
