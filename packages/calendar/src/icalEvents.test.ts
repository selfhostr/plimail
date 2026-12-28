import ICAL from 'ical.js';
import { describe, expect, it } from 'vitest';
import { CalendarCodeError, CalendarNotFoundError, CostlyRecurrenceError } from './errors.ts';
import {
  applyEdit,
  buildEvent,
  eventTimes,
  expandResource,
  expandResourceAsync,
  hasReplied,
  inviteContent,
  inviteInfo,
  itipMessage,
  itipObjects,
  mergeInvite,
  nextOccurrence,
  occurrenceOnly,
  removeOccurrence,
  replyMessage,
  resourceInfo,
  seriesMarkers,
  seriesRecurrence,
  setInviteReply,
  setReply,
  setSeriesRecurrence,
  vtimezoneBlock,
} from './icalEvents.ts';
import { fixture } from './testing/fixtures.ts';

const at = (iso: string) => Date.parse(iso);
const vevents = (ics: string) =>
  new ICAL.Component(ICAL.parse(ics) as unknown[]).getAllSubcomponents('vevent');

describe('expandResource', () => {
  const weekly = fixture('weekly-zurich.ics');

  it('expands a weekly series across DST, with EXDATE, a moved and a cancelled exception', () => {
    const occ = expandResource(weekly, at('2026-03-01T00:00:00Z'), at('2026-05-01T00:00:00Z'));
    expect(occ.map((o) => [o.recurrenceId, o.start, o.end])).toEqual([
      // Overrides first: the 7 April occurrence moved to the 8th at 10:00 CEST.
      ['2026-04-07T09:00:00', '2026-04-08T08:00:00.000Z', '2026-04-08T08:30:00.000Z'],
      // 09:00 Zurich is 08:00Z in CET and 07:00Z in CEST (from 29 March 2026).
      ['2026-03-10T09:00:00', '2026-03-10T08:00:00.000Z', '2026-03-10T08:30:00.000Z'],
      ['2026-03-17T09:00:00', '2026-03-17T08:00:00.000Z', '2026-03-17T08:30:00.000Z'],
      // 24 March is an EXDATE, 14 April a CANCELLED override.
      ['2026-03-31T09:00:00', '2026-03-31T07:00:00.000Z', '2026-03-31T07:30:00.000Z'],
      ['2026-04-21T09:00:00', '2026-04-21T07:00:00.000Z', '2026-04-21T07:30:00.000Z'],
      ['2026-04-28T09:00:00', '2026-04-28T07:00:00.000Z', '2026-04-28T07:30:00.000Z'],
    ]);
  });

  it('describes an occurrence the way the front reads it', () => {
    const [moved, first] = expandResource(weekly, at('2026-03-01T00:00:00Z'), at('2026-05-01T00:00:00Z'));
    expect(first).toMatchObject({
      summary: 'Standup, team Alpha',
      location: 'Room 4; 2nd floor',
      description: 'Daily sync.\nBring your notes.',
      allDay: false,
      timezone: 'Europe/Zurich',
      reminderMinutes: 15,
      isRecurring: true,
      recurrence: { freq: 'WEEKLY', interval: 1, until: '2026-04-28', count: null },
      recurrenceCustom: false,
      organizer: { name: 'Ann Lee', email: 'ann@example.org' },
    });
    expect(first?.attendees).toEqual([
      { name: 'Ann Lee', email: 'ann@example.org', status: 'ACCEPTED' },
      { name: 'Bob Roe', email: 'bob@example.net', status: 'NEEDS-ACTION' },
    ]);
    // An exception carries the series' rule so "edit all" from it shows it.
    expect(moved).toMatchObject({ summary: 'Standup (moved)', recurrence: { freq: 'WEEKLY' } });
  });

  it('returns all-day dates with an exclusive end', () => {
    const occ = expandResource(
      fixture('birthday-allday.ics'),
      at('2027-12-01T00:00:00Z'),
      at('2028-12-01T00:00:00Z'),
    );
    expect(occ).toHaveLength(1);
    expect(occ[0]).toMatchObject({
      allDay: true,
      start: '2028-02-29',
      end: '2028-03-01',
      timezone: null,
      summary: 'Café with Zoé',
    });
  });

  it("reads a zone only the resource's VTIMEZONE defines (Outlook)", () => {
    const [occ] = expandResource(
      fixture('outlook-romance.ics'),
      at('2026-12-01T00:00:00Z'),
      at('2027-01-01T00:00:00Z'),
    );
    expect(occ).toMatchObject({
      start: '2026-12-03T09:00:00.000Z',
      end: '2026-12-03T10:30:00.000Z',
      timezone: 'Romance Standard Time',
      recurrenceId: null,
      isRecurring: false,
    });
  });

  it('reads floating times in the viewer zone when given, else as UTC; unescapes MDaemon quotes', () => {
    const ics = fixture('floating-daily.ics');
    const from = at('2026-01-01T00:00:00Z');
    const to = at('2026-02-01T00:00:00Z');
    const ny = expandResource(ics, from, to, { floatingTz: 'America/New_York' });
    expect(ny.map((o) => o.start)).toEqual([
      '2026-01-05T12:00:00.000Z',
      '2026-01-07T12:00:00.000Z',
      '2026-01-09T12:00:00.000Z',
      '2026-01-11T12:00:00.000Z',
      '2026-01-13T12:00:00.000Z',
    ]);
    expect(ny[0]).toMatchObject({ summary: 'Yoga "Flow"', timezone: null, end: '2026-01-05T13:00:00.000Z' });
    expect(ny[0]?.recurrence).toEqual({ freq: 'DAILY', interval: 2, until: null, count: 5 });
    expect(expandResource(ics, from, to, { floatingTz: 'Not/AZone' })[0]?.start).toBe(
      '2026-01-05T07:00:00.000Z',
    );
  });

  it('marks rules the form cannot express as custom', () => {
    const custom = buildEvent({
      summary: 'x',
      start: '2026-01-05T09:00:00.000Z',
      end: '2026-01-05T10:00:00.000Z',
    }).ical.replace('END:VEVENT', 'RRULE:FREQ=MONTHLY;BYDAY=1MO\r\nEND:VEVENT');
    const [occ] = expandResource(custom, at('2026-01-01T00:00:00Z'), at('2026-01-31T00:00:00Z'));
    expect(occ?.recurrenceCustom).toBe(true);
  });

  it('refuses a rule that never yields within its step budget, as a costly resource', () => {
    expect(() =>
      expandResource(fixture('costly-rule.ics'), at('2026-01-01T00:00:00Z'), at('2026-12-01T00:00:00Z')),
    ).toThrow(CostlyRecurrenceError);
  });

  it('stops a series after maxIterations occurrences in the window and warns', () => {
    const warnings: string[] = [];
    const occ = expandResource(
      // A COUNT is walked from DTSTART (an endless daily series is not: see the far window tests below).
      fixture('endless-daily.ics').replace('FREQ=DAILY', 'FREQ=DAILY;COUNT=1000000'),
      at('2026-01-01T00:00:00Z'),
      at('2026-02-01T00:00:00Z'),
      { maxIterations: 10, onWarning: (m) => warnings.push(m) },
    );
    // The walk starts a day or two before the window, so the cap counts the window, not the years.
    expect(occ.length).toBeGreaterThanOrEqual(7);
    expect(occ[0]?.start).toBe('2026-01-01T08:00:00.000Z');
    expect(warnings).toEqual(['series endless-daily stopped expanding after 10 occurrences']);
  });

  it('gives the event loop back in the async variant and returns the same', async () => {
    let pauses = 0;
    const from = at('2026-03-01T00:00:00Z');
    const to = at('2026-05-01T00:00:00Z');
    const occ = await expandResourceAsync(weekly, from, to, {}, async () => {
      pauses++;
    });
    expect(occ).toEqual(expandResource(weekly, from, to));
    expect(pauses).toBeGreaterThan(0);
  });

  it('stops at limit', () => {
    expect(
      expandResource(weekly, at('2026-03-01T00:00:00Z'), at('2026-05-01T00:00:00Z'), { limit: 2 }),
    ).toHaveLength(2);
  });
});

