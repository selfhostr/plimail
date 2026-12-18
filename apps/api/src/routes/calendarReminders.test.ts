import { afterEach, describe, expect, it, vi } from 'vitest';
import { upsertEvent } from '../calendar/store.ts';
import { createKit, ics, type Kit } from '../calendar/testKit.ts';
import { loginCookie } from '../testing.ts';

let kit: Kit;
afterEach(async () => {
  vi.unstubAllEnvs();
  await kit?.runtime().idle();
  await kit?.close();
});

// biome-ignore lint/suspicious/noExplicitAny: test helper reading loosely
const json = (res: Response): Promise<any> => res.json();
const alarm = (...lines: string[]) => ['BEGIN:VALARM', ...lines, 'END:VALARM'];
const MISSING = '00000000-0000-4000-8000-000000000000';

async function withEvent(extra: string[] = [], readOnly = false) {
  kit = await createKit();
  const cal = await kit.seedCalendar({ readOnly });
  const ev = await kit.seedEvent(cal, 'a.ics', ics({ uid: 'a', extra }));
  return { cal, ...ev };
}

/** Another user with one calendar and one event, and their session cookie. */
async function bob(k: Kit) {
  const user = await k.pg.db
    .insertInto('users')
    .values({ username: 'bob' })
    .returning('id')
    .executeTakeFirstOrThrow();
  k.deps.users.add(user.id);
  const account = await k.pg.db
    .insertInto('caldav_accounts')
    .values({ user_id: user.id, name: 'Bob', server_url: `${k.dav.origin}/`, username: 'bob', password: 'x' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const cal = await k.pg.db
    .insertInto('calendars')
    .values({ account_id: account.id, user_id: user.id, url: `${k.dav.origin}/bob/`, name: 'Bob' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const eventId = await upsertEvent(k.pg.db, {
    calendarId: cal.id,
    userId: user.id,
    href: `${k.dav.origin}/bob/a.ics`,
    etag: '"b1"',
    ical: ics({ uid: 'b', extra: alarm('ACTION:DISPLAY', 'TRIGGER:-PT5M') }),
  });
  return {
    userId: user.id,
    calendarId: cal.id,
    eventId,
    cookie: await loginCookie(k.deps, { userId: user.id }),
  };
}

describe('reminders of one event', () => {
  it('reads every reminder the web can edit', async () => {
    const { eventId } = await withEvent([
      ...alarm('ACTION:DISPLAY', 'TRIGGER:-PT15M'),
      ...alarm('ACTION:DISPLAY', 'TRIGGER;VALUE=DATE-TIME:20990228T180000Z'),
      ...alarm('ACTION:EMAIL', 'TRIGGER:-PT30M', 'SUMMARY:x', 'ATTENDEE:mailto:a@example.org'),
    ]);
    const res = await kit.call('GET', `/api/calendar/events/${eventId}/reminders`);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({
      reminders: [
        { kind: 'relative', minutes: 15 },
        { kind: 'absolute', at: '2099-02-28T18:00:00.000Z' },
      ],
    });
  });

  it('answers 404 for a malformed id, an unknown event and the event of another user (INV-24)', async () => {
    await withEvent();
    const other = await bob(kit);
    for (const id of ['nope', MISSING, other.eventId]) {
      expect((await kit.call('GET', `/api/calendar/events/${id}/reminders`)).status).toBe(404);
      const put = await kit.call('PUT', `/api/calendar/events/${id}/reminders`, { reminders: [] });
      expect(put.status).toBe(404);
    }
    expect(kit.deps.calendar.seen.filter((r) => r.method === 'PUT')).toEqual([]);
  });

  it('replaces the reminders on the server, guarded by the stored etag, without mail', async () => {
    const { eventId, href } = await withEvent([
      ...alarm('ACTION:DISPLAY', 'TRIGGER:-PT15M'),
      ...alarm('ACTION:EMAIL', 'TRIGGER:-PT30M', 'SUMMARY:x', 'ATTENDEE:mailto:a@example.org'),
    ]);
    const res = await kit.call('PUT', `/api/calendar/events/${eventId}/reminders`, {
      reminders: [
        { kind: 'relative', minutes: 10 },
        { kind: 'relative', minutes: 1440 },
        { kind: 'absolute', at: '2099-02-28T19:00:00+01:00' },
      ],
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true });
    const put = kit.deps.calendar.seen.find((r) => r.method === 'PUT');
    expect(put?.headers['If-Match']).toBe('"v1"');
    const onServer = kit.dav.events.get(new URL(href).pathname)?.ical ?? '';
    expect(onServer).toContain('TRIGGER;VALUE=DATE-TIME:20990228T180000Z');
    expect(onServer).toContain('ACTION:EMAIL');
    expect(onServer).not.toContain('-PT15M');
    expect(onServer).toContain('SEQUENCE:0');
    expect(await json(await kit.call('GET', `/api/calendar/events/${eventId}/reminders`))).toEqual({
      reminders: [
        { kind: 'relative', minutes: 10 },
        { kind: 'relative', minutes: 1440 },
        { kind: 'absolute', at: '2099-02-28T18:00:00.000Z' },
      ],
    });
    const event = (
      await json(
        await kit.call('GET', '/api/calendar/events?from=2099-03-01T00:00:00Z&to=2099-03-02T00:00:00Z'),
      )
    ).events[0];
    expect(event.reminderMinutes).toBe(10);
  });

  it('gives one occurrence its own reminders with scope this', async () => {
    const { eventId } = await withEvent([
      'RRULE:FREQ=DAILY;COUNT=3',
      ...alarm('ACTION:DISPLAY', 'TRIGGER:-PT10M'),
    ]);
    const missing = await kit.call('PUT', `/api/calendar/events/${eventId}/reminders`, {
      reminders: [],
      scope: 'this',
    });
    expect(missing.status).toBe(400);
    expect(await json(missing)).toEqual({ error: 'Editing one occurrence needs its id' });
    const badRid = await kit.call('PUT', `/api/calendar/events/${eventId}/reminders`, {
      reminders: [],
      scope: 'this',
      recurrenceId: 'tomorrow',
    });
    expect(await json(badRid)).toEqual({ error: 'Invalid occurrence' });
    const res = await kit.call('PUT', `/api/calendar/events/${eventId}/reminders`, {
      reminders: [{ kind: 'relative', minutes: 60 }],
      scope: 'this',
      recurrenceId: '2099-03-02T09:00:00Z',
    });
    expect(res.status).toBe(200);
    const path = `/api/calendar/events/${eventId}/reminders`;
    expect((await json(await kit.call('GET', path))).reminders).toEqual([{ kind: 'relative', minutes: 10 }]);
    expect(
      (await json(await kit.call('GET', `${path}?recurrenceId=2099-03-02T09:00:00Z`))).reminders,
    ).toEqual([{ kind: 'relative', minutes: 60 }]);
    // The VALARMs alone, without the default reminder.
    await kit.call('PATCH', '/api/auth/preferences', { eventReminderMinutes: 0 });
    const due = await json(
      await kit.call('GET', '/api/calendar/reminders/due?from=2099-03-01T00:00:00Z&to=2099-03-04T00:00:00Z'),
    );
    expect(due.reminders.map((r: { at: string }) => r.at)).toEqual([
      '2099-03-01T08:50:00.000Z',
      '2099-03-02T08:00:00.000Z',
      '2099-03-03T08:50:00.000Z',
    ]);
  });

  it('refuses a scope other than this or all', async () => {
    const { eventId } = await withEvent(['RRULE:FREQ=DAILY;COUNT=3']);
    const before = kit.deps.calendar.seen.filter((r) => r.method === 'PUT').length;
    for (const scope of ['following', 'series']) {
      const res = await kit.call('PUT', `/api/calendar/events/${eventId}/reminders`, {
        reminders: [{ kind: 'relative', minutes: 60 }],
        scope,
        recurrenceId: '2099-03-02T09:00:00Z',
      });
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: 'Unknown scope', code: 'scope_unsupported' });
    }
    expect(kit.deps.calendar.seen.filter((r) => r.method === 'PUT').length).toBe(before);
  });

  it('refuses a bad body, a read-only calendar, a moved server version and calendar writes off', async () => {
    const { eventId, href } = await withEvent();
    const path = `/api/calendar/events/${eventId}/reminders`;
    for (const reminders of [
      [{ kind: 'relative', minutes: -1 }],
      [{ kind: 'absolute', at: 'soon' }],
      Array.from({ length: 6 }, (_, i) => ({ kind: 'relative', minutes: i })),
    ]) {
      const res = await kit.call('PUT', path, { reminders });
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: 'Invalid reminder' });
    }
    kit.dav.events.set(new URL(href).pathname, {
      etag: '"other"',
      ical: ics({ uid: 'a', summary: 'Moved' }),
    });
    const conflict = await kit.call('PUT', path, { reminders: [] });
    expect(conflict.status).toBe(409);
    expect(await json(conflict)).toEqual({ error: 'This event changed on the server', code: 'conflict' });
    vi.stubEnv('CALDAV_READ_ONLY', '1');
    const seen = kit.deps.calendar.seen.length;
    const off = await kit.call('PUT', path, { reminders: [] });
    expect(off.status).toBe(503);
    expect((await json(off)).code).toBe('caldav_read_only');
    expect(kit.deps.calendar.seen.slice(seen).filter((r) => r.method === 'PUT')).toEqual([]);
  });

  it('refuses a read-only calendar with 403 read_only', async () => {
    const { eventId } = await withEvent([], true);
    const res = await kit.call('PUT', `/api/calendar/events/${eventId}/reminders`, { reminders: [] });
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('read_only');
  });
});

