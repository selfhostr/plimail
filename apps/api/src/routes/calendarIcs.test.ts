// calendar.importIcs and calendar.exportIcs (specs/api/calendar.md#calendarimportics): every error code, the
// dry run against the real import, duplicates, partial failures and the export round trip.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SeenRequest } from '../calendar/fakes.ts';
import { createKit, ics, type Kit, XRW } from '../calendar/testKit.ts';

let kit: Kit;
afterEach(async () => {
  vi.unstubAllEnvs();
  await kit?.runtime().idle();
  await kit?.close();
});

// biome-ignore lint/suspicious/noExplicitAny: test helper reading loosely
const json = (res: Response): Promise<any> => res.json();

const ZONE = [
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Zurich',
  'BEGIN:STANDARD',
  'DTSTART:19701025T030000',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
];
const FILE = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//other//EN',
  'METHOD:PUBLISH',
  ...ZONE,
  'BEGIN:VEVENT',
  'UID:series-1',
  'DTSTAMP:20990101T000000Z',
  'SUMMARY:Standup',
  'DTSTART;TZID=Europe/Zurich:20991102T090000',
  'DTEND;TZID=Europe/Zurich:20991102T093000',
  'RRULE:FREQ=DAILY;COUNT=5',
  'EXDATE;TZID=Europe/Zurich:20991104T090000',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'TRIGGER:-PT10M',
  'END:VALARM',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:series-1',
  'DTSTAMP:20990101T000000Z',
  'RECURRENCE-ID;TZID=Europe/Zurich:20991103T090000',
  'SUMMARY:Standup (late)',
  'DTSTART;TZID=Europe/Zurich:20991103T100000',
  'DTEND;TZID=Europe/Zurich:20991103T103000',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:day-1',
  'DTSTAMP:20990101T000000Z',
  'SUMMARY:Holiday',
  'CLASS:PRIVATE',
  'DTSTART;VALUE=DATE:20991105',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:broken-1',
  'SUMMARY:Broken',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');

const importIcs = (id: string, body: unknown) =>
  kit.call('POST', `/api/calendar/calendars/${id}/import`, body);
const puts = (from = 0) => kit.deps.calendar.seen.slice(from).filter((r) => r.method === 'PUT');
const rowCount = async (calendarId: string) =>
  (
    await kit.pg.db
      .selectFrom('calendar_events')
      .select('uid')
      .where('calendar_id', '=', calendarId)
      .execute()
  ).length;

