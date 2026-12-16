// Scope `following` of calendar.updateEvent and calendar.deleteEvent (specs/api/calendar.md#calendarupdateevent):
// the series is split at the occurrence, or ends before it, on the CalDAV server.
import { afterEach, describe, expect, it } from 'vitest';
import { createKit, ics, type Kit } from '../calendar/testKit.ts';

let kit: Kit;
afterEach(async () => {
  await kit?.runtime().idle();
  await kit?.close();
});

// biome-ignore lint/suspicious/noExplicitAny: test helper reading loosely
const json = (res: Response): Promise<any> => res.json();

const ME = 'ann@example.org';
async function mailAccount(k: Kit) {
  await k.pg.db
    .insertInto('email_accounts')
    .values({ user_id: k.userId, name: 'Ann', email_address: ME, sender_name: 'Ann' })
    .execute();
}

const range = '?from=2099-03-01T00:00:00Z&to=2099-04-01T00:00:00Z';
const listed = async () =>
  (await json(await kit.call('GET', `/api/calendar/events${range}`))).events
    .map((e: { start: string; summary: string; eventId: string }) => [e.start, e.summary, e.eventId])
    .sort((x: string[], y: string[]) => String(x[0]).localeCompare(String(y[0])));

// Daily from 1 March 2099 09:00 UTC, 6 times; 3 March is cancelled and 5 March was moved to 15:00.
const daily = (o: { attendees?: { email: string }[] } = {}) =>
  ics({
    uid: 'daily',
    summary: 'Daily',
    organizer: o.attendees ? ME : undefined,
    attendees: o.attendees,
    extra: [
      'RRULE:FREQ=DAILY;COUNT=6',
      'EXDATE:20990303T090000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:daily',
      'DTSTAMP:20990101T000000Z',
      'RECURRENCE-ID:20990305T090000Z',
      'SUMMARY:Daily (moved)',
      'DTSTART:20990305T150000Z',
      'DTEND:20990305T160000Z',
    ],
  });

async function seed(ical: string) {
  kit = await createKit();
  const cal = await kit.seedCalendar();
  const ev = await kit.seedEvent(cal, 'daily.ics', ical);
  return { cal, ...ev };
}

const onServer = () => [...kit.dav.events.values()].map((e) => e.ical);
const uidOf = (ical: string) => /^UID:(.*)\r?$/m.exec(ical)?.[1]?.trim();

describe('calendar.updateEvent with scope following', () => {
  it('splits the series: the old one ends before, a new one with the edit starts at the occurrence', async () => {
    const { eventId, href } = await seed(daily());
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      scope: 'following',
      recurrenceId: '2099-03-04T09:00:00Z',
      summary: 'Daily v2',
      allDay: false,
      start: '2099-03-04T10:00:00Z',
      end: '2099-03-04T11:00:00Z',
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.ok).toBe(true);
    expect(body.eventId).not.toBe(eventId);
    const old = kit.dav.events.get(new URL(href).pathname)?.ical as string;
    expect(old).toContain('RRULE:FREQ=DAILY;UNTIL=20990302T090000Z');
    expect(old).not.toContain('Daily (moved)');
    const servers = onServer();
    expect(servers).toHaveLength(2);
    const fresh = servers.find((i) => i !== old) as string;
    expect(uidOf(fresh)).not.toBe('daily');
    expect(fresh).toContain('DTSTART:20990304T100000Z');
    expect(fresh).toContain('RRULE:FREQ=DAILY;COUNT=3');
    expect(fresh).toContain('RECURRENCE-ID:20990305T100000Z');
    expect(await listed()).toEqual([
      ['2099-03-01T09:00:00.000Z', 'Daily', eventId],
      ['2099-03-02T09:00:00.000Z', 'Daily', eventId],
      ['2099-03-04T10:00:00.000Z', 'Daily v2', body.eventId],
      ['2099-03-05T15:00:00.000Z', 'Daily (moved)', body.eventId],
      ['2099-03-06T10:00:00.000Z', 'Daily v2', body.eventId],
    ]);
  });

  it('edits the whole series when the occurrence is the first', async () => {
    const { eventId } = await seed(daily());
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      scope: 'following',
      recurrenceId: '2099-03-01T09:00:00Z',
      summary: 'Renamed',
      allDay: false,
      start: '2099-03-01T09:00:00Z',
      end: '2099-03-01T10:00:00Z',
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true });
    expect(onServer()).toHaveLength(1);
    expect((await listed()).map(([, s]: string[]) => s)).toEqual([
      'Renamed',
      'Renamed',
      'Renamed',
      'Daily (moved)',
      'Renamed',
    ]);
  });

  it('needs the occurrence, and 404s for one the series does not have', async () => {
    const { eventId } = await seed(daily());
    const missing = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      scope: 'following',
      summary: 'x',
    });
    expect(await json(missing)).toEqual({
      error: 'Editing the following occurrences needs the id of the first',
    });
    const unknown = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      scope: 'following',
      recurrenceId: '2099-03-03T09:00:00Z',
      summary: 'x',
    });
    expect(unknown.status).toBe(404);
    expect(onServer()).toHaveLength(1);
  });

  it('removes the new series again when the old one changed on the server meanwhile', async () => {
    const { eventId, href } = await seed(daily());
    kit.dav.events.set(new URL(href).pathname, { etag: '"other"', ical: daily() });
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      scope: 'following',
      recurrenceId: '2099-03-04T09:00:00Z',
      summary: 'x',
    });
    expect(res.status).toBe(409);
    expect(onServer()).toHaveLength(1);
  });

  it('mails the shortened series and the new one to the guests', async () => {
    const { eventId } = await seed(daily({ attendees: [{ email: 'bob@example.org' }] }));
    await mailAccount(kit);
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      scope: 'following',
      recurrenceId: '2099-03-04T09:00:00Z',
      summary: 'Daily v2',
      attendees: [{ email: 'bob@example.org' }, { email: 'eve@example.org' }],
    });
    expect(await json(res)).toMatchObject({ ok: true, invitesSent: 3 });
    const sent = kit.deps.calendar.sent.map((m) => [m.to, m.icalEvent.method, uidOf(m.icalEvent.content)]);
    expect(sent).toContainEqual([['bob@example.org'], 'REQUEST', 'daily']);
    expect(sent.filter(([, , uid]) => uid !== 'daily').map(([to]) => to)).toEqual([
      ['bob@example.org'],
      ['eve@example.org'],
    ]);
  });

  it('refuses a split by an attendee', async () => {
    const ical = ics({
      uid: 'theirs',
      organizer: 'boss@example.org',
      attendees: [{ email: ME }],
      extra: ['RRULE:FREQ=DAILY;COUNT=3'],
    });
    const { eventId } = await seed(ical);
    await mailAccount(kit);
    const res = await kit.call('PATCH', `/api/calendar/events/${eventId}`, {
      scope: 'following',
      recurrenceId: '2099-03-02T09:00:00Z',
      summary: 'Mine',
    });
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('not_organizer_time');
    expect(onServer()).toHaveLength(1);
  });
});

