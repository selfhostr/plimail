// Shared setup of the calendar route tests: a user with a session, a PGlite database, a fake CalDAV
// server behind the injected transport, and helpers to seed accounts, calendars and events.
import { encrypt } from '@plimail/core';
import type { Hono } from 'hono';
import type { AppEnv } from '../env.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { type FakeCaldav, type FakeCaldavOptions, fakeCaldav } from './fakeCaldav.ts';
import { calendarRuntime } from './runtime.ts';
import { upsertEvent } from './store.ts';
import { addUser, createPgliteDb, type PgliteDb } from './testDb.ts';

export const XRW = { 'X-Requested-With': 'Plimail' };

export type Kit = Awaited<ReturnType<typeof createKit>>;

export async function createKit(davOptions: FakeCaldavOptions = {}) {
  const pg: PgliteDb = await createPgliteDb();
  const deps: TestDeps = createTestDeps();
  deps.db = pg.db;
  const userId = await addUser(pg.db, 'ann');
  deps.users.add(userId);
  const cookie = await loginCookie(deps, { userId });
  const { app } = createTestApp(deps);
  const dav: FakeCaldav = fakeCaldav(davOptions);
  deps.calendar.dav.handler = dav.handler;
  const key = deps.calendar.encryptionKey;

  /** A request as the signed-in user. */
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: {
        cookie,
        ...(method === 'GET' ? {} : XRW),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  /** A CalDAV account row (password `pw`) with one calendar on the fake server and in the database. */
  async function seedCalendar(
    opts: { name?: string; readOnly?: boolean; accountId?: string; username?: string } = {},
  ) {
    const name = opts.name ?? 'Work';
    const serverUrl = `${dav.origin}${dav.home}`;
    let accountId = opts.accountId;
    if (!accountId) {
      const acc = await pg.db
        .insertInto('caldav_accounts')
        .values({
          user_id: userId,
          name: 'Account',
          server_url: serverUrl,
          username: opts.username ?? 'ann@example.org',
          password: encrypt('pw', key) as string,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      accountId = acc.id;
    }
    const url = dav.addCalendar(name);
    const cal = await pg.db
      .insertInto('calendars')
      .values({ account_id: accountId, user_id: userId, url, name, read_only: opts.readOnly ?? false })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { accountId, calendarId: cal.id, url };
  }

  /** An object on the fake server and the matching local row (as after a sync). */
  async function seedEvent(cal: { calendarId: string; url: string }, name: string, ical: string) {
    const href = dav.seed(cal.url, name, ical);
    const etag = dav.events.get(new URL(href).pathname)?.etag ?? null;
    const id = await upsertEvent(pg.db, { calendarId: cal.calendarId, userId, href, etag, ical });
    return { eventId: id, href };
  }

  return {
    pg,
    deps,
    app: app as Hono<AppEnv>,
    userId,
    cookie,
    dav,
    call,
    seedCalendar,
    seedEvent,
    runtime: () => calendarRuntime(deps),
    close: () => pg.close(),
  };
}

export type IcsOptions = {
  uid: string;
  summary?: string;
  start?: string;
  end?: string;
  sentBy?: string;
  organizer?: string;
  attendees?: { email: string; partstat?: string }[];
  extra?: string[];
  method?: string;
  sequence?: number;
};

/** A one-event iCalendar object, UTC times, CRLF line ends. */
export function ics(o: IcsOptions): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//test//EN',
    ...(o.method ? [`METHOD:${o.method}`] : []),
    'BEGIN:VEVENT',
    `UID:${o.uid}`,
    'DTSTAMP:20990101T000000Z',
    `SEQUENCE:${o.sequence ?? 0}`,
    `SUMMARY:${o.summary ?? 'Standup'}`,
    `DTSTART:${o.start ?? '20990301T090000Z'}`,
    `DTEND:${o.end ?? '20990301T100000Z'}`,
    ...(o.organizer
      ? [`ORGANIZER;CN=Org${o.sentBy ? `;SENT-BY="mailto:${o.sentBy}"` : ''}:mailto:${o.organizer}`]
      : []),
    ...(o.attendees ?? []).map(
      (a) => `ATTENDEE;PARTSTAT=${a.partstat ?? 'NEEDS-ACTION'};RSVP=TRUE:mailto:${a.email}`,
    ),
    ...(o.extra ?? []),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.join('\r\n')}\r\n`;
}