describe('calendar.importIcs', () => {
  it('dry run: counts, lists and flags duplicates, and writes nothing', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    await kit.seedEvent(cal, 'day.ics', ics({ uid: 'day-1' }));
    const seen = kit.deps.calendar.seen.length;
    const res = await importIcs(cal.calendarId, { ics: FILE, dryRun: true });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({
      dryRun: true,
      total: 3,
      created: 1,
      skipped: 1,
      failed: [{ summary: 'Broken', reason: 'Unreadable start (DTSTART)' }],
      items: [
        {
          uid: 'series-1',
          summary: 'Standup',
          start: '2099-11-02T08:00:00.000Z',
          allDay: false,
          recurring: true,
          duplicate: false,
        },
        {
          uid: 'day-1',
          summary: 'Holiday',
          start: '2099-11-05',
          allDay: true,
          recurring: false,
          duplicate: true,
        },
      ],
    });
    expect(kit.deps.calendar.seen).toHaveLength(seen);
    expect(await rowCount(cal.calendarId)).toBe(1);
  });

  it('real import: one PUT If-None-Match:* per UID, stored locally, no mail; a second import skips all', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const withGuests = FILE.replace(
      'SUMMARY:Holiday',
      'SUMMARY:Holiday\r\nORGANIZER:mailto:ann@example.org\r\nATTENDEE:mailto:bob@example.org',
    );
    const res = await importIcs(cal.calendarId, { ics: withGuests, dryRun: false });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({ dryRun: false, total: 3, created: 2, skipped: 0 });
    expect(body.failed).toHaveLength(1);
    const sent = puts();
    expect(sent).toHaveLength(2);
    for (const p of sent) {
      expect(p.headers['If-None-Match']).toBe('*');
      expect(p.body).not.toContain('METHOD');
    }
    const series = sent.find((p) => p.body.includes('UID:series-1')) as SeenRequest;
    expect(series.url).toMatch(/\/series-1\.ics$/);
    expect(series.body.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(series.body).toContain('TZID:Europe/Zurich');
    expect(series.body).toContain('BEGIN:VALARM');
    expect(kit.deps.calendar.sent).toHaveLength(0);
    expect(await rowCount(cal.calendarId)).toBe(2);

    const again = await json(await importIcs(cal.calendarId, { ics: withGuests, dryRun: false }));
    expect(again).toMatchObject({ created: 0, skipped: 2 });
    expect(puts(0)).toHaveLength(2);
  });

  it('never mails the guests of an imported event, only those the user adds', async () => {
    kit = await createKit();
    await kit.pg.db
      .insertInto('email_accounts')
      .values({ user_id: kit.userId, name: 'Ann', email_address: 'ann@example.org', sender_name: 'Ann' })
      .execute();
    const cal = await kit.seedCalendar();
    const guests = [{ email: 'bob@example.org' }, { email: 'eve@example.org' }];
    const file = ics({ uid: 'x', summary: 'Party', organizer: 'ann@example.org', attendees: guests });
    await importIcs(cal.calendarId, { ics: file, dryRun: false });
    const { events } = await json(
      await kit.call('GET', '/api/calendar/events?from=2099-03-01T00:00:00Z&to=2099-03-02T00:00:00Z'),
    );
    expect(events).toMatchObject([{ guestsImported: true, organizerIsMe: true }]);
    const path = `/api/calendar/events/${events[0].eventId}`;
    const { sent } = kit.deps.calendar;
    expect((await kit.call('PATCH', path, { summary: 'Moved party' })).status).toBe(200);
    expect(sent).toHaveLength(0);
    const added = [...guests, { email: 'carol@example.org' }];
    expect((await kit.call('PATCH', path, { attendees: added })).status).toBe(200);
    expect(sent.map((m) => [m.icalEvent.method, m.to])).toEqual([['REQUEST', ['carol@example.org']]]);
    expect((await kit.call('DELETE', path)).status).toBe(200);
    expect(sent.map((m) => [m.icalEvent.method, m.to]).slice(1)).toEqual([['CANCEL', ['carol@example.org']]]);
  });

  it('mails nobody for an object whose parts name different organizers', async () => {
    kit = await createKit();
    await kit.pg.db
      .insertInto('email_accounts')
      .values({ user_id: kit.userId, name: 'Ann', email_address: 'ann@example.org', sender_name: 'Ann' })
      .execute();
    const cal = await kit.seedCalendar();
    const part = (organizer: string | undefined, extra: string[]) =>
      ics({ uid: 'x', organizer, attendees: [{ email: 'bob@example.org' }], extra })
        .replace(/^[\s\S]*?(?=BEGIN:VEVENT)/, '')
        .replace(/END:VCALENDAR\s*$/, '');
    const joined = (second: string | undefined) =>
      `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${part('ann@example.org', ['RRULE:FREQ=DAILY;COUNT=3'])}${part(
        second,
        ['RECURRENCE-ID:20990302T090000Z'],
      )}END:VCALENDAR\r\n`;
    const { sent } = kit.deps.calendar;
    const mixed = await kit.seedEvent(cal, 'x.ics', joined('mallory@evil.example'));
    const res = await json(await kit.call('DELETE', `/api/calendar/events/${mixed.eventId}`));
    expect(res.inviteError).toContain('several organizers');
    expect(sent).toHaveLength(0);
    // An exception that names none belongs to the series.
    const plain = await kit.seedEvent(cal, 'y.ics', joined(undefined));
    expect((await kit.call('DELETE', `/api/calendar/events/${plain.eventId}`)).status).toBe(200);
    expect(sent.map((m) => m.icalEvent.method)).toEqual(['CANCEL']);
  });

  it('on a server that schedules, marks ORGANIZER and ATTENDEE SCHEDULE-AGENT=CLIENT', async () => {
    kit = await createKit({ schedules: ['ann@example.org'] });
    const cal = await kit.seedCalendar();
    const file = ics({
      uid: 'meet-1',
      organizer: 'ann@example.org',
      attendees: [{ email: 'bob@example.org' }],
    });
    const res = await importIcs(cal.calendarId, { ics: file, dryRun: false });
    expect((await json(res)).created).toBe(1);
    const [put] = puts();
    expect(put?.body).toContain('ORGANIZER;CN=Org;SCHEDULE-AGENT=CLIENT:mailto:ann@example.org');
    expect(put?.body).toMatch(/ATTENDEE;[^\r\n]*SCHEDULE-AGENT=CLIENT:mailto:bob@example.org/);
    expect(kit.deps.calendar.sent).toHaveLength(0);
  });

  it('counts an object already on the server (412) as skipped, and a refused event as failed', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    kit.dav.seed(cal.url, 'a.ics', ics({ uid: 'a' }));
    const handler = kit.dav.handler;
    kit.deps.calendar.dav.handler = (req) =>
      req.method === 'PUT' && req.body.includes('UID:b') ? new Response('', { status: 507 }) : handler(req);
    const file = [ics({ uid: 'a' }), ics({ uid: 'b', summary: 'Bee' }), ics({ uid: 'c' })].join('');
    const body = await json(await importIcs(cal.calendarId, { ics: file, dryRun: false }));
    expect(body).toMatchObject({
      total: 3,
      created: 1,
      skipped: 1,
      failed: [{ summary: 'Bee', reason: 'Refused by the CalDAV server (507)' }],
    });
    expect(body.items.map((i: { duplicate: boolean }) => i.duplicate)).toEqual([true, false, false]);
  });

  it('answers 502 when the server refuses everything, and stops after 5 refusals in a row', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const handler = kit.dav.handler;
    kit.deps.calendar.dav.handler = (req) =>
      req.method === 'PUT' ? new Response('', { status: 500 }) : handler(req);
    const file = Array.from({ length: 20 }, (_, i) => ics({ uid: `u${i}` })).join('');
    const res = await importIcs(cal.calendarId, { ics: file, dryRun: false });
    expect(res.status).toBe(502);
    expect((await json(res)).error).toMatch(/refused/);
    expect(puts().length).toBeLessThan(20);
  });

  it('answers 403 read_only when the server forbids the writes', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const handler = kit.dav.handler;
    kit.deps.calendar.dav.handler = (req) =>
      req.method === 'PUT' ? new Response('', { status: 403 }) : handler(req);
    const res = await importIcs(cal.calendarId, { ics: ics({ uid: 'x' }), dryRun: false });
    expect(res.status).toBe(403);
    expect(await json(res)).toEqual({ error: 'This calendar is read-only', code: 'read_only' });
  });

  it('answers 403 for a read-only calendar, 404 for unknown, malformed or ignored ones', async () => {
    kit = await createKit();
    const ro = await kit.seedCalendar({ name: 'Ro', readOnly: true });
    const res = await importIcs(ro.calendarId, { ics: ics({ uid: 'x' }), dryRun: true });
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('read_only');
    const ignored = await kit.seedCalendar({ name: 'Ign', accountId: ro.accountId });
    await kit.pg.db
      .updateTable('calendars')
      .set({ ignored: true })
      .where('id', '=', ignored.calendarId)
      .execute();
    for (const id of [ignored.calendarId, '00000000-0000-4000-8000-000000000000', 'nope']) {
      expect((await importIcs(id, { ics: ics({ uid: 'x' }), dryRun: true })).status).toBe(404);
    }
  });

  it('answers 400 for a file that is not iCalendar or is malformed', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const res = await importIcs(cal.calendarId, { ics: 'BEGIN:VCARD\r\nEND:VCARD\r\n', dryRun: true });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('not_vcalendar');
    const deep = `BEGIN:VCALENDAR\r\n${'BEGIN:X\r\n'.repeat(50)}`;
    const bad = await importIcs(cal.calendarId, { ics: deep, dryRun: true });
    expect(bad.status).toBe(400);
    expect((await json(bad)).code).toBe('malformed');
    expect((await importIcs(cal.calendarId, { dryRun: true })).status).toBe(400);
  });

  it('answers 413 for more than 5 000 000 characters, and for a body over the limit', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const big = await importIcs(cal.calendarId, {
      ics: `BEGIN:VCALENDAR\r\n${'X'.repeat(5_000_000)}`,
      dryRun: true,
    });
    expect(big.status).toBe(413);
    const huge = await importIcs(cal.calendarId, { ics: 'X'.repeat(13 * 1024 * 1024), dryRun: true });
    expect(huge.status).toBe(413);
    expect(await json(huge)).toEqual({ error: 'The file may be at most 5 MB' });
  });

  it('answers 503 caldav_read_only for a real import while writes are off, but still previews', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    const res = await importIcs(cal.calendarId, { ics: ics({ uid: 'x' }), dryRun: false });
    expect(res.status).toBe(503);
    expect((await json(res)).code).toBe('caldav_read_only');
    expect(puts()).toHaveLength(0);
    expect((await importIcs(cal.calendarId, { ics: ics({ uid: 'x' }), dryRun: true })).status).toBe(200);
  });

  it('answers 401 without a session', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const res = await kit.app.request(`/api/calendar/calendars/${cal.calendarId}/import`, {
      method: 'POST',
      headers: { ...XRW, 'content-type': 'application/json' },
      body: JSON.stringify({ ics: ics({ uid: 'x' }), dryRun: true }),
    });
    expect(res.status).toBe(401);
  });
});