describe('expandResource on old series', () => {
  const series = (rule: string, dtstart: string, extra: string[] = []) =>
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Example//EN',
      'BEGIN:VEVENT',
      'UID:old-series',
      'DTSTAMP:20160101T000000Z',
      'SUMMARY:Old',
      dtstart,
      'DURATION:PT1H',
      `RRULE:${rule}`,
      ...extra,
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
  const starts = (ics: string, from: string, to: string) =>
    expandResource(ics, at(from), at(to)).map((o) => o.start);
  const december = (ics: string) => starts(ics, '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z');

  it('expands a daily series of 1970 in December 2026', () => {
    const occ = expandResource(
      fixture('endless-daily.ics'),
      at('2026-12-01T00:00:00Z'),
      at('2027-01-01T00:00:00Z'),
    );
    expect(occ).toHaveLength(31);
    expect(occ[0]).toMatchObject({ start: '2026-12-01T08:00:00.000Z', recurrenceId: '2026-12-01T08:00:00Z' });
    expect(occ[30]?.start).toBe('2026-12-31T08:00:00.000Z');
    // Editing one finds it too, without walking from 1970.
    expect(removeOccurrence(fixture('endless-daily.ics'), '2026-12-16T08:00:00Z')).toContain(
      'EXDATE:20261216T080000Z',
    );
  });

  it('expands an hourly series of 2024 in a day of December 2026', () => {
    const hourly = series('FREQ=HOURLY', 'DTSTART;TZID=Europe/Zurich:20240101T000000');
    expect(starts(hourly, '2026-12-16T00:00:00Z', '2026-12-17T00:00:00Z')).toHaveLength(24);
  });

  it('expands ten-year-old daily, weekly, monthly and yearly series in this month', () => {
    const zurich = 'DTSTART;TZID=Europe/Zurich:20161231T093000';
    expect(december(series('FREQ=DAILY;INTERVAL=3', zurich))).toHaveLength(10);
    expect(december(series('FREQ=DAILY;INTERVAL=3', zurich))[0]).toBe('2026-12-03T08:30:00.000Z');
    // 31 December 2016 was a Saturday.
    expect(december(series('FREQ=WEEKLY', zurich))).toEqual(
      ['05', '12', '19', '26'].map((d) => `2026-12-${d}T08:30:00.000Z`),
    );
    expect(december(series('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SA', zurich))).toEqual(
      ['05', '14', '19', '28'].map((d) => `2026-12-${d}T08:30:00.000Z`),
    );
    // The 31st every month: months without one are skipped, as from DTSTART.
    expect(starts(series('FREQ=MONTHLY', zurich), '2026-09-01T00:00:00Z', '2027-01-01T00:00:00Z')).toEqual([
      '2026-10-31T08:30:00.000Z',
      '2026-12-31T08:30:00.000Z',
    ]);
    expect(december(series('FREQ=YEARLY', zurich))).toEqual(['2026-12-31T08:30:00.000Z']);
    expect(december(series('FREQ=YEARLY;INTERVAL=4', zurich))).toEqual([]);
    // ical.js gives 1 March in common years; moved on, the series gives what its walk does.
    const leap = series('FREQ=YEARLY', 'DTSTART:20160229T120000Z');
    expect(starts(leap, '2027-01-01T00:00:00Z', '2029-01-01T00:00:00Z')).toEqual(
      starts(leap, '2016-01-01T00:00:00Z', '2029-01-01T00:00:00Z').filter((d) => d >= '2027'),
    );
    expect(starts(leap, '2028-01-01T00:00:00Z', '2029-01-01T00:00:00Z')).toEqual([
      '2028-02-29T12:00:00.000Z',
    ]);
  });

  it('expands an all-day series of 2010 with EXDATE and RDATE', () => {
    const ics = series('FREQ=MONTHLY;BYMONTHDAY=1,15', 'DTSTART;VALUE=DATE:20100101', [
      'EXDATE;VALUE=DATE:20261215',
      'RDATE;VALUE=DATE:20261224',
    ]).replace('DURATION:PT1H', 'DURATION:P1D');
    // All-day dates are read with a day of slack either side, as their zone is the viewer's.
    expect(december(ics)).toEqual(['2026-12-01', '2026-12-24', '2027-01-01']);
  });

  it('keeps UNTIL, inside and before the window', () => {
    expect(december(series('FREQ=DAILY;UNTIL=20261203T235959Z', 'DTSTART:20140101T100000Z'))).toEqual([
      '2026-12-01T10:00:00.000Z',
      '2026-12-02T10:00:00.000Z',
      '2026-12-03T10:00:00.000Z',
    ]);
    expect(december(series('FREQ=WEEKLY;UNTIL=20261130T000000Z', 'DTSTART:20140101T100000Z'))).toEqual([]);
  });

  it('counts a COUNT series from its DTSTART', () => {
    // 4000 days from 1 January 2016: the last is 3999 days later, 13 December 2026.
    const daily = series('FREQ=DAILY;COUNT=4000', 'DTSTART:20160101T070000Z');
    expect(december(daily)).toHaveLength(13);
    expect(december(daily).at(-1)).toBe('2026-12-13T07:00:00.000Z');
    // Monthly on the 5th from January 2016: the 132nd is December 2026, the 131st November.
    expect(december(series('FREQ=MONTHLY;COUNT=132', 'DTSTART:20160105T070000Z'))).toEqual([
      '2026-12-05T07:00:00.000Z',
    ]);
    expect(december(series('FREQ=MONTHLY;COUNT=131', 'DTSTART:20160105T070000Z'))).toEqual([]);
    // With BYxxx parts a COUNT cannot be skipped and is walked: the 24th first Monday is December 2017.
    const firstMondays = series('FREQ=MONTHLY;COUNT=24;BYDAY=1MO', 'DTSTART:20160104T070000Z');
    expect(starts(firstMondays, '2017-12-01T00:00:00Z', '2018-02-01T00:00:00Z')).toEqual([
      '2017-12-04T07:00:00.000Z',
    ]);
    expect(december(firstMondays)).toEqual([]);
  });

  it('expands BYDAY with BYSETPOS on an old series', () => {
    const lastWorkday = series('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', 'DTSTART:20150130T160000Z');
    expect(starts(lastWorkday, '2026-10-01T00:00:00Z', '2027-01-01T00:00:00Z')).toEqual([
      '2026-10-30T16:00:00.000Z',
      '2026-11-30T16:00:00.000Z',
      '2026-12-31T16:00:00.000Z',
    ]);
    const secondWeekendDay = series(
      'FREQ=MONTHLY;INTERVAL=2;BYDAY=SA,SU;BYSETPOS=2',
      'DTSTART:20150201T090000Z',
    );
    // February 2015 + 11 * 2 months is December 2026: its first weekend is the 5th and 6th.
    expect(december(secondWeekendDay)).toEqual(['2026-12-06T09:00:00.000Z']);
  });

  it('keeps the wall clock across DST on a series of 2012', () => {
    const ics = series('FREQ=WEEKLY;BYDAY=SU', 'DTSTART;TZID=Europe/Zurich:20120101T020000');
    // 29 March 2026: 02:00 does not exist in Zurich, 25 October: it happens twice.
    expect(starts(ics, '2026-03-20T00:00:00Z', '2026-04-06T00:00:00Z')).toEqual([
      '2026-03-22T01:00:00.000Z',
      '2026-03-29T01:00:00.000Z',
      '2026-04-05T00:00:00.000Z',
    ]);
    expect(starts(ics, '2026-10-18T00:00:00Z', '2026-11-02T00:00:00Z')).toEqual([
      '2026-10-18T00:00:00.000Z',
      '2026-10-25T01:00:00.000Z',
      '2026-11-01T01:00:00.000Z',
    ]);
    // Hours step on the wall clock, as the walk from DTSTART does.
    const hourly = series('FREQ=HOURLY;INTERVAL=5', 'DTSTART;TZID=Europe/Zurich:20200101T000000');
    const from = at('2026-03-28T12:00:00Z');
    const to = at('2026-03-30T00:00:00Z');
    const walked = expandResource(hourly, at('2020-01-01T00:00:00Z'), to, { maxIterations: 1e9 });
    expect(expandResource(hourly, from, to)).toEqual(walked.filter((o) => Date.parse(o.end) > from));
    expect(expandResource(hourly, from, to)).toHaveLength(8);
  });

  it('hides overridden and excluded occurrences of an old series', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Example//EN',
      'BEGIN:VEVENT',
      'UID:old-weekly',
      'DTSTAMP:20160101T000000Z',
      'DTSTART:20110103T090000Z',
      'DURATION:PT1H',
      'RRULE:FREQ=WEEKLY',
      'EXDATE:20261207T090000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:old-weekly',
      'DTSTAMP:20160101T000000Z',
      'RECURRENCE-ID:20261214T090000Z',
      'DTSTART:20261215T100000Z',
      'DURATION:PT1H',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    expect(december(ics)).toEqual([
      '2026-12-15T10:00:00.000Z',
      '2026-12-21T09:00:00.000Z',
      '2026-12-28T09:00:00.000Z',
    ]);
    expect(removeOccurrence(ics, '2026-12-21T09:00:00Z')).toContain('EXDATE:20261221T090000Z');
  });

  it('gives what the walk from DTSTART gives, rule by rule', () => {
    const rules = [
      'FREQ=DAILY;BYDAY=MO,WE,FR',
      'FREQ=DAILY;BYMONTH=3,10',
      'FREQ=WEEKLY;INTERVAL=3;BYDAY=SU,MO;WKST=SU',
      'FREQ=MONTHLY;BYMONTHDAY=-1',
      'FREQ=MONTHLY;BYDAY=-1FR',
      'FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
      'FREQ=YEARLY;BYWEEKNO=13;BYDAY=MO',
      'FREQ=YEARLY;BYYEARDAY=88,-1',
      'FREQ=MINUTELY;INTERVAL=997',
      'FREQ=WEEKLY;COUNT=400',
    ];
    const from = at('2026-03-25T00:00:00Z');
    const to = at('2026-04-05T00:00:00Z');
    for (const rule of rules) {
      const ics = series(rule, 'DTSTART;TZID=America/New_York:20220331T013000');
      // A window opening before DTSTART walks the whole series; only then filter to the window.
      const walked = expandResource(ics, at('2022-01-01T00:00:00Z'), to, { maxIterations: 1e9 }).filter(
        (o) => Date.parse(o.end) > from,
      );
      expect(expandResource(ics, from, to), rule).toEqual(walked);
    }
  });
});

