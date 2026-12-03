// calendar.importIcs and calendar.exportIcs against the lab's Radicale (port 5232) and Postgres, with the real
// CalDAV client and transport: import a file, export the calendar, and import the export again (every event a
// duplicate). Each run works in a calendar of its own under the lab login u2. The Lab workflow runs it
// (`pnpm --filter @plimail/api test:db`); without PLIMAIL_TEST_DATABASE_URL it is skipped.
import { randomUUID } from 'node:crypto';
import { encrypt } from '@plimail/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveHostSystem } from '../src/accounts/deps.ts';
import { addUser } from '../src/calendar/testDb.ts';
import { caldavTransport } from '../src/calendar/transport.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../src/testing.ts';

const SERVER = process.env.PLIMAIL_TEST_CARDDAV_URL ?? 'http://127.0.0.1:5232/';
// The lab Radicale listens on loopback, which production never reaches (privateTargets.ts).
const LAB_TARGETS = { allowLoopback: true, portAllowed: () => true };
const USER = 'u2';
const PASSWORD = 'test';
const AUTH = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`;
const run = randomUUID().slice(0, 8);
const calendarUrl = new URL(`/${USER}/ics-${run}/`, SERVER).href;
const XRW = { 'X-Requested-With': 'Plimail' };

const url = testDatabaseUrl();

const FILE = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//lab//ics//EN',
  'METHOD:PUBLISH',
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Zurich',
  'BEGIN:STANDARD',
  'DTSTART:19701025T030000',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:19700329T020000',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  `UID:series-${run}`,
  'DTSTAMP:20260101T000000Z',
  'SUMMARY:Standup',
  'DTSTART;TZID=Europe/Zurich:20261102T090000',
  'DTEND;TZID=Europe/Zurich:20261102T093000',
  'RRULE:FREQ=DAILY;COUNT=5',
  'EXDATE;TZID=Europe/Zurich:20261104T090000',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'DESCRIPTION:Standup',
  'TRIGGER:-PT10M',
  'END:VALARM',
  'END:VEVENT',
  'BEGIN:VEVENT',
  `UID:series-${run}`,
  'DTSTAMP:20260101T000000Z',
  'RECURRENCE-ID;TZID=Europe/Zurich:20261103T090000',
  'SUMMARY:Standup (late)',
  'DTSTART;TZID=Europe/Zurich:20261103T100000',
  'DTEND;TZID=Europe/Zurich:20261103T103000',
  'END:VEVENT',
  'BEGIN:VEVENT',
  `UID:day-${run}`,
  'DTSTAMP:20260101T000000Z',
  'SUMMARY:Holiday',
  'DTSTART;VALUE=DATE:20261105',
  'DTEND;VALUE=DATE:20261106',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');

describe.skipIf(!url)('calendar .ics import and export against Radicale', () => {
  let t: TestDb;
  let call: (method: string, path: string, body?: unknown) => Response | Promise<Response>;
  let calendarId: string;

  beforeAll(async () => {
    const made = await fetch(calendarUrl, {
      method: 'MKCALENDAR',
      headers: { Authorization: AUTH, 'Content-Type': 'application/xml' },
      body: `<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>Ics ${run}</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`,
    });
    await made.arrayBuffer();
    if (made.status !== 201)
      throw new Error(`MKCALENDAR ${calendarUrl}: ${made.status}, is the lab Radicale up?`);

    t = await createTestDb();
    const deps = createTestDeps();
    deps.db = t.db;
    deps.calendar.transport = caldavTransport(resolveHostSystem, undefined, LAB_TARGETS);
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
    const cal = await t.db
      .insertInto('calendars')
      .values({
        account_id: account.id,
        user_id: userId,
        url: calendarUrl,
        name: `Ics ${run}`,
        read_only: false,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    calendarId = cal.id;
  });

  afterAll(async () => {
    await fetch(calendarUrl, { method: 'DELETE', headers: { Authorization: AUTH } })
      .then((r) => r.arrayBuffer())
      .catch(() => {});
    await t?.close();
  });

  it('imports a file, exports it whole, and skips every event on a second import', async () => {
    const importPath = `/api/calendar/calendars/${calendarId}/import`;
    const preview = await jsonOf(await call('POST', importPath, { ics: FILE, dryRun: true }));
    expect(preview).toMatchObject({ dryRun: true, total: 2, created: 2, skipped: 0, failed: [] });

    const res = await call('POST', importPath, { ics: FILE, dryRun: false });
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toMatchObject({ dryRun: false, total: 2, created: 2, skipped: 0, failed: [] });

    const stored = await fetch(new URL(`series-${run}.ics`, calendarUrl), {
      headers: { Authorization: AUTH },
    });
    expect(stored.status).toBe(200);
    const series = await stored.text();
    expect(series.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(series).toContain('BEGIN:VALARM');

    const exported = await call('GET', `/api/calendar/calendars/${calendarId}/export`);
    expect(exported.status).toBe(200);
    expect(exported.headers.get('content-disposition')).toContain(`filename="Ics ${run}.ics"`);
    const text = await exported.text();
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(text).toContain('BEGIN:VTIMEZONE');
    expect(text).toContain('EXDATE;TZID=Europe/Zurich:20261104T090000');
    expect(text).toContain('RECURRENCE-ID;TZID=Europe/Zurich:20261103T090000');

    const again = await jsonOf(await call('POST', importPath, { ics: text, dryRun: false }));
    expect(again).toMatchObject({ total: 2, created: 0, skipped: 2, failed: [] });
  });
});
