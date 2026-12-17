// What the reminders of a user are computed with, by `calendar.dueReminders` and the reminder pusher alike
// (specs/api/calendar.md#reminder-push): the default reminder of Réglages › Agenda and the user's time zone.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { eventReminderMinutesOf, isTimeZoneName } from '../auth/preferences.ts';

const DAY_MS = 86_400_000;

export type ReminderSettings = {
  /** `eventReminderMinutes`: 60 when never set, 0 when off. */
  defaultMinutes: number;
  /**
   * The zone floating times and all-day events are read in: `calendarTimezone`, else the zone the web saved with
   * the quiet hours (the browser's), else null (UTC).
   */
  zone: string | null;
};

export function reminderSettingsOf(prefs: unknown): ReminderSettings {
  const p = (prefs && typeof prefs === 'object' ? prefs : {}) as Record<string, unknown>;
  const quiet =
    p.quietHours && typeof p.quietHours === 'object' ? (p.quietHours as { timezone?: unknown }) : {};
  const zone = [p.calendarTimezone, quiet.timezone].find(isTimeZoneName) ?? null;
  return { defaultMinutes: eventReminderMinutesOf(p.eventReminderMinutes), zone };
}

export async function reminderSettings(db: Database, userId: string): Promise<ReminderSettings> {
  const { rows } = await sql<{ preferences: unknown }>`
    SELECT preferences FROM users WHERE id = ${userId}`.execute(db);
  return reminderSettingsOf(rows[0]?.preferences);
}

/**
 * How far before its start an event without VALARM can ring with a default of `minutes`: the minutes, plus a day
 * for an all-day event (it rings at 9:00 of a day, in a zone up to 14 h from UTC).
 */
export const defaultReach = (minutes: number): number => (minutes > 0 ? minutes * 60_000 + DAY_MS : 0);
