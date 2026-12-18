// The queries behind the calendar routes (Kysely, current schema). Every one is scoped by `user_id`:
// an id that is not the user's reads as absent.
import { resourceInfo } from '@plimail/calendar';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { findSubscription, findSubscriptionEvent } from './subscriptions.ts';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const FALLBACK_COLOR = '#6366f1';

export type AccountRow = {
  id: string;
  name: string;
  server_url: string;
  username: string;
  password: string;
  interval_min: number;
  last_sync_at: Date | null;
  last_error: string | null;
  created_at: Date;
  calendar_count: number;
  event_count: number;
  reminders?: boolean;
};

export function publicAccount(a: AccountRow) {
  return {
    id: a.id,
    name: a.name,
    serverUrl: a.server_url,
    username: a.username,
    intervalMin: a.interval_min,
    lastSyncAt: a.last_sync_at ? new Date(a.last_sync_at).toISOString() : null,
    lastError: a.last_error,
    calendarCount: a.calendar_count ?? 0,
    eventCount: a.event_count ?? 0,
    reminders: a.reminders ?? true,
  };
}

function accountsQuery(db: Database) {
  return db
    .selectFrom('caldav_accounts as a')
    .select([
      'a.id',
      'a.name',
      'a.server_url',
      'a.username',
      'a.password',
      'a.interval_min',
      'a.last_sync_at',
      'a.last_error',
      'a.created_at',
      sql<number>`(SELECT COUNT(*)::int FROM calendars c WHERE c.account_id = a.id)`.as('calendar_count'),
      sql<number>`(SELECT COUNT(*)::int FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id WHERE c.account_id = a.id)`.as(
        'event_count',
      ),
      sql<boolean>`NOT EXISTS (SELECT 1 FROM caldav_account_reminder_mutes m WHERE m.account_id = a.id)`.as(
        'reminders',
      ),
    ]);
}

export function listAccounts(db: Database, userId: string): Promise<AccountRow[]> {
  return accountsQuery(db).where('a.user_id', '=', userId).orderBy('a.created_at').execute();
}

export async function loadAccount(db: Database, userId: string, id: string): Promise<AccountRow | null> {
  return (
    (await accountsQuery(db).where('a.id', '=', id).where('a.user_id', '=', userId).executeTakeFirst()) ??
    null
  );
}