describe('calendar.deleteEvent with scope following', () => {
  it('ends the series before the occurrence and drops the exceptions after it', async () => {
    const { eventId, href } = await seed(daily());
    const bad = await kit.call('DELETE', `/api/calendar/events/${eventId}?scope=following`);
    expect(await json(bad)).toEqual({ error: 'Invalid occurrence' });
    const res = await kit.call(
      'DELETE',
      `/api/calendar/events/${eventId}?scope=following&recurrenceId=2099-03-04T09:00:00Z`,
    );
    expect(res.status).toBe(200);
    const old = kit.dav.events.get(new URL(href).pathname)?.ical as string;
    expect(old).toContain('RRULE:FREQ=DAILY;UNTIL=20990302T090000Z');
    expect(old).toContain('EXDATE:20990303T090000Z');
    expect(old).not.toContain('RECURRENCE-ID');
    expect((await listed()).map(([s]: string[]) => s)).toEqual([
      '2099-03-01T09:00:00.000Z',
      '2099-03-02T09:00:00.000Z',
    ]);
  });

  it('deletes the resource when the occurrence is the first', async () => {
    const { eventId, href } = await seed(daily());
    const res = await kit.call(
      'DELETE',
      `/api/calendar/events/${eventId}?scope=following&recurrenceId=2099-03-01T09:00:00Z`,
    );
    expect(res.status).toBe(200);
    expect(kit.dav.events.has(new URL(href).pathname)).toBe(false);
    expect(await listed()).toEqual([]);
  });

  it('404s for an occurrence the series does not have', async () => {
    const { eventId } = await seed(daily());
    const res = await kit.call(
      'DELETE',
      `/api/calendar/events/${eventId}?scope=following&recurrenceId=2099-03-03T09:00:00Z`,
    );
    expect(res.status).toBe(404);
    expect(await listed()).toHaveLength(5);
  });

  it('mails the guests the shortened series as an update', async () => {
    const { eventId } = await seed(daily({ attendees: [{ email: 'bob@example.org' }] }));
    await mailAccount(kit);
    const res = await kit.call(
      'DELETE',
      `/api/calendar/events/${eventId}?scope=following&recurrenceId=2099-03-04T09:00:00Z`,
      { timezone: 'Europe/Zurich' },
    );
    expect(await json(res)).toMatchObject({ ok: true, invitesSent: 1 });
    const [mail] = kit.deps.calendar.sent;
    expect(mail?.icalEvent.method).toBe('REQUEST');
    expect(mail?.icalEvent.content).toContain('UNTIL=20990302T090000Z');
  });
});