describe('resourceInfo', () => {
  it('bounds a series by its UNTIL, with a day of slack', () => {
    expect(resourceInfo(fixture('weekly-zurich.ics'))).toEqual({
      uid: 'weekly-standup-7f3a@cloud.example.org',
      rangeStart: new Date('2026-03-09T08:00:00.000Z'),
      rangeEnd: new Date('2026-04-29T07:30:00.000Z'),
    });
  });

  it('walks a short COUNT, and leaves an endless series open', () => {
    expect(resourceInfo(fixture('floating-daily.ics'))?.rangeEnd).toEqual(
      new Date('2026-01-14T08:00:00.000Z'),
    );
    expect(resourceInfo(fixture('endless-daily.ics'))?.rangeEnd).toBeNull();
  });

  it('throws on something that is not iCalendar', () => {
    expect(() => resourceInfo('BEGIN:VCARD\r\nVERSION:3.0\r\nEND:VCARD\r\n')).toThrow(
      'Not an iCalendar object',
    );
  });
});

describe('buildEvent', () => {
  it('writes a timed event in its zone with a VTIMEZONE, alarm and attendees', () => {
    const { uid, ical } = buildEvent(
      {
        summary: 'Planning',
        location: 'HQ',
        start: '2026-07-01T07:00:00.000Z',
        end: '2026-07-01T08:00:00.000Z',
        timezone: 'Europe/Zurich',
        recurrence: { freq: 'WEEKLY', interval: 2, until: '2026-07-29' },
        reminderMinutes: 10,
        attendees: [{ email: 'bob@example.net', name: 'Bob' }],
        organizer: { email: 'ann@example.org', name: 'Ann' },
      },
      'fixed-uid',
    );
    expect(uid).toBe('fixed-uid');
    expect(ical).toContain('DTSTART;TZID=Europe/Zurich:20260701T090000');
    expect(ical).toContain('BEGIN:VTIMEZONE');
    expect(ical).toContain('RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20260729T070000Z');
    const occ = expandResource(ical, at('2026-06-01T00:00:00Z'), at('2026-09-01T00:00:00Z'));
    expect(occ.map((o) => o.start)).toEqual([
      '2026-07-01T07:00:00.000Z',
      '2026-07-15T07:00:00.000Z',
      '2026-07-29T07:00:00.000Z',
    ]);
    expect(occ[0]).toMatchObject({
      timezone: 'Europe/Zurich',
      reminderMinutes: 10,
      organizer: { email: 'ann@example.org', name: 'Ann' },
      recurrence: { freq: 'WEEKLY', interval: 2, until: '2026-07-29', count: null },
    });
    expect(occ[0]?.attendees.map((a) => [a.email, a.status])).toEqual([
      ['ann@example.org', 'ACCEPTED'],
      ['bob@example.net', 'NEEDS-ACTION'],
    ]);
  });

  it('needs an organizer to invite anyone', () => {
    expect(() =>
      buildEvent({
        start: '2026-07-01',
        end: '2026-07-02',
        allDay: true,
        attendees: [{ email: 'bob@example.net' }],
      }),
    ).toThrow(CalendarCodeError);
  });

  it('writes a timed event without a zone in UTC', () => {
    const { ical } = buildEvent({
      summary: 'x',
      start: '2026-07-01T07:00:00.000Z',
      end: '2026-07-01T08:00:00.000Z',
    });
    expect(ical).toContain('DTSTART:20260701T070000Z');
    expect(ical).not.toContain('VTIMEZONE');
  });
});

