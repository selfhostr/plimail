// Scope `following`: a series cut at one occurrence (truncateSeries), or split into two (splitSeries).
import ICAL from 'ical.js';
import { describe, expect, it } from 'vitest';
import { CalendarNotFoundError } from './errors.ts';
import { expandResource, resourceInfo, splitSeries, truncateSeries } from './icalEvents.ts';
import { fixture } from './testing/fixtures.ts';

const at = (iso: string) => Date.parse(iso);
const root = (ics: string) => new ICAL.Component(ICAL.parse(ics) as unknown[]);
const vevents = (ics: string) => root(ics).getAllSubcomponents('vevent');
const starts = (ics: string, from = '2019-01-01T00:00:00Z', to = '2030-01-01T00:00:00Z') =>
  expandResource(ics, at(from), at(to))
    .map((o) => [o.start, o.summary])
    .sort(([a], [b]) => String(a).localeCompare(String(b)));

// What a CalDAV server checks of a resource (RFC 4791 4.1, RFC 5545 3.6.1): one UID for every VEVENT, the
// required properties, RRULE parts that go together, and a VTIMEZONE for every TZID used.
function expectValid(ics: string): void {
  const r = root(ics);
  const events = r.getAllSubcomponents('vevent');
  expect(events.length).toBeGreaterThan(0);
  expect(new Set(events.map((e) => e.getFirstPropertyValue('uid'))).size).toBe(1);
  const zones = new Set(r.getAllSubcomponents('vtimezone').map((z) => z.getFirstPropertyValue('tzid')));
  for (const e of events) {
    for (const name of ['uid', 'dtstamp', 'dtstart']) expect(e.hasProperty(name)).toBe(true);
    expect(e.hasProperty('dtend') && e.hasProperty('duration')).toBe(false);
    for (const prop of e.getAllProperties()) {
      const tzid = prop.getParameter('tzid');
      if (tzid) expect(zones.has(tzid)).toBe(true);
    }
    for (const rule of e.getAllProperties('rrule')) {
      const value = rule.getFirstValue() as InstanceType<typeof ICAL.Recur>;
      expect(Boolean(value.count && value.until)).toBe(false);
      // UNTIL in UTC for a series in a zone, a date for one of dates.
      const start = e.getFirstPropertyValue('dtstart') as InstanceType<typeof ICAL.Time>;
      if (value.until && e.getFirstProperty('dtstart')?.getParameter('tzid')) {
        expect(value.until.zone).toBe(ICAL.Timezone.utcTimezone);
      }
      if (value.until) expect(value.until.isDate).toBe(start.isDate);
    }
  }
  expect(resourceInfo(ics)).not.toBeNull();
}

const dailyUtc = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Test//EN',
  'BEGIN:VEVENT',
  'UID:daily-utc',
  'DTSTAMP:20260501T000000Z',
  'SEQUENCE:4',
  'SUMMARY:Daily',
  'DTSTART:20260601T100000Z',
  'DTEND:20260601T103000Z',
  'RRULE:FREQ=DAILY;COUNT=10',
  'EXDATE:20260603T100000Z',
  'EXDATE:20260608T100000Z',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:daily-utc',
  'DTSTAMP:20260501T000000Z',
  'RECURRENCE-ID:20260602T100000Z',
  'SUMMARY:Daily (early)',
  'DTSTART:20260602T090000Z',
  'DTEND:20260602T093000Z',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:daily-utc',
  'DTSTAMP:20260501T000000Z',
  'RECURRENCE-ID:20260607T100000Z',
  'SUMMARY:Daily (late)',
  'DTSTART:20260607T150000Z',
  'DTEND:20260607T153000Z',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');

const allDayDaily = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Test//EN',
  'BEGIN:VEVENT',
  'UID:allday-daily',
  'DTSTAMP:20260501T000000Z',
  'SUMMARY:Trip',
  'DTSTART;VALUE=DATE:20260601',
  'DTEND;VALUE=DATE:20260602',
  'RRULE:FREQ=DAILY;COUNT=5',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');