describe('default reminders of a calendar', () => {
  it('stores, lists and clears the defaults of the user own calendars', async () => {
    kit = await createKit();
    const work = await kit.seedCalendar({ name: 'Work' });
    const home = await kit.seedCalendar({ name: 'Home', accountId: work.accountId });
    expect(await json(await kit.call('GET', '/api/calendar/reminder-defaults'))).toEqual({ defaults: [] });
    const set = await kit.call('PUT', `/api/calendar/calendars/${work.calendarId}/reminder-defaults`, {
      reminders: [
        { kind: 'relative', minutes: 10 },
        { kind: 'relative', minutes: 10 },
        { kind: 'relative', minutes: 0 },
      ],
    });
    expect(set.status).toBe(200);
    expect(await json(set)).toEqual({ ok: true });
    await kit.call('PUT', `/api/calendar/calendars/${home.calendarId}/reminder-defaults`, {
      reminders: [{ kind: 'relative', minutes: 1440 }],
    });
    // A preferences patch keeps them.
    await kit.call('PATCH', '/api/auth/preferences', { weekStart: 'sunday' });
    const listed = (await json(await kit.call('GET', '/api/calendar/reminder-defaults'))).defaults;
    expect(listed).toHaveLength(2);
    expect(listed).toEqual(
      expect.arrayContaining([
        {
          calendarId: work.calendarId,
          reminders: [
            { kind: 'relative', minutes: 10 },
            { kind: 'relative', minutes: 0 },
          ],
        },
        { calendarId: home.calendarId, reminders: [{ kind: 'relative', minutes: 1440 }] },
      ]),
    );
    await kit.call('PUT', `/api/calendar/calendars/${work.calendarId}/reminder-defaults`, { reminders: [] });
    await kit.pg.db.deleteFrom('calendars').where('id', '=', home.calendarId).execute();
    expect(await json(await kit.call('GET', '/api/calendar/reminder-defaults'))).toEqual({ defaults: [] });
    expect(kit.deps.calendar.seen.filter((r) => r.method === 'PUT')).toEqual([]);
  });

  it('refuses an absolute default, a bad body and a calendar that is not the user own', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    const other = await bob(kit);
    const path = (id: string) => `/api/calendar/calendars/${id}/reminder-defaults`;
    const absolute = await kit.call('PUT', path(cal.calendarId), {
      reminders: [{ kind: 'absolute', at: '2099-02-28T18:00:00Z' }],
    });
    expect(absolute.status).toBe(400);
    expect(await json(absolute)).toEqual({ error: 'Default reminders must be relative' });
    const bad = await kit.call('PUT', path(cal.calendarId), {
      reminders: [{ kind: 'relative', minutes: 1e6 }],
    });
    expect(await json(bad)).toEqual({ error: 'Invalid reminder' });
    for (const id of ['nope', MISSING, other.calendarId]) {
      expect((await kit.call('PUT', path(id), { reminders: [] })).status).toBe(404);
    }
    // Bob's own defaults stay his.
    await kit.app.request(path(other.calendarId), {
      method: 'PUT',
      headers: { cookie: other.cookie, 'X-Requested-With': 'Plimail', 'content-type': 'application/json' },
      body: JSON.stringify({ reminders: [{ kind: 'relative', minutes: 5 }] }),
    });
    expect(await json(await kit.call('GET', '/api/calendar/reminder-defaults'))).toEqual({ defaults: [] });
  });
});