describe('vtimezoneBlock', () => {
  it('derives yearly DST rules from Intl', () => {
    const block = vtimezoneBlock('Europe/Zurich', at('2026-06-01T00:00:00Z'));
    expect(block).toContain('RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU');
    expect(block).toContain('RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU');
    expect(block).toContain('TZOFFSETTO:+0200');
  });

  it('writes a fixed offset for a zone without DST', () => {
    const block = vtimezoneBlock('Asia/Kolkata', at('2026-06-01T00:00:00Z'));
    expect(block).toContain('TZOFFSETFROM:+0530');
    expect(block).not.toContain('RRULE');
  });
});

describe('applyEdit', () => {
  const weekly = fixture('weekly-zurich.ics');
  const window = [at('2026-03-01T00:00:00Z'), at('2026-05-01T00:00:00Z')] as const;

  it('edits one occurrence as a new RECURRENCE-ID override', () => {
    const out = applyEdit(
      weekly,
      { summary: 'Standup with guests', start: '2026-03-17T09:00:00.000Z', end: '2026-03-17T09:30:00.000Z' },
      { scope: 'this', recurrenceId: '2026-03-17T09:00:00' },
    );
    const occ = expandResource(out, ...window);
    const edited = occ.find((o) => o.recurrenceId === '2026-03-17T09:00:00');
    expect(edited).toMatchObject({ summary: 'Standup with guests', start: '2026-03-17T09:00:00.000Z' });
    expect(occ).toHaveLength(6);
    expect(seriesMarkers(out)).toBe(seriesMarkers(weekly) + 1);
  });

  it('refuses an occurrence the series does not have', () => {
    expect(() =>
      applyEdit(weekly, { summary: 'x' }, { scope: 'this', recurrenceId: '2026-03-18T09:00:00' }),
    ).toThrow(CalendarNotFoundError);
  });

  it('moves a whole series on its wall clock and keeps exclusions and exceptions with it', () => {
    // Drag the first occurrence one day later, same time: every Wednesday from then.
    const out = applyEdit(weekly, { start: '2026-03-11T08:00:00.000Z', end: '2026-03-11T08:30:00.000Z' });
    const occ = expandResource(out, ...window);
    const starts = occ.map((o) => o.start).sort();
    expect(starts).toEqual([
      '2026-03-11T08:00:00.000Z',
      '2026-03-18T08:00:00.000Z',
      // 25 March stays excluded, the moved exception stays moved, 15 April stays cancelled.
      '2026-04-01T07:00:00.000Z',
      '2026-04-08T08:00:00.000Z',
      '2026-04-22T07:00:00.000Z',
    ]);
    expect(out).toContain('RRULE:FREQ=WEEKLY;BYDAY=WE');
    // A new time asks the attendees again.
    expect(vevents(out)[0]?.getAllProperties('attendee')[1]?.getParameter('partstat')).toBe('NEEDS-ACTION');
  });

  it('a title-only edit keeps answers and how times are written', () => {
    const out = applyEdit(weekly, { summary: 'Renamed' });
    expect(eventTimes(out)).toBe(eventTimes(weekly));
    expect(out).toContain('DTSTART;TZID=Europe/Zurich:20260310T090000');
    expect(inviteContent(out)).not.toBe(inviteContent(weekly));
  });

  it('a reminder-only edit changes nothing attendees see', () => {
    const out = applyEdit(weekly, { reminderMinutes: 30 });
    expect(inviteContent(out)).toBe(inviteContent(weekly));
    expect(expandResource(out, ...window)[1]?.reminderMinutes).toBe(30);
  });

  it('a series made a single event drops its exclusions and exceptions', () => {
    const out = applyEdit(weekly, { recurrence: null });
    expect(seriesMarkers(out)).toBe(0);
    expect(expandResource(out, ...window)).toHaveLength(1);
  });

  it('switching a series to all-day keeps its exclusions by day', () => {
    const out = applyEdit(weekly, { allDay: true, start: '2026-03-10', end: '2026-03-11' });
    const days = expandResource(out, ...window).map((o) => o.start);
    expect(days).not.toContain('2026-03-24');
    expect(days).toContain('2026-03-31');
    expect(out).toContain('EXDATE;VALUE=DATE:20260324');
  });

  it("an attendee's own edit keeps the organizer's SEQUENCE", () => {
    const out = applyEdit(weekly, { reminderMinutes: 5 }, { asAttendee: true });
    expect(vevents(out)[0]?.getFirstPropertyValue('sequence')).toBe(2);
    expect(vevents(applyEdit(weekly, { reminderMinutes: 5 }))[0]?.getFirstPropertyValue('sequence')).toBe(3);
  });
});