describe('calendar.exportIcs', () => {
  it('serves the whole calendar as an attachment, private events, zones and exceptions included', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar({ name: 'Büro/Team' });
    await importIcs(cal.calendarId, { ics: FILE, dryRun: false });
    const res = await kit.call('GET', `/api/calendar/calendars/${cal.calendarId}/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="Buro Team.ics"; filename*=UTF-8''${encodeURIComponent('Büro Team.ics')}`,
    );
    const text = await res.text();
    expect(text.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(text).not.toContain('METHOD');
    expect(text.match(/BEGIN:VTIMEZONE/g)).toHaveLength(1);
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(text).toContain('RECURRENCE-ID;TZID=Europe/Zurich:20991103T090000');
    expect(text).toContain('EXDATE;TZID=Europe/Zurich:20991104T090000');
    expect(text).toContain('BEGIN:VALARM');
    expect(text).toContain('CLASS:PRIVATE');

    const again = await json(await importIcs(cal.calendarId, { ics: text, dryRun: true }));
    expect(again).toMatchObject({ total: 2, created: 0, skipped: 2, failed: [] });
  });

  it('answers 404 for an unknown or foreign calendar and 401 without a session', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    expect(
      (await kit.call('GET', '/api/calendar/calendars/00000000-0000-4000-8000-000000000000/export')).status,
    ).toBe(404);
    expect((await kit.app.request(`/api/calendar/calendars/${cal.calendarId}/export`)).status).toBe(401);
  });
});