describe('due reminders and the preferred time zone', () => {
  it('reads all-day events in calendarTimezone when tz is absent', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    await kit.seedEvent(
      cal,
      'a.ics',
      ics({
        uid: 'a',
        start: '20990301',
        end: '20990302',
        extra: alarm('ACTION:DISPLAY', 'TRIGGER:-PT60M'),
      })
        .replace('DTSTART:20990301', 'DTSTART;VALUE=DATE:20990301')
        .replace('DTEND:20990302', 'DTEND;VALUE=DATE:20990302'),
    );
    await kit.call('PATCH', '/api/auth/preferences', { eventReminderMinutes: 0 });
    const path = '/api/calendar/reminders/due?from=2099-02-28T00:00:00Z&to=2099-03-02T00:00:00Z';
    const at = async (p: string) =>
      (await json(await kit.call('GET', p))).reminders.map((r: { at: string }) => r.at);
    expect(await at(path)).toEqual(['2099-02-28T23:00:00.000Z']);
    await kit.call('PATCH', '/api/auth/preferences', { calendarTimezone: 'Europe/Zurich' });
    expect(await at(path)).toEqual(['2099-02-28T22:00:00.000Z']);
    expect(await at(`${path}&tz=UTC`)).toEqual(['2099-02-28T23:00:00.000Z']);
  });
});

