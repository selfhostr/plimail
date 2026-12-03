// calendar.recurrenceSupport, getRecurrence and setRecurrence (specs/api/calendar.md#calendarrecurrencesupport):
// the weekdays and "the Nth Thursday" of a series, its exceptions, and the write to the CalDAV server.
import { afterEach, describe, expect, it } from 'vitest';
import { createKit, ics, type Kit } from '../calendar/testKit.ts';

let kit: Kit;
afterEach(async () => {
  await kit?.runtime().idle();
  await kit?.close();
});

// biome-ignore lint/suspicious/noExplicitAny: test helper reading loosely
const json = (res: Response): Promise<any> => res.json();

// 2099-03-02 is a Monday.
const seed = async (extra: string[] = [], opts: { attendees?: { email: string }[] } = {}) => {
  kit = await createKit();
  const cal = await kit.seedCalendar();
  const ical = ics({
    uid: 'series-1',
    summary: 'Standup',
    start: '20990302T090000Z',
    end: '20990302T100000Z',
    attendees: opts.attendees,
    organizer: opts.attendees ? 'ann@example.org' : undefined,
    extra,
  });
  const ev = await kit.seedEvent(cal, 'series.ics', ical);
  return { cal, ev };
};
const starts = async (from: string, to: string) =>
  (await json(await kit.call('GET', `/api/calendar/events?from=${from}&to=${to}`))).events.map(
    (e: { start: string }) => e.start.slice(0, 10),
  );

describe('calendar.recurrenceSupport', () => {
  it('says what the server writes: rules and exceptions, not "this and the following"', async () => {
    kit = await createKit();
    const res = await kit.call('GET', '/api/calendar/recurrence-support');
    expect(await json(res)).toEqual({ rules: true, following: false, exceptions: true });
  });
});

describe('calendar.setEventRecurrence', () => {
  it('writes the weekdays of a weekly rule to the server and expands them', async () => {
    const { ev } = await seed(['RRULE:FREQ=WEEKLY;COUNT=2']);
    const before = kit.deps.calendar.seen.length;
    const res = await kit.call('PUT', `/api/calendar/events/${ev.eventId}/recurrence`, {
      rule: {
        freq: 'WEEKLY',
        interval: 1,
        byDay: [
          { n: null, day: 'MO' },
          { n: null, day: 'WE' },
        ],
        count: 4,
      },
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true });
    const put = kit.deps.calendar.seen.slice(before).find((r) => r.method === 'PUT');
    expect(put?.body).toContain('RRULE:FREQ=WEEKLY;COUNT=4;BYDAY=MO,WE');
    expect(put?.body).toMatch(/SEQUENCE:1/);
    expect(await starts('2099-03-01T00:00:00Z', '2099-04-01T00:00:00Z')).toEqual([
      '2099-03-02',
      '2099-03-04',
      '2099-03-09',
      '2099-03-11',
    ]);
    const read = await json(await kit.call('GET', `/api/calendar/events/${ev.eventId}/recurrence`));
    expect(read.rule).toEqual({
      freq: 'WEEKLY',
      interval: 1,
      byDay: [
        { n: null, day: 'MO' },
        { n: null, day: 'WE' },
      ],
      count: 4,
      until: null,
    });
  });

  it('writes "the second Thursday of the month" and "the last Friday"', async () => {
    const { ev } = await seed();
    const put = (byDay: { n: number; day: string }[]) =>
      kit.call('PUT', `/api/calendar/events/${ev.eventId}/recurrence`, {
        rule: { freq: 'MONTHLY', interval: 1, byDay, count: 3 },
      });
    expect((await put([{ n: 2, day: 'TH' }])).status).toBe(200);
    // 2099-03-05 is a Thursday: the second one is the 12th.
    expect(await starts('2099-03-01T00:00:00Z', '2099-06-01T00:00:00Z')).toEqual([
      '2099-03-12',
      '2099-04-09',
      '2099-05-14',
    ]);
    expect((await put([{ n: -1, day: 'FR' }])).status).toBe(200);
    expect(await starts('2099-03-01T00:00:00Z', '2099-06-01T00:00:00Z')).toEqual([
      '2099-03-27',
      '2099-04-24',
      '2099-05-29',
    ]);
  });

  it('removes the rule with null, and refuses a rule it would write wrong, with nothing sent', async () => {
    const { ev } = await seed(['RRULE:FREQ=DAILY;COUNT=3']);
    const put = (rule: unknown, extra: object = {}) =>
      kit.call('PUT', `/api/calendar/events/${ev.eventId}/recurrence`, { rule, ...extra });
    const before = kit.deps.calendar.seen.filter((r) => r.method === 'PUT').length;
    for (const bad of [
      { freq: 'WEEKLY', interval: 1, byDay: [{ n: 2, day: 'TH' }] }, // a rank outside a month
      { freq: 'MONTHLY', interval: 1, byDay: [{ n: 5, day: 'TH' }] },
      { freq: 'MONTHLY', interval: 1, byMonthDay: [32] },
      { freq: 'DAILY', interval: 0 },
      { freq: 'DAILY', interval: 1, count: 3, until: '2099-04-01' },
      { freq: 'DAILY', interval: 1, until: 'tomorrow' },
    ]) {
      const res = await put(bad);
      expect({ bad, status: res.status, body: await json(res) }).toEqual({
        bad,
        status: 400,
        body: { error: 'Invalid recurrence' },
      });
    }
    expect(kit.deps.calendar.seen.filter((r) => r.method === 'PUT').length).toBe(before);
    expect((await put(null)).status).toBe(200);
    expect(await starts('2099-03-01T00:00:00Z', '2099-04-01T00:00:00Z')).toEqual(['2099-03-02']);
  });

  it('answers 400 for a scope it does not write, and 409 for an event with guests (they would not be told)', async () => {
    const { ev } = await seed();
    const scoped = await kit.call('PUT', `/api/calendar/events/${ev.eventId}/recurrence`, {
      rule: { freq: 'DAILY', interval: 1 },
      scope: 'following',
      recurrenceId: '2099-03-04T09:00:00Z',
    });
    expect(scoped.status).toBe(400);
    expect((await json(scoped)).code).toBe('scope_unsupported');
    await kit.close();

    const withGuests = await seed([], { attendees: [{ email: 'bob@example.org' }] });
    const before = kit.deps.calendar.seen.filter((r) => r.method === 'PUT').length;
    const res = await kit.call('PUT', `/api/calendar/events/${withGuests.ev.eventId}/recurrence`, {
      rule: { freq: 'DAILY', interval: 1 },
    });
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('has_attendees');
    expect(kit.deps.calendar.seen.filter((r) => r.method === 'PUT').length).toBe(before);
  });

  it('answers 409 rule_not_editable for a rule richer than the editor, writes nothing, and other edits still work', async () => {
    // The last weekday of the month: BYSETPOS would be dropped by a rewrite.
    const { ev } = await seed(['RRULE:FREQ=MONTHLY;COUNT=3;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1']);
    const puts = () => kit.deps.calendar.seen.filter((r) => r.method === 'PUT');
    const before = puts().length;
    const dates = await starts('2099-03-01T00:00:00Z', '2099-06-01T00:00:00Z');
    expect(dates).toContain('2099-04-30');
    for (const rule of [{ freq: 'MONTHLY', interval: 1 }, null]) {
      const res = await kit.call('PUT', `/api/calendar/events/${ev.eventId}/recurrence`, { rule });
      expect({ rule, status: res.status, body: await json(res) }).toEqual({
        rule,
        status: 409,
        body: { error: 'rule_not_editable', code: 'rule_not_editable' },
      });
    }
    expect(puts().length).toBe(before);
    expect(await starts('2099-03-01T00:00:00Z', '2099-06-01T00:00:00Z')).toEqual(dates);

    const renamed = await kit.call('PATCH', `/api/calendar/events/${ev.eventId}`, { summary: 'Month end' });
    expect(renamed.status).toBe(200);
    const put = puts().slice(before).at(-1);
    expect(put?.body).toContain('BYSETPOS=-1');
    expect(put?.body).toContain('SUMMARY:Month end');
  });

  it('is 404 for an event that is not the user’s, 503 when CalDAV writes are off', async () => {
    const { ev } = await seed();
    expect(
      (
        await kit.call('PUT', '/api/calendar/events/00000000-0000-4000-8000-000000000000/recurrence', {
          rule: null,
        })
      ).status,
    ).toBe(404);
    expect((await kit.call('GET', '/api/calendar/events/nope/recurrence')).status).toBe(404);
    process.env.CALDAV_READ_ONLY = '1';
    try {
      const off = await kit.call('PUT', `/api/calendar/events/${ev.eventId}/recurrence`, { rule: null });
      expect(off.status).toBe(503);
    } finally {
      delete process.env.CALDAV_READ_ONLY;
    }
  });
});

