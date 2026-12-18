// Reminders switched off per calendar and per CalDAV account (migration 0080). Opt-out: no row, the reminders
// ring. A row is written only for a calendar or account of the user, and `ON CONFLICT DO NOTHING` / a plain
// DELETE make the switch idempotent.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

/** SQL that keeps only the events whose calendar and account have their reminders on, `c` being `calendars`. */
export const remindersOnSql = sql`
  NOT EXISTS (SELECT 1 FROM calendar_reminder_mutes m WHERE m.calendar_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM caldav_account_reminder_mutes m WHERE m.account_id = c.account_id)`;

export async function setCalendarReminders(
  db: Database,
  userId: string,
  calendarId: string,
  on: boolean,
): Promise<void> {
  if (on) {
    await sql`DELETE FROM calendar_reminder_mutes WHERE calendar_id = ${calendarId} AND user_id = ${userId}`.execute(
      db,
    );
    return;
  }
  await sql`
    INSERT INTO calendar_reminder_mutes (calendar_id, user_id)
    SELECT id, user_id FROM calendars WHERE id = ${calendarId} AND user_id = ${userId}
    ON CONFLICT DO NOTHING`.execute(db);
}

export async function setAccountReminders(
  db: Database,
  userId: string,
  accountId: string,
  on: boolean,
): Promise<void> {
  if (on) {
    await sql`DELETE FROM caldav_account_reminder_mutes WHERE account_id = ${accountId} AND user_id = ${userId}`.execute(
      db,
    );
    return;
  }
  await sql`
    INSERT INTO caldav_account_reminder_mutes (account_id, user_id)
    SELECT id, user_id FROM caldav_accounts WHERE id = ${accountId} AND user_id = ${userId}
    ON CONFLICT DO NOTHING`.execute(db);
}