describe('truncateSeries', () => {
  const weekly = fixture('weekly-zurich.ics');

  it('ends a weekly series in a zone before the occurrence, across DST, and drops what came after', () => {
    // 31 March is after the switch to summer time; the last one kept is 17 March, 09:00 CET.
    const out = truncateSeries(weekly, '2026-03-31T09:00:00') as string;
    expectValid(out);
    expect(out).toContain('RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260317T080000Z');
    // The exclusion before the cut stays; the exceptions after it (moved 7 April, cancelled 14 April) go.
    expect(out).toContain('EXDATE;TZID=Europe/Zurich:20260324T090000');
    expect(vevents(out)).toHaveLength(1);
    expect(out).not.toContain('Standup (moved)');
    expect(vevents(out)[0]?.getFirstPropertyValue('sequence')).toBe(3);
    expect(starts(out)).toEqual([
      ['2026-03-10T08:00:00.000Z', 'Standup, team Alpha'],
      ['2026-03-17T08:00:00.000Z', 'Standup, team Alpha'],
    ]);
  });

  it('keeps an exception before the cut and replaces COUNT by UNTIL', () => {
    const out = truncateSeries(dailyUtc, '2026-06-05T10:00:00Z') as string;
    expectValid(out);
    expect(out).toContain('RRULE:FREQ=DAILY;UNTIL=20260604T100000Z');
    expect(out).not.toContain('COUNT');
    expect(out).toContain('EXDATE:20260603T100000Z');
    expect(out).not.toContain('20260608T100000Z');
    expect(out).toContain('Daily (early)');
    expect(out).not.toContain('Daily (late)');
    expect(starts(out)).toEqual([
      ['2026-06-01T10:00:00.000Z', 'Daily'],
      ['2026-06-02T09:00:00.000Z', 'Daily (early)'],
      ['2026-06-04T10:00:00.000Z', 'Daily'],
    ]);
  });

  it('writes UNTIL as a floating time for a floating series', () => {
    const out = truncateSeries(fixture('floating-daily.ics'), '2026-01-09T07:00:00') as string;
    expectValid(out);
    expect(out).toContain('RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20260107T070000\r');
    expect(expandResource(out, at('2026-01-01T00:00:00Z'), at('2026-02-01T00:00:00Z'))).toHaveLength(2);
  });

  it('writes UNTIL as a date for a series of dates', () => {
    const out = truncateSeries(fixture('birthday-allday.ics'), '2028-02-29') as string;
    expectValid(out);
    expect(out).toMatch(/RRULE:FREQ=YEARLY;UNTIL=\d{8}\r/);
    const kept = starts(out).map(([s]) => String(s));
    expect(kept[0]).toBe('2020-02-29');
    expect(kept).toContain('2024-02-29');
    expect(kept.every((s) => s < '2028-02-29')).toBe(true);
  });

  it('keeps an earlier UNTIL', () => {
    const out = truncateSeries(fixture('weekly-zurich.ics'), '2026-04-21T09:00:00') as string;
    expect(out).toContain('UNTIL=20260414T070000Z');
    // The cancelled 14 April and the moved 7 April occurrences are before the cut and stay.
    expect(vevents(out)).toHaveLength(3);
  });

  it('leaves nothing when the occurrence is the first', () => {
    expect(truncateSeries(weekly, '2026-03-10T09:00:00')).toBeNull();
    expect(truncateSeries(weekly, '2026-03-10T08:00:00Z')).toBeNull();
  });

  it('refuses an occurrence the series does not have', () => {
    expect(() => truncateSeries(weekly, '2026-03-11T09:00:00')).toThrow(CalendarNotFoundError);
    // An excluded one is not an occurrence any more.
    expect(() => truncateSeries(weekly, '2026-03-24T09:00:00')).toThrow(CalendarNotFoundError);
    expect(() => truncateSeries(fixture('floating-daily.ics'), '2026-01-15T07:00:00')).toThrow(
      CalendarNotFoundError,
    );
  });
});

