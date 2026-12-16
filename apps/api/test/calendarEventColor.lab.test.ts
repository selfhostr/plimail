// An event's own colour (COLOR, RFC 7986) against the lab's Radicale (port 5232) and Postgres, with the real
// CalDAV client and transport: written on create, kept by the server and read back, refused when it is another
// calendar's, read when another client wrote it, removed with null. Each run works in two calendars of its own
// under the lab login u2. The Lab workflow runs it (`pnpm --filter @plimail/api test:db`); without
// PLIMAIL_TEST_DATABASE_URL it is skipped.
import { randomUUID } from 'node:crypto';
import { CALENDAR_COLORS } from '@plimail/contract';
import { encrypt } from '@plimail/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveHostSystem } from '../src/accounts/deps.ts';
import { addUser } from '../src/calendar/testDb.ts';
import { caldavTransport } from '../src/calendar/transport.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../src/testing.ts';

const SERVER = process.env.PLIMAIL_TEST_CARDDAV_URL ?? 'http://127.0.0.1:5232/';
const USER = 'u2';
const PASSWORD = 'test';
const AUTH = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`;
const run = randomUUID().slice(0, 8);
const workUrl = new URL(`/${USER}/color-work-${run}/`, SERVER).href;
const homeUrl = new URL(`/${USER}/color-home-${run}/`, SERVER).href;
const XRW = { 'X-Requested-With': 'Plimail' };
const [BLUE, GREEN, , RED] = CALENDAR_COLORS;
const range = '?from=2099-03-01T00:00:00Z&to=2099-03-08T00:00:00Z';

const url = testDatabaseUrl();

async function mkcalendar(at: string) {
  const made = await fetch(at, {
    method: 'MKCALENDAR',
    headers: { Authorization: AUTH, 'Content-Type': 'application/xml' },
    body: `<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>Color ${run}</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`,
  });
  await made.arrayBuffer();
  if (made.status !== 201) throw new Error(`MKCALENDAR ${at}: ${made.status}, is the lab Radicale up?`);
}

/** The objects of a calendar as Radicale holds them. */
async function onServer(at: string): Promise<string[]> {
  const res = await fetch(at, {
    method: 'REPORT',
    headers: { Authorization: AUTH, Depth: '1', 'Content-Type': 'application/xml' },
    body: '<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"/></c:filter></c:calendar-query>',
  });
  const xml = await res.text();
  return [...xml.matchAll(/BEGIN:VCALENDAR[\s\S]*?END:VCALENDAR/g)].map((m) => m[0].replace(/&#13;/g, ''));
}

describe.skipIf(!url)('event colour against Radicale', () => {
  let t: TestDb;
  let call: (method: string, path: string, body?: unknown) => Response | Promise<Response>;
  let accountId: string;
  let work: string;
  let home: string;

  beforeAll(async () => {
    await mkcalendar(workUrl);
    await mkcalendar(homeUrl);
    t = await createTestDb();
    const deps = createTestDeps();
    deps.db = t.db;
    deps.calendar.transport = caldavTransport(resolveHostSystem, async () => true);
    deps.calendar.privateHosts.allowed = true;
    const userId = await addUser(t.db);
    deps.users.add(userId);
    const cookie = await loginCookie(deps, { userId });
    const { app } = createTestApp(deps);
    call = (method, path, body) =>
      app.request(path, {
        method,
        headers: {
          cookie,
          ...(method === 'GET' ? {} : XRW),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const account = await t.db
      .insertInto('caldav_accounts')
      .values({
        user_id: userId,
        name: 'Lab',
        server_url: SERVER,
        username: USER,
        password: encrypt(PASSWORD, deps.calendar.encryptionKey) as string,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    accountId = account.id;
    const calendar = async (at: string, color: string) =>
      (
        await t.db
          .insertInto('calendars')
          .values({
            account_id: accountId,
            user_id: userId,
            url: at,
            name: `Color ${run}`,
            color,
            read_only: false,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    work = await calendar(workUrl, BLUE as string);
    home = await calendar(homeUrl, GREEN as string);
  });

  afterAll(async () => {
    for (const at of [workUrl, homeUrl]) {
      await fetch(at, { method: 'DELETE', headers: { Authorization: AUTH } })
        .then((r) => r.arrayBuffer())
        .catch(() => {});
    }
    await t?.close();
  });

  it('writes COLOR, reads it back from the server, refuses another calendar colour and removes it', async () => {
    const list = await jsonOf(await call('GET', '/api/calendar/calendars'));
    const workCal = list.find((c: { id: string }) => c.id === work);
    expect(workCal.eventColors).not.toContain(GREEN);
    expect(workCal.eventColors).toContain(RED);

    const refused = await call('POST', '/api/calendar/events', {
      calendarId: work,
      summary: 'Refused',
      start: '2099-03-02T09:00:00.000Z',
      end: '2099-03-02T10:00:00.000Z',
      color: GREEN,
    });
    expect(refused.status).toBe(400);
    expect(await jsonOf(refused)).toMatchObject({ code: 'color_unavailable' });

    const res = await call('POST', '/api/calendar/events', {
      calendarId: work,
      summary: `Colored ${run}`,
      start: '2099-03-02T09:00:00.000Z',
      end: '2099-03-02T10:00:00.000Z',
      color: RED,
    });
    expect(res.status).toBe(200);
    const { eventId } = await jsonOf(res);
    const [stored] = await onServer(workUrl);
    expect(stored).toContain('COLOR:tomato');
    expect(await onServer(workUrl)).toHaveLength(1);
    // Found by its title: a move to another calendar gives the event a new id.
    const read = async () =>
      (await jsonOf(await call('GET', `/api/calendar/events${range}`))).events.find(
        (e: { summary: string }) => e.summary === `Colored ${run}`,
      );
    expect(await read()).toMatchObject({ eventId, color: RED });

    // Moved to Home with Work's colour: refused; with Home's own: written there.
    const moveBlue = await call('PATCH', `/api/calendar/events/${eventId}`, {
      calendarId: home,
      color: BLUE,
    });
    expect(moveBlue.status).toBe(400);
    const moved = await call('PATCH', `/api/calendar/events/${eventId}`, { calendarId: home, color: GREEN });
    expect(moved.status).toBe(200);
    expect((await onServer(homeUrl))[0]).toContain('COLOR:mediumseagreen');
    expect(await read()).toMatchObject({ calendarId: home, color: GREEN });

    const cleared = await call('PATCH', `/api/calendar/events/${(await read()).eventId}`, { color: null });
    expect(cleared.status).toBe(200);
    expect((await onServer(homeUrl))[0]).not.toContain('COLOR');
    expect(await read()).toMatchObject({ color: null });
  });

  it('reads the COLOR another client wrote, after a sync', async () => {
    const uid = `other-${run}`;
    const put = await fetch(new URL(`${uid}.ics`, workUrl), {
      method: 'PUT',
      headers: { Authorization: AUTH, 'Content-Type': 'text/calendar' },
      body: [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//lab//other//EN',
        'BEGIN:VEVENT',
        `UID:${uid}`,
        'DTSTAMP:20990101T000000Z',
        'SUMMARY:Other client',
        'COLOR:olive',
        'DTSTART:20990303T090000Z',
        'DTEND:20990303T100000Z',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    });
    await put.arrayBuffer();
    expect(put.status).toBe(201);
    const sync = await call('POST', `/api/calendar/accounts/${accountId}/sync`);
    expect((await jsonOf(sync)).ok).toBe(true);
    const { events } = await jsonOf(await call('GET', `/api/calendar/events${range}`));
    expect(events.find((e: { summary: string }) => e.summary === 'Other client')).toMatchObject({
      color: '#808000',
    });
  });
});
