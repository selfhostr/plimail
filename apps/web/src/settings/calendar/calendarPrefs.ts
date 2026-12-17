// The time zone and the first day of the week of the calendar: the `calendarTimezone` and `weekStart` keys of
// the user's preferences (contract `Preferences`). Absent keys read as the browser's zone and Monday.
import { DEFAULT_EVENT_REMINDER_MINUTES, EVENT_REMINDER_MINUTES } from '@plimail/contract';
import { usePatchPreferences, usePreferencesQuery } from '../prefs.ts';

export type WeekStart = 'monday' | 'sunday' | 'saturday';
/** Whole hours of the day in the calendar's zone; Saturday and Sunday are never worked. */
export type WorkingHours = { start: number; end: number };
export const DEFAULT_WORKING_HOURS: WorkingHours = { start: 8, end: 18 };

/** The preference as stored, or the default when it is absent or out of range (the server checks it too). */
export function workingHoursOf(value: { start?: unknown; end?: unknown } | undefined): WorkingHours {
  const { start, end } = value ?? {};
  if (!Number.isInteger(start) || !Number.isInteger(end)) return DEFAULT_WORKING_HOURS;
  const [s, e] = [start as number, end as number];
  return s >= 0 && e <= 24 && s < e ? { start: s, end: e } : DEFAULT_WORKING_HOURS;
}

export type CalendarPrefs = {
  workingHours: WorkingHours;
  timezone: string;
  weekStart: WeekStart;
  defaultCalendarId: string;
  tasksEnabled: boolean;
  upcomingEnabled: boolean;
  upcomingCalendarId: string;
  /** Minutes before every event (`eventReminderMinutes`), 0 off; the server answers 60 when never set. */
  eventReminderMinutes: number;
};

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
  return {
    timezone: p?.calendarTimezone || browserTimezone(),
    weekStart: p?.weekStart ?? 'monday',
    workingHours: workingHoursOf(p?.workingHours),
    defaultCalendarId: p?.defaultCalendarId ?? '',
    tasksEnabled: p?.tasksEnabled === true,
    upcomingEnabled: p?.upcomingEnabled !== false,
    upcomingCalendarId: p?.upcomingCalendarId ?? '',
    eventReminderMinutes: (EVENT_REMINDER_MINUTES as readonly number[]).includes(
      p?.eventReminderMinutes ?? -1,
    )
      ? (p?.eventReminderMinutes as number)
      : DEFAULT_EVENT_REMINDER_MINUTES,
  };
}

/** Writes one of the two settings: the cache changes at once and goes back if the server refuses. */
export function useSetCalendarPref() {
  const patch = usePatchPreferences();
  return {
    error: patch.isError,
    setTimezone: (calendarTimezone: string) => patch.mutate({ calendarTimezone }),
    setUpcoming: (upcomingEnabled: boolean) => patch.mutate({ upcomingEnabled }),
    setUpcomingCalendar: (upcomingCalendarId: string) => patch.mutate({ upcomingCalendarId }),
    setTasks: (tasksEnabled: boolean) => patch.mutate({ tasksEnabled }),
    setWeekStart: (weekStart: WeekStart) => patch.mutate({ weekStart }),
    setWorkingHours: (workingHours: WorkingHours) => patch.mutate({ workingHours }),
    setEventReminder: (eventReminderMinutes: number) => patch.mutate({ eventReminderMinutes }),
    /** An empty id goes back to « the last calendar used ». */
    setDefaultCalendar: (defaultCalendarId: string) => patch.mutate({ defaultCalendarId }),
  };
}

const firstDays: Record<WeekStart, number> = { sunday: 0, monday: 1, saturday: 6 };

/** What the agenda screen takes from these settings: its time zone and first day (0 Sunday … 6 Saturday). */
export function useCalendarView(): { zone: string; firstDay: number } {
  const prefs = useCalendarPrefs();
  return { zone: prefs.timezone, firstDay: firstDays[prefs.weekStart] };
}

const LAST_KEY = 'plimail.lastCalendar';

/** The calendar the last event was created in, on this browser: where a new event goes when no default is set. */
export function lastCalendarId(): string {
  try {
    return localStorage.getItem(LAST_KEY) ?? '';
  } catch {
    return '';
  }
}

export function rememberCalendar(id: string): void {
  try {
    localStorage.setItem(LAST_KEY, id);
  } catch {
    // Storage off: the next event falls back to the first visible calendar.
  }
}

/**
 * The calendar a new event starts in: the default of Réglages > Agenda, else the last one used, else the first
 * visible one that can be written to. A choice that is gone or read-only is skipped.
 */
export function pickCalendar<C extends { id: string; visible: boolean }>(
  writable: readonly C[],
  defaultId: string,
  lastId: string,
): string {
  for (const id of [defaultId, lastId]) {
    if (id && writable.some((c) => c.id === id)) return id;
  }
  return (writable.find((c) => c.visible) ?? writable[0])?.id ?? '';
}