describe('due reminders and the default reminder', () => {
  const path = '/api/calendar/reminders/due?from=2099-03-01T00:00:00Z&to=2099-03-02T00:00:00Z&tz=UTC';
  const due = async () =>
    (await json(await kit.call('GET', path))).reminders.map((r: { summary: string; at: string }) => [
      r.summary,
      r.at,
    ]);

  it('lists every event an hour before by default, VALARM or not, and nothing more once it is off', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    await kit.seedEvent(cal, 'a.ics', ics({ uid: 'a', summary: 'Plain' }));
    await kit.seedEvent(
      cal,
      'b.ics',
      ics({
        uid: 'b',
        summary: 'Alarmed',
        start: '20990301T120000Z',
        end: '20990301T130000Z',
        extra: alarm('ACTION:DISPLAY', 'TRIGGER:-PT15M'),
      }),
    );
    expect(await due()).toEqual([
      ['Plain', '2099-03-01T08:00:00.000Z'],
      ['Alarmed', '2099-03-01T11:00:00.000Z'],
      ['Alarmed', '2099-03-01T11:45:00.000Z'],
    ]);
    await kit.call('PATCH', '/api/auth/preferences', { eventReminderMinutes: 15 });
    expect(await due()).toEqual([
      ['Plain', '2099-03-01T08:45:00.000Z'],
      ['Alarmed', '2099-03-01T11:45:00.000Z'],
    ]);
    await kit.call('PATCH', '/api/auth/preferences', { eventReminderMinutes: 0 });
    expect(await due()).toEqual([['Alarmed', '2099-03-01T11:45:00.000Z']]);
    expect((await json(await kit.call('GET', '/api/auth/preferences'))).eventReminderMinutes).toBe(0);
  });

  it('leaves out the calendars and accounts whose reminders are off', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar({ name: 'Work' });
    const shared = await kit.seedCalendar({ name: 'Shared', accountId: cal.accountId });
    await kit.seedEvent(cal, 'a.ics', ics({ uid: 'a', summary: 'Mine' }));
    await kit.seedEvent(shared, 'b.ics', ics({ uid: 'b', summary: 'Theirs' }));
    expect((await due()).map(([summary]: string[]) => summary).sort()).toEqual(['Mine', 'Theirs']);
    await kit.call('PATCH', `/api/calendar/calendars/${shared.calendarId}`, { reminders: false });
    expect((await due()).map(([summary]: string[]) => summary)).toEqual(['Mine']);
    await kit.call('PATCH', `/api/calendar/accounts/${cal.accountId}`, { reminders: false });
    expect(await due()).toEqual([]);
  });

  it('leaves out a cancelled event and one the user declined', async () => {
    kit = await createKit();
    const cal = await kit.seedCalendar();
    await kit.pg.db
      .insertInto('email_accounts')
      .values({ user_id: kit.userId, name: 'Ann', email_address: 'ann@example.org', sender_name: 'Ann' })
      .execute();
    await kit.seedEvent(cal, 'a.ics', ics({ uid: 'a', summary: 'Cancelled', extra: ['STATUS:CANCELLED'] }));
    const invite = (uid: string, summary: string, partstat: string) =>
      ics({
        uid,
        summary,
        organizer: 'boss@example.com',
        attendees: [{ email: 'Ann@Example.org', partstat }],
        extra: alarm('ACTION:DISPLAY', 'TRIGGER:-PT15M'),
      });
    await kit.seedEvent(cal, 'b.ics', invite('b', 'Declined', 'DECLINED'));
    await kit.seedEvent(cal, 'c.ics', invite('c', 'Accepted', 'ACCEPTED'));
    expect(await due()).toEqual([
      ['Accepted', '2099-03-01T08:00:00.000Z'],
      ['Accepted', '2099-03-01T08:45:00.000Z'],
    ]);
  });
});