describe('splitSeries', () => {
  const weekly = fixture('weekly-zurich.ics');

  it('splits a daily series: the old one ends before, the new one takes the rest of COUNT', () => {
    const split = splitSeries(
      dailyUtc,
      { summary: 'Daily v2', allDay: false, start: '2026-06-05T10:00:00Z', end: '2026-06-05T10:30:00Z' },
      { recurrenceId: '2026-06-05T10:00:00Z' },
    );
    if (!split) throw new Error('expected a split');
    expectValid(split.before);
    expectValid(split.after);
    expect(split.before).toContain('UID:daily-utc');
    expect(split.before).toContain('RRULE:FREQ=DAILY;UNTIL=20260604T100000Z');
    expect(vevents(split.before)[0]?.getFirstPropertyValue('sequence')).toBe(5);
    expect(split.after).not.toContain('daily-utc');
    for (const v of vevents(split.after)) expect(v.getFirstPropertyValue('uid')).toBe(split.uid);
    expect(split.after).toContain('DTSTART:20260605T100000Z');
    expect(split.after).toContain('RRULE:FREQ=DAILY;COUNT=6');
    // The exclusion and the exception after the cut move to the new series; the ones before stay.
    expect(split.after).toContain('EXDATE:20260608T100000Z');
    expect(split.after).not.toContain('20260603T100000Z');
    expect(split.after).toContain('Daily (late)');
    expect(split.after).not.toContain('Daily (early)');
    expect([...starts(split.before), ...starts(split.after)]).toEqual([
      ['2026-06-01T10:00:00.000Z', 'Daily'],
      ['2026-06-02T09:00:00.000Z', 'Daily (early)'],
      ['2026-06-04T10:00:00.000Z', 'Daily'],
      ['2026-06-05T10:00:00.000Z', 'Daily v2'],
      ['2026-06-06T10:00:00.000Z', 'Daily v2'],
      ['2026-06-07T15:00:00.000Z', 'Daily (late)'],
      ['2026-06-09T10:00:00.000Z', 'Daily v2'],
      ['2026-06-10T10:00:00.000Z', 'Daily v2'],
    ]);
  });

  it('splits a weekly series in a zone and moves the following ones on their wall clock', () => {
    // 31 March 09:00 CEST becomes 08:30 CEST for it and every later Tuesday.
    const split = splitSeries(
      weekly,
      {
        allDay: false,
        start: '2026-03-31T06:30:00Z',
        end: '2026-03-31T07:00:00Z',
        timezone: 'Europe/Zurich',
      },
      { recurrenceId: '2026-03-31T09:00:00' },
    );
    if (!split) throw new Error('expected a split');
    expectValid(split.before);
    expectValid(split.after);
    expect(split.before).toContain('UNTIL=20260317T080000Z');
    expect(vevents(split.before)).toHaveLength(1);
    expect(split.after).toContain('DTSTART;TZID=Europe/Zurich:20260331T083000');
    expect(split.after).toContain('DTEND;TZID=Europe/Zurich:20260331T090000');
    expect(split.after).toContain('BEGIN:VTIMEZONE');
    // The exclusion of 24 March stays with the old series; the two exceptions move, renamed to the new slot.
    expect(split.after).not.toContain('EXDATE');
    expect(split.after).toContain('RECURRENCE-ID;TZID=Europe/Zurich:20260407T083000');
    expect(split.after).toContain('RECURRENCE-ID;TZID=Europe/Zurich:20260414T083000');
    expect(split.after).toContain('Standup (moved)');
    // The attendees are asked again for the new time; the old series keeps their answers.
    expect(split.after).toContain('PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:bob@example.net');
    expect(split.before).toContain('ATTENDEE;CN=Bob Roe;PARTSTAT=NEEDS-ACTION;RSVP=TRUE');
    expect(starts(split.after).map(([s]) => s)).toEqual([
      '2026-03-31T06:30:00.000Z',
      '2026-04-08T08:00:00.000Z',
      '2026-04-21T06:30:00.000Z',
      '2026-04-28T06:30:00.000Z',
    ]);
  });

  it('splits a series of dates', () => {
    const split = splitSeries(allDayDaily, { summary: 'Trip, part 2' }, { recurrenceId: '2026-06-03' });
    if (!split) throw new Error('expected a split');
    expectValid(split.before);
    expectValid(split.after);
    expect(split.before).toContain('RRULE:FREQ=DAILY;UNTIL=20260602');
    expect(split.after).toContain('DTSTART;VALUE=DATE:20260603');
    expect(split.after).toContain('DTEND;VALUE=DATE:20260604');
    expect(split.after).toContain('RRULE:FREQ=DAILY;COUNT=3');
    expect([...starts(split.before), ...starts(split.after)]).toEqual([
      ['2026-06-01', 'Trip'],
      ['2026-06-02', 'Trip'],
      ['2026-06-03', 'Trip, part 2'],
      ['2026-06-04', 'Trip, part 2'],
      ['2026-06-05', 'Trip, part 2'],
    ]);
  });

  it('gives the new series the rule the form sends', () => {
    const split = splitSeries(
      allDayDaily,
      { recurrence: { freq: 'WEEKLY', interval: 1, count: 2 } },
      { recurrenceId: '2026-06-04' },
    );
    if (!split) throw new Error('expected a split');
    expectValid(split.after);
    expect(starts(split.after).map(([s]) => s)).toEqual(['2026-06-04', '2026-06-11']);
    expect(starts(split.before).map(([s]) => s)).toEqual(['2026-06-01', '2026-06-02', '2026-06-03']);
  });

  it('leaves the whole series to an edit of all when the occurrence is the first', () => {
    expect(splitSeries(weekly, { summary: 'x' }, { recurrenceId: '2026-03-10T09:00:00' })).toBeNull();
  });

  it('refuses an occurrence the series does not have', () => {
    expect(() => splitSeries(weekly, { summary: 'x' }, { recurrenceId: '2026-03-12T09:00:00' })).toThrow(
      CalendarNotFoundError,
    );
  });
});