describe('calendar.getEventRecurrence', () => {
  it('lists the cancelled, moved and edited occurrences of a series', async () => {
    const { ev } = await seed(['RRULE:FREQ=DAILY;COUNT=5', 'EXDATE:20990303T090000Z']);
    // Overrides sit in the same resource: one moved, one only renamed.
    const base = await kit.pg.db
      .selectFrom('calendar_events')
      .select('ical')
      .where('id', '=', ev.eventId)
      .executeTakeFirstOrThrow();
    const overrides = [
      ['20990304T090000Z', '20990304T140000Z', '20990304T150000Z', 'Moved standup'],
      ['20990305T090000Z', '20990305T090000Z', '20990305T100000Z', 'Renamed standup'],
    ]
      .map(
        ([rid, s, e, name]) =>
          `BEGIN:VEVENT\r\nUID:series-1\r\nDTSTAMP:20990101T000000Z\r\nRECURRENCE-ID:${rid}\r\nSUMMARY:${name}\r\nDTSTART:${s}\r\nDTEND:${e}\r\nEND:VEVENT\r\n`,
      )
      .join('');
    const ical = base.ical.replace('END:VCALENDAR', `${overrides}END:VCALENDAR`);
    await kit.pg.db.updateTable('calendar_events').set({ ical }).where('id', '=', ev.eventId).execute();
    const read = await json(await kit.call('GET', `/api/calendar/events/${ev.eventId}/recurrence`));
    expect(read.rule).toEqual({ freq: 'DAILY', interval: 1, count: 5, until: null });
    expect(read.exceptions).toEqual([
      {
        recurrenceId: expect.stringMatching(/^2099-03-03T09:00:00/),
        kind: 'cancelled',
        summary: 'Standup',
        start: '2099-03-03T09:00:00.000Z',
        end: '2099-03-03T10:00:00.000Z',
        allDay: false,
        newStart: null,
      },
      expect.objectContaining({
        kind: 'moved',
        summary: 'Moved standup',
        start: '2099-03-04T09:00:00.000Z',
        newStart: '2099-03-04T14:00:00.000Z',
      }),
      expect.objectContaining({
        kind: 'edited',
        summary: 'Renamed standup',
        start: '2099-03-05T09:00:00.000Z',
        newStart: null,
      }),
    ]);
  });

  it('gives no rule for what it cannot write back without changing it', async () => {
    const { ev } = await seed(['RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1']);
    const read = await json(await kit.call('GET', `/api/calendar/events/${ev.eventId}/recurrence`));
    expect(read.rule).toBeNull();
  });
});