describe('removeOccurrence and occurrenceOnly', () => {
  const weekly = fixture('weekly-zurich.ics');

  it('excludes one occurrence of a series', () => {
    const out = removeOccurrence(weekly, '2026-03-17T09:00:00');
    expect(out).not.toBeNull();
    const starts = expandResource(out as string, at('2026-03-01T00:00:00Z'), at('2026-05-01T00:00:00Z')).map(
      (o) => o.start,
    );
    expect(starts).not.toContain('2026-03-17T08:00:00.000Z');
    expect(starts).toHaveLength(5);
  });

  it('turns a moved exception into an exclusion of its slot', () => {
    const out = removeOccurrence(weekly, '2026-04-07T09:00:00') as string;
    expect(out).not.toContain('Standup (moved)');
    expect(out).toContain('EXDATE;TZID=Europe/Zurich:20260407T090000');
  });

  it('returns null when nothing is left', () => {
    const only = occurrenceOnly(weekly, '2026-03-17T09:00:00');
    // Without a series, the API names the occurrence in UTC (see expandResource).
    expect(removeOccurrence(only, '2026-03-17T08:00:00Z')).toBeNull();
  });

  it('builds the object of a CANCEL for one occurrence', () => {
    const only = occurrenceOnly(weekly, '2026-03-31T09:00:00');
    const events = vevents(only);
    expect(events).toHaveLength(1);
    expect(only).toContain('RECURRENCE-ID;TZID=Europe/Zurich:20260331T090000');
    expect(only).not.toContain('RRULE:FREQ=WEEKLY');
    const cancel = itipMessage(only, 'CANCEL');
    expect(cancel).toContain('METHOD:CANCEL');
    expect(cancel).toContain('STATUS:CANCELLED');
    expect(cancel).toContain('SEQUENCE:3');
    expect(cancel).not.toContain('VALARM');
  });
});

