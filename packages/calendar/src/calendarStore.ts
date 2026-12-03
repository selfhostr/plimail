// Kysely implementations of the stores the sync and the invitations work through, on the current
// Postgres schema (no migration). Rewritten from the raw SQL of the old caldavSync.js and
// calendarInvites.js (written by laupernoe), same statements and guards.

import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { CalendarRow, CalendarSyncStore, StoredEvent } from './caldavSync.ts';
import type { InviteStore, OwnAddress } from './calendarInvites.ts';

export function kyselySyncStore(db: Database): CalendarSyncStore {
  return {
    async now() {
      const { rows } = await sql<{ now: Date }>`SELECT now() AS now`.execute(db);
      return new Date(rows[0]?.now ?? Date.now());
    },

    async account(accountId) {
      const row = await db
        .selectFrom('caldav_accounts')
        .select(['id', 'user_id', 'server_url', 'username', 'password'])
        .where('id', '=', accountId)
        .executeTakeFirst();
      return row ?? null;
    },

    calendarsOf(accountId) {
      return db
        .selectFrom('calendars')
        .select(['id', 'url', 'name', 'display_name'])
        .where('account_id', '=', accountId)
        .execute();
    },

    async upsertCalendar(account, url, remote) {
      return db
        .insertInto('calendars')
        .values({
          account_id: account.id,
          user_id: account.user_id,
          url,
          name: remote.name,
          server_color: remote.color,
          read_only: remote.readOnly,
        })
        .onConflict((oc) =>
          oc.columns(['account_id', 'url']).doUpdateSet((eb) => ({
            name: eb.ref('excluded.name'),
            server_color: eb.ref('excluded.server_color'),
            read_only: eb.ref('excluded.read_only'),
          })),
        )
        .returning(['id', 'user_id', 'url', 'name', 'display_name', 'ctag', 'ignored'])
        .executeTakeFirstOrThrow() as Promise<CalendarRow>;
    },

    eventVersions(calendarId) {
      return db
        .selectFrom('calendar_events')
        .select(['href', 'etag'])
        .where('calendar_id', '=', calendarId)
        .execute();
    },

    async deleteEvents(calendarId, hrefs, startedAt) {
      await db
        .deleteFrom('calendar_events')
        .where('calendar_id', '=', calendarId)
        .where('href', 'in', hrefs)
        .where('updated_at', '<', startedAt)
        .execute();
    },

    // Nothing is written into a calendar ignored meanwhile: ignoring it deletes its events, and the
    // share lock makes this insert either finish before that or see the calendar as ignored.
    async upsertEvents(calendar: CalendarRow, events: StoredEvent[], startedAt: Date) {
      if (events.length === 0) return;
      await sql`
        INSERT INTO calendar_events (calendar_id, user_id, href, etag, uid, ical, range_start, range_end)
        SELECT c.id, ${calendar.user_id}::uuid, v.href, v.etag, v.uid, v.ical, v.range_start, v.range_end
        FROM calendars c
        CROSS JOIN unnest(
          ${events.map((e) => e.href)}::text[],
          ${events.map((e) => e.etag)}::text[],
          ${events.map((e) => e.uid)}::text[],
          ${events.map((e) => e.ical)}::text[],
          ${events.map((e) => e.rangeStart.toISOString())}::timestamptz[],
          ${events.map((e) => e.rangeEnd?.toISOString() ?? null)}::timestamptz[]
        ) AS v(href, etag, uid, ical, range_start, range_end)
        WHERE c.id = ${calendar.id}::uuid AND c.ignored = false
        FOR SHARE OF c
        ON CONFLICT (calendar_id, href) DO UPDATE SET
          etag = excluded.etag, uid = excluded.uid, ical = excluded.ical,
          range_start = excluded.range_start, range_end = excluded.range_end, updated_at = now()
        WHERE calendar_events.updated_at < ${startedAt}`.execute(db);
    },

    async setCtag(calendarId, ctag) {
      await db
        .updateTable('calendars')
        .set({ ctag })
        .where('id', '=', calendarId)
        .where('ignored', '=', false)
        .execute();
    },

    async deleteCalendars(accountId, ids) {
      await db.deleteFrom('calendars').where('account_id', '=', accountId).where('id', 'in', ids).execute();
    },

    async finishSync(accountId, error) {
      await db
        .updateTable('caldav_accounts')
        .set({ last_sync_at: sql`now()`, last_error: error })
        .where('id', '=', accountId)
        .execute();
    },

    async dueAccounts() {
      const rows = await db
        .selectFrom('caldav_accounts')
        .select('id')
        .where((eb) =>
          eb.or([
            eb('last_sync_at', 'is', null),
            eb('last_sync_at', '<', sql<Date>`now() - make_interval(mins => interval_min)`),
          ]),
        )
        .orderBy(sql`last_sync_at NULLS FIRST`)
        .execute();
      return rows.map((r) => r.id);
    },
  };
}

export function kyselyInviteStore(db: Database): InviteStore {
  return {
    async ownAddresses(userId) {
      const accounts = db
        .selectFrom('email_accounts as m')
        .select([
          'm.id as account_id',
          sql<string>`lower(m.email_address)`.as('email'),
          sql<string | null>`coalesce(m.sender_name, m.name)`.as('name'),
          sql<string | null>`NULL::uuid`.as('alias_id'),
        ])
        .where('m.user_id', '=', userId)
        .where('m.enabled', '=', true);
      const aliases = db
        .selectFrom('account_aliases as a')
        .innerJoin('email_accounts as m', 'm.id', 'a.account_id')
        .select([
          'm.id as account_id',
          sql<string>`lower(a.email)`.as('email'),
          sql<string | null>`a.name`.as('name'),
          sql<string | null>`a.id`.as('alias_id'),
        ])
        .where('m.user_id', '=', userId)
        .where('m.enabled', '=', true);
      const rows: OwnAddress[] = await accounts.unionAll(aliases).execute();
      return rows.filter((row) => row.email);
    },

    caldavIdentities(userId) {
      return db
        .selectFrom('caldav_accounts')
        .select([sql<string>`lower(username)`.as('username'), 'calendar_addresses'])
        .where('user_id', '=', userId)
        .execute();
    },

    async setCalendarAddresses(accountId, addresses) {
      await db
        .updateTable('caldav_accounts')
        .set({ calendar_addresses: addresses })
        .where('id', '=', accountId)
        .where(sql<boolean>`calendar_addresses IS DISTINCT FROM ${addresses}::text[]`)
        .execute();
    },
  };
}