/** Adds an account, or updates the password and name of the same server and login (and clears the error). */
export async function saveAccount(
  db: Database,
  userId: string,
  v: { name: string; serverUrl: string; username: string; encryptedPassword: string; intervalMin: number },
): Promise<string> {
  const row = await db
    .insertInto('caldav_accounts')
    .values({
      user_id: userId,
      name: v.name,
      server_url: v.serverUrl,
      username: v.username,
      password: v.encryptedPassword,
      interval_min: v.intervalMin,
    })
    .onConflict((oc) =>
      oc.columns(['user_id', 'server_url', 'username']).doUpdateSet((eb) => ({
        password: eb.ref('excluded.password'),
        name: eb.ref('excluded.name'),
        last_error: null,
      })),
    )
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

export type OwnedMailAccount = {
  email_address: string;
  imap_host: string | null;
  smtp_host: string | null;
  auth_user: string | null;
  auth_pass: string | null;
  oauth_provider: string | null;
};

export async function findOwnedMailAccount(
  db: Database,
  userId: string,
  id: string,
): Promise<OwnedMailAccount | null> {
  if (!UUID_RE.test(id)) return null;
  return (
    (await db
      .selectFrom('email_accounts')
      .select(['email_address', 'imap_host', 'smtp_host', 'auth_user', 'auth_pass', 'oauth_provider'])
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .executeTakeFirst()) ?? null
  );
}

export async function listMailAccounts(db: Database, userId: string) {
  return db
    .selectFrom('email_accounts as m')
    .select([
      'm.id',
      'm.email_address',
      'm.imap_host',
      'm.auth_user',
      sql<boolean>`EXISTS (SELECT 1 FROM caldav_accounts c
        WHERE c.user_id = m.user_id AND c.username = m.auth_user
          AND c.server_url IN ('https://' || m.imap_host || '/', 'https://' || m.smtp_host || '/'))`.as(
        'connected',
      ),
    ])
    .where('m.user_id', '=', userId)
    .where('m.enabled', '=', true)
    .where('m.protocol', '=', 'imap')
    .where('m.auth_pass', 'is not', null)
    .where('m.oauth_provider', 'is', null)
    .orderBy('m.sort_order')
    .orderBy('m.email_address')
    .execute();
}

export type CalendarListRow = {
  id: string;
  account_id: string;
  account_name: string;
  name: string;
  display_name: string | null;
  server_color: string | null;
  color: string | null;
  ignored: boolean;
  visible: boolean;
  read_only: boolean;
  /** False when the calendar's reminders are switched off (`calendar_reminder_mutes`). */
  reminders?: boolean;
  /** False when the reminders of its whole CalDAV account are switched off. */
  account_reminders?: boolean;
};

export function publicCalendar(c: CalendarListRow) {
  return {
    id: c.id,
    accountId: c.account_id,
    accountName: c.account_name,
    name: c.display_name || c.name,
    serverName: c.name,
    displayName: c.display_name || null,
    ignored: Boolean(c.ignored),
    color: c.color || c.server_color || FALLBACK_COLOR,
    visible: c.visible,
    readOnly: c.read_only,
    // Only a calendar of the user's own CalDAV accounts has the switches (a shared or subscribed one has none).
    ...(c.reminders === undefined
      ? {}
      : { reminders: c.reminders, accountReminders: c.account_reminders ?? true }),
  };
}

function calendarsQuery(db: Database) {
  return db
    .selectFrom('calendars as c')
    .innerJoin('caldav_accounts as a', 'a.id', 'c.account_id')
    .select([
      'c.id',
      'c.account_id',
      'a.name as account_name',
      'c.name',
      'c.display_name',
      'c.server_color',
      'c.color',
      'c.ignored',
      'c.visible',
      'c.read_only',
      sql<boolean>`NOT EXISTS (SELECT 1 FROM calendar_reminder_mutes m WHERE m.calendar_id = c.id)`.as(
        'reminders',
      ),
      sql<boolean>`NOT EXISTS (SELECT 1 FROM caldav_account_reminder_mutes m WHERE m.account_id = c.account_id)`.as(
        'account_reminders',
      ),
    ]);
}

export function listCalendars(db: Database, userId: string, all: boolean): Promise<CalendarListRow[]> {
  let q = calendarsQuery(db).where('c.user_id', '=', userId);
  if (!all) q = q.where('c.ignored', '=', false);
  return q.orderBy('a.created_at').orderBy(sql`COALESCE(c.display_name, c.name)`).execute();
}

export async function loadCalendarRow(db: Database, id: string): Promise<CalendarListRow> {
  return calendarsQuery(db).where('c.id', '=', id).executeTakeFirstOrThrow();
}

export type CalendarForWrite = {
  id: string;
  user_id: string;
  account_id: string;
  url: string;
  read_only: boolean;
  server_url: string;
  username: string;
  password: string;
  /** A calendar subscribed to by URL (subscriptions.ts): read-only, no server to write to. */
  subscription?: true;
};

/** What a subscribed calendar is to the write paths: read-only, with no CalDAV server or login. */
const NO_SERVER = {
  url: '',
  server_url: '',
  username: '',
  password: '',
  read_only: true,
  subscription: true,
} as const;

/**
 * A calendar of the user that is not ignored, with its account's login. A subscribed calendar is one too, read-only
 * and without a server: every write route refuses it with `read_only` before it would reach a server.
 */
export async function loadCalendar(
  db: Database,
  userId: string,
  calendarId: string | null | undefined,
): Promise<CalendarForWrite | null> {
  if (!UUID_RE.test(calendarId || '')) return null;
  const subscribed = async () => {
    const sub = await findSubscription(db, userId, calendarId as string);
    return sub ? { id: sub.id, user_id: sub.user_id, account_id: sub.id, ...NO_SERVER } : null;
  };
  return (
    (await db
      .selectFrom('calendars as c')
      .innerJoin('caldav_accounts as a', 'a.id', 'c.account_id')
      .select([
        'c.id',
        'c.user_id',
        'c.account_id',
        'c.url',
        'c.read_only',
        'a.server_url',
        'a.username',
        'a.password',
      ])
      .where('c.id', '=', calendarId as string)
      .where('c.user_id', '=', userId)
      .where('c.ignored', '=', false)
      .executeTakeFirst()) ?? (await subscribed())
  );
}

export type EventForWrite = {
  id: string;
  calendar_id: string;
  user_id: string;
  href: string;
  etag: string | null;
  uid: string | null;
  ical: string;
  read_only: boolean;
  account_id: string;
  calendar_url: string;
  server_url: string;
  username: string;
  password: string;
  /** An event of a calendar subscribed to by URL: read-only, see `loadCalendar`. */
  subscription?: true;
};

/** An event of the user, with its calendar's account login; an event of a subscription is read-only. */
export async function loadEvent(
  db: Database,
  userId: string,
  eventId: string,
): Promise<EventForWrite | null> {
  if (!UUID_RE.test(eventId)) return null;
  const subscribed = async () => {
    const e = await findSubscriptionEvent(db, userId, eventId);
    if (!e) return null;
    const { url, ...rest } = NO_SERVER;
    return {
      id: e.id,
      calendar_id: e.subscription_id,
      user_id: e.user_id,
      href: '',
      etag: null,
      uid: e.uid,
      ical: e.ical,
      account_id: e.subscription_id,
      calendar_url: url,
      ...rest,
    };
  };
  return (
    (await db
      .selectFrom('calendar_events as e')
      .innerJoin('calendars as c', 'c.id', 'e.calendar_id')
      .innerJoin('caldav_accounts as a', 'a.id', 'c.account_id')
      .select([
        'e.id',
        'e.calendar_id',
        'e.user_id',
        'e.href',
        'e.etag',
        'e.uid',
        'e.ical',
        'c.read_only',
        'c.account_id',
        'c.url as calendar_url',
        'a.server_url',
        'a.username',
        'a.password',
      ])
      .where('e.id', '=', eventId)
      .where('e.user_id', '=', userId)
      .executeTakeFirst()) ?? (await subscribed())
  );
}

/** Writes what the server now holds for a resource; returns the row id. */
export async function upsertEvent(
  db: Database,
  v: { calendarId: string; userId: string; href: string; etag: string | null; ical: string },
): Promise<string> {
  const info = resourceInfo(v.ical);
  if (!info) throw new Error('The event could not be read back');
  const row = await db
    .insertInto('calendar_events')
    .values({
      calendar_id: v.calendarId,
      user_id: v.userId,
      href: v.href,
      etag: v.etag,
      uid: info.uid,
      ical: v.ical,
      range_start: info.rangeStart,
      range_end: info.rangeEnd,
    })
    .onConflict((oc) =>
      oc.columns(['calendar_id', 'href']).doUpdateSet((eb) => ({
        etag: eb.ref('excluded.etag'),
        uid: eb.ref('excluded.uid'),
        ical: eb.ref('excluded.ical'),
        range_start: eb.ref('excluded.range_start'),
        range_end: eb.ref('excluded.range_end'),
        updated_at: sql`now()`,
      })),
    )
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}