describe('invitations (iTIP)', () => {
  const request = fixture('outlook-romance.ics');

  it('reads who organizes and who is invited', () => {
    expect(inviteInfo(request)).toEqual({
      organizer: 'carla@partner.example.com',
      attendees: ['theo@example.org'],
      summary: 'Revue trimestrielle',
      uid: '040000008200E00074C5B7101A82E00800000000A0B1C2D3E4F5A60100000000000000001000000012345678',
    });
    expect(itipObjects(request, ['Theo@Example.org'])).toMatchObject({
      method: 'REQUEST',
      events: [
        {
          recurrenceId: null,
          sequence: 0,
          stamp: at('2026-11-10T09:15:00Z'),
          cancelled: false,
          organizer: { email: 'carla@partner.example.com', name: 'Carla Diaz' },
          me: { email: 'theo@example.org', status: 'NEEDS-ACTION' },
        },
      ],
    });
  });

  it('keys an occurrence by its UTC instant, whoever wrote it', () => {
    const { events } = itipObjects(fixture('cancel-occurrence.ics'), ['bob@example.net']);
    expect(events[0]).toMatchObject({
      recurrenceId: '2026-03-17T08:00:00.000Z',
      cancelled: true,
      sequence: 3,
    });
  });

  it('answers an invitation and builds the REPLY with only the one answering', () => {
    const { ical, email } = setInviteReply(request, ['theo@example.org'], 'ACCEPTED');
    expect(email).toBe('theo@example.org');
    expect(ical).not.toContain('METHOD:');
    expect(ical).toContain('PARTSTAT=ACCEPTED');
    const reply = replyMessage(ical, email);
    expect(reply).toContain('METHOD:REPLY');
    expect(reply.match(/^ATTENDEE/gm)).toHaveLength(1);
    expect(() => setInviteReply(request, ['nobody@example.org'], 'ACCEPTED')).toThrow(CalendarNotFoundError);
  });

  it('sets the answer on every component of a calendar copy', () => {
    const { ical } = setReply(fixture('weekly-zurich.ics'), ['bob@example.net'], 'DECLINED');
    expect(ical.match(/PARTSTAT=DECLINED/g)).toHaveLength(2);
    expect(ical).not.toMatch(/RSVP=TRUE[^\r\n]*bob@example.net/);
  });

  it('knows an answer already given, on every component', () => {
    const mine = ['Bob@example.net'];
    const copy = fixture('weekly-zurich.ics');
    const { ical } = setReply(copy, mine, 'DECLINED');
    expect(hasReplied(copy, mine, 'DECLINED')).toBe(false);
    expect(hasReplied(ical, mine, 'DECLINED')).toBe(true);
    expect(hasReplied(ical.replace('PARTSTAT=DECLINED', 'PARTSTAT=ACCEPTED'), mine, 'DECLINED')).toBe(false);
    expect(hasReplied(ical, ['nobody@example.net'], 'DECLINED')).toBe(false);
  });

  it('a CANCEL to removed attendees keeps the organizer', () => {
    const out = itipMessage(fixture('weekly-zurich.ics'), 'CANCEL', { only: ['bob@example.net'] });
    const master = vevents(out)[0];
    expect(master?.getAllProperties('attendee').map((p) => String(p.getFirstValue()))).toEqual([
      'mailto:ann@example.org',
      'mailto:bob@example.net',
    ]);
  });

  it("merges a newer invitation over the calendar copy and keeps the user's alarms", () => {
    const existing = applyEdit(
      request.replace('METHOD:REQUEST\r\n', ''),
      { reminderMinutes: 20 },
      { asAttendee: true },
    );
    const newer = request.replace('SEQUENCE:0', 'SEQUENCE:1').replace('LOCATION:Teams', 'LOCATION:Room 2');
    const merged = mergeInvite(existing, newer);
    expect(merged).not.toContain('METHOD:');
    expect(merged).toContain('LOCATION:Room 2');
    expect(merged).toContain('TRIGGER:-PT20M');
  });

  it('shows the next occurrence an invitation is about', () => {
    const next = nextOccurrence(fixture('weekly-zurich.ics'), null, at('2026-04-01T00:00:00Z'));
    expect(next?.start).toBe('2026-04-08T08:00:00.000Z');
    expect(nextOccurrence(request, null, at('2027-01-01T00:00:00Z'))).toBeNull();
  });
});

describe('setSeriesRecurrence', () => {
  const series = (...rules: string[]) =>
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//test//EN',
      'BEGIN:VEVENT',
      'UID:series-1',
      'DTSTAMP:20990101T000000Z',
      'DTSTART:20990302T090000Z',
      'DTEND:20990302T100000Z',
      'SUMMARY:Standup',
      ...rules,
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
  const window = [at('2099-03-01T00:00:00Z'), at('2099-07-01T00:00:00Z')] as const;
  const starts = (ics: string) => expandResource(ics, ...window).map((o) => o.start.slice(0, 10));

  it('writes a rule the editor holds, weekdays included', () => {
    const out = setSeriesRecurrence(series('RRULE:FREQ=DAILY;COUNT=3'), {
      freq: 'WEEKLY',
      interval: 1,
      byDay: [{ n: null, day: 'TU' }],
      count: 2,
    });
    expect(starts(out)).toEqual(['2099-03-03', '2099-03-10']);
  });

  it.each([
    ['BYSETPOS', ['RRULE:FREQ=MONTHLY;COUNT=3;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1']],
    [
      'several RRULEs',
      ['RRULE:FREQ=MONTHLY;COUNT=2;BYMONTHDAY=2', 'RRULE:FREQ=MONTHLY;COUNT=2;BYMONTHDAY=20'],
    ],
    ['an RDATE', ['RRULE:FREQ=WEEKLY;COUNT=2', 'RDATE:20990320T090000Z']],
    ['an EXRULE', ['RRULE:FREQ=DAILY;COUNT=10', 'EXRULE:FREQ=WEEKLY;BYDAY=SA,SU']],
  ])('refuses to replace a rule with %s, and leaves the event as it was', (_, rules) => {
    const ics = series(...rules);
    const copy = `${ics}`;
    expect(seriesRecurrence(ics).rule).toBeNull();
    for (const rule of [{ freq: 'MONTHLY' as const, interval: 1 }, null]) {
      let err: unknown;
      try {
        setSeriesRecurrence(ics, rule);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(CalendarCodeError);
      expect((err as CalendarCodeError).code).toBe('rule_not_editable');
    }
    expect(ics).toBe(copy);
    expect(starts(ics).length).toBeGreaterThan(1);
  });

  it('gives a rule to an event that had none', () => {
    const out = setSeriesRecurrence(series(), { freq: 'DAILY', interval: 1, count: 2 });
    expect(starts(out)).toEqual(['2099-03-02', '2099-03-03']);
  });
});

describe('expanding a window far from the start of a series', () => {
  const series = (dtstart: string, rule: string, extra = '') =>
    `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//x//EN\r\nBEGIN:VEVENT\r\nUID:far\r\nDTSTAMP:20180101T000000Z\r\nSUMMARY:S\r\n${dtstart}\r\nDTEND${dtstart.slice(7, 8) === ';' ? dtstart.slice(7).replace(/:\d{8}T\d{6}$/, '') : ''}:${dtstart.includes('T') ? '20180103T093000' : '20180104'}\r\nRRULE:${rule}\r\n${extra}END:VEVENT\r\nEND:VCALENDAR\r\n`;
  const ZURICH = 'DTSTART;TZID=Europe/Zurich:20180103T083000';
  const cases: [string, string, string, string?][] = [
    ['daily', 'DTSTART:20180103T083000Z', 'FREQ=DAILY'],
    ['every third day', 'DTSTART:20180103T083000Z', 'FREQ=DAILY;INTERVAL=3'],
    [
      'weekly on three days, started on the middle one',
      'DTSTART:20180103T083000Z',
      'FREQ=WEEKLY;BYDAY=MO,WE,FR',
    ],
    ['fortnightly in Zurich across the clock changes', ZURICH, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;WKST=SU'],
    [
      'daily in Zurich with an end and an exception',
      ZURICH,
      'FREQ=DAILY;UNTIL=20270301T000000Z',
      'EXDATE;TZID=Europe/Zurich:20260110T083000\r\n',
    ],
    ['all-day weekly', 'DTSTART;VALUE=DATE:20180103', 'FREQ=WEEKLY;BYDAY=WE,SA'],
  ];
  const windows = ['2025-03-20', '2026-03-28', '2026-10-24', '2026-12-31'];
  for (const [name, dtstart, rule, extra] of cases) {
    it(`gives a window of a ${name} series what walking from its start gives`, () => {
      const ics = series(dtstart, rule, extra);
      for (const day of windows) {
        const from = at(`${day}T00:00:00Z`);
        const to = from + 40 * 86400000;
        // Starting a window before the 8-day margin allows no shift: the plain walk from DTSTART.
        const walked = expandResource(ics, at('2018-01-01T00:00:00Z'), to).filter(
          (o) => Date.parse(o.end) > from || o.allDay,
        );
        const direct = expandResource(ics, from, to);
        const ids = (l: typeof direct) => l.map((o) => o.recurrenceId);
        expect(ids(direct).length).toBeGreaterThan(0);
        expect(ids(direct)).toEqual(
          ids(walked.filter((o) => direct.some((d) => d.recurrenceId === o.recurrenceId))),
        );
        expect(ids(direct)).toEqual(ids(expandResource(ics, from, to, { maxIterations: 1e9 })));
      }
    });
  }

  it('walks a daily series of 2018 in a few steps when the window is in 2026', () => {
    const ics = series('DTSTART:20180103T083000Z', 'FREQ=DAILY');
    const from = at('2026-12-15T00:00:00Z');
    // 20 occurrences are allowed: the walk from DTSTART would need 3 000 and stop short of the window.
    const found = expandResource(ics, from, from + 7 * 86400000, { maxIterations: 20 });
    expect(found.length).toBeGreaterThanOrEqual(7);
  });
});
