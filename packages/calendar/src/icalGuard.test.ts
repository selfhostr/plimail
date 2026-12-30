// Every shape of text whose numbers or repetitions ical.js, or a reader here, would follow for seconds or for
// ever. The limits are wide: each of these takes milliseconds, and took from several seconds to no end.
import ICAL from 'ical.js';
import { describe, expect, it } from 'vitest';
import {
  buildEvent,
  eventLoopYielder,
  eventTimes,
  expandResource,
  expandResourceAsync,
  importPreview,
  inviteInfo,
  itipObjects,
  nextOccurrence,
  type Occurrence,
  remindersBetween,
  resourceInfo,
  seriesRecurrence,
  splitSeries,
  truncateSeries,
} from './icalEvents.ts';
import { MAX_DATES, MAX_PARAMETERS } from './icalGuard.ts';
import { splitImport, splitImportAsync } from './icsImport.ts';
import { describeInvite } from './mailInvites.ts';
import { fixture } from './testing/fixtures.ts';
import { parseVCard } from './vcard.ts';

// The shared runners of GitHub are several times slower on a busy day.
const LIMIT_MS = process.env.GITHUB_ACTIONS ? 10_000 : 3000;
const at = (iso: string) => Date.parse(iso);
const FROM = at('2026-03-01T00:00:00Z');
const TO = at('2026-04-01T00:00:00Z');

const cal = (...lines: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//x//EN', ...lines, 'END:VCALENDAR', ''].join('\r\n');
const event = (...lines: string[]) => [
  'BEGIN:VEVENT',
  'UID:one',
  'DTSTAMP:20260101T000000Z',
  'SUMMARY:Meeting',
  ...(lines.some((l) => l.startsWith('DTSTART'))
    ? []
    : ['DTSTART:20260310T090000Z', 'DTEND:20260310T100000Z']),
  ...lines,
  'END:VEVENT',
];
const zone = (...rule: string[]) => [
  'BEGIN:VTIMEZONE',
  'TZID:Custom Zone',
  'BEGIN:STANDARD',
  'DTSTART:20200101T000000',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  ...rule,
  'END:STANDARD',
  'END:VTIMEZONE',
];
const ZONED = ['DTSTART;TZID=Custom Zone:20260310T090000', 'DTEND;TZID=Custom Zone:20260310T100000'];

function timed<T>(fn: () => T): T {
  const since = performance.now();
  const out = fn();
  expect(performance.now() - since).toBeLessThan(LIMIT_MS);
  return out;
}
/** The same, for a text that may be refused: what matters is that it ends, and how. */
function endsSoon(fn: () => unknown): unknown {
  return timed(() => {
    try {
      return fn();
    } catch (err) {
      return err;
    }
  });
}

describe('INTERVAL', () => {
  for (const freq of ['SECONDLY', 'MINUTELY', 'HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']) {
    it(`refuses a ${freq} rule past the largest interval and keeps the first occurrence`, () => {
      const ics = cal('METHOD:REQUEST', ...event(`RRULE:FREQ=${freq};INTERVAL=300000000`));
      const occ = timed(() => expandResource(ics, FROM, TO));
      expect(occ.map((o) => [o.start, o.end, o.summary])).toEqual([
        ['2026-03-10T09:00:00.000Z', '2026-03-10T10:00:00.000Z', 'Meeting'],
      ]);
      // Shown as a rule the web does not edit, and left in the resource as it was.
      expect(occ[0]).toMatchObject({ isRecurring: true, recurrence: null, recurrenceCustom: true });
      expect(timed(() => seriesRecurrence(ics))).toEqual({ rule: null, exceptions: [] });
      expect(timed(() => resourceInfo(ics))?.rangeStart).toEqual(new Date('2026-03-09T09:00:00Z'));
      expect(timed(() => describeInvite(ics))).toMatchObject({ uid: 'one', method: 'REQUEST' });
      expect(timed(() => nextOccurrence(ics, null, FROM))?.start).toBe('2026-03-10T09:00:00.000Z');
      expect(timed(() => importPreview(ics))).toMatchObject({ recurring: true });
      expect(timed(() => truncateSeries(ics, '2026-03-10T09:00:00Z'))).toBeNull();
      expect(
        timed(() => expandResource(ics, at('2030-01-01T00:00:00Z'), at('2031-01-01T00:00:00Z'))),
      ).toEqual([]);
    });
  }

  it('keeps the first occurrence with an interval of more digits than a number holds', () => {
    const ics = cal(...event(`RRULE:FREQ=DAILY;INTERVAL=${'9'.repeat(400)}`));
    expect(timed(() => expandResource(ics, FROM, TO))).toHaveLength(1);
  });

  it('keeps the exceptions and the extra dates of a refused rule', () => {
    const ics = cal(
      ...event('RRULE:FREQ=WEEKLY;INTERVAL=300000000', 'RDATE:20260320T090000Z'),
      ...event('RECURRENCE-ID:20260320T090000Z', 'DTSTART:20260321T090000Z', 'DTEND:20260321T100000Z'),
    );
    const occ = timed(() => expandResource(ics, FROM, TO));
    expect(occ.map((o) => o.start).sort()).toEqual(['2026-03-10T09:00:00.000Z', '2026-03-21T09:00:00.000Z']);
  });

  it('still rings the reminder of the first occurrence', async () => {
    const alarm = ['BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'END:VALARM'];
    const ics = cal(...event('RRULE:FREQ=WEEKLY;INTERVAL=300000000', ...alarm));
    const since = performance.now();
    const due = await remindersBetween(ics, FROM, TO);
    expect(performance.now() - since).toBeLessThan(LIMIT_MS);
    expect(due.map((d) => d.at)).toEqual(['2026-03-10T08:45:00.000Z']);
  });

  it('follows the largest interval, and charges the days it adds', () => {
    const daily = cal(...event('RRULE:FREQ=DAILY;INTERVAL=9999'));
    const next = at('2026-03-10T09:00:00Z') + 9999 * 86400000;
    expect(timed(() => expandResource(daily, next - 1, next + 1)).map((o) => Date.parse(o.start))).toEqual([
      next,
    ]);
    // No date ever matches: thousands of candidates, 70 000 days apart each.
    const never = cal(...event('RRULE:FREQ=WEEKLY;INTERVAL=9999;BYMONTH=2;BYWEEKNO=30'));
    endsSoon(() => expandResource(never, FROM, at('2090-01-01T00:00:00Z')));
  });

  it('ends a monthly rule whose interval only falls on months without its day', () => {
    // 4 800 months are 400 years, after which the calendar repeats: every February has four Mondays.
    const ics = cal(
      ...event(
        'DTSTART:20260202T090000Z',
        'DTEND:20260202T100000Z',
        'RRULE:FREQ=MONTHLY;INTERVAL=4800;BYDAY=5MO',
      ),
    );
    endsSoon(() => expandResource(ics, FROM, TO));
    expect(timed(() => resourceInfo(ics))).not.toBeNull();
  });
});

describe('BYxxx', () => {
  const ranks = Array.from({ length: 53 }, (_, i) => i + 1);
  const days = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
  const everyDay = days.flatMap((d) => [
    d,
    `+${d}`,
    `-${d}`,
    ...ranks.flatMap((n) => [`${n}${d}`, `+${n}${d}`, `-${n}${d}`]),
  ]);

  for (const freq of ['MONTHLY', 'YEARLY', 'WEEKLY']) {
    it(`keeps the first occurrence of a ${freq} rule with more BYDAY values than a rule can use`, () => {
      const ics = cal(...event(`RRULE:FREQ=${freq};BYDAY=${everyDay.join(',')};BYSETPOS=300`));
      const occ = timed(() => expandResource(ics, FROM, at('2027-03-01T00:00:00Z')));
      expect(occ.map((o) => o.start)).toEqual(['2026-03-10T09:00:00.000Z']);
    });
  }

  it('ends a yearly rule laid out in full for years without a match', () => {
    const plain = days.flatMap((d) => [d, `+${d}`, `-${d}`]).join(',');
    const ics = cal(...event(`RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30,31;BYDAY=${plain}`));
    endsSoon(() => expandResource(ics, FROM, TO));
  });

  it('gives an empty yearly rule no occurrence after one cycle of the calendar, as after 18 000 years', () => {
    const ics = cal(...event('RRULE:FREQ=YEARLY;BYWEEKNO=20'));
    let laidOut = 0;
    const proto = ICAL.RecurIterator.prototype as unknown as { expand_year_days(y: number): number };
    const kept = proto.expand_year_days;
    proto.expand_year_days = function (year) {
      laidOut++;
      return kept.call(this, year);
    };
    try {
      expect(expandResource(ics, FROM, TO)).toEqual([]);
    } finally {
      proto.expand_year_days = kept;
    }
    expect(laidOut).toBeLessThan(1000);
  });
});

describe('VTIMEZONE', () => {
  it('reads a zone with a refused interval by its first transition', () => {
    const ics = cal(...zone('RRULE:FREQ=WEEKLY;INTERVAL=300000000'), ...event(...ZONED));
    expect(timed(() => expandResource(ics, FROM, TO))[0]?.start).toBe('2026-03-10T08:00:00.000Z');
    expect(timed(() => resourceInfo(ics))?.uid).toBe('one');
    expect(timed(() => itipObjects(ics)).events).toHaveLength(1);
  });

  // A definition just under the steps one zone may take, different for each `n`.
  const costly = (n: number) => [
    'BEGIN:VTIMEZONE',
    `TZID:Zone ${n}`,
    'BEGIN:STANDARD',
    `DTSTART:2016${String((n % 12) + 1).padStart(2, '0')}${String((n % 28) + 1).padStart(2, '0')}T000000`,
    'TZOFFSETFROM:+0200',
    'TZOFFSETTO:+0100',
    'RRULE:FREQ=DAILY',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];
  const many = Array.from({ length: 30 }, (_, n) => costly(n)).flat();
  const countingRules = (fn: () => unknown): number => {
    const proto = ICAL.RecurIterator.prototype as unknown as { next(...a: unknown[]): unknown };
    const kept = proto.next;
    let calls = 0;
    proto.next = function (...args) {
      calls++;
      return kept.apply(this, args);
    };
    try {
      fn();
    } finally {
      proto.next = kept;
    }
    return calls;
  };

  it('does not expand the zones no event needs', () => {
    const ics = cal(...many, ...event());
    expect(countingRules(() => itipObjects(ics))).toBe(0);
    expect(countingRules(() => resourceInfo(ics))).toBe(0);
    expect(countingRules(() => nextOccurrence(ics, null, FROM))).toBe(0);
  });

  it('gives the zones of an object one budget together, and holds that against none of them', () => {
    const last = zone('RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=-1SU');
    const needing = Array.from({ length: 30 }, (_, n) =>
      event(`RECURRENCE-ID;TZID=Zone ${n}:20260310T090000`, `DTSTART;TZID=Zone ${n}:20260310T090000`),
    ).flat();
    const ics = cal(...many, ...last, ...needing, ...event(...ZONED));
    for (const read of [resourceInfo, itipObjects, (s: string) => expandResource(s, FROM, TO)]) {
      let err: unknown;
      const calls = countingRules(() => {
        err = endsSoon(() => read(ics));
      });
      expect(err).toMatchObject({ name: 'CostlyRecurrenceError' });
      expect(calls).toBeLessThan(12_000);
    }
    expect(resourceInfo(cal(...last, ...event(...ZONED)))?.uid).toBe('one');
    expect(resourceInfo(cal(...costly(29), ...event('DTSTART;TZID=Zone 29:20260310T090000')))?.uid).toBe(
      'one',
    );
  });

  it('does not lay a zone out for eight thousand years', () => {
    const far = ['DTSTART;TZID=Custom Zone:99980310T090000', 'DTEND;TZID=Custom Zone:99980310T100000'];
    const ics = cal(...zone('RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU'), ...event(...far));
    expect(timed(() => resourceInfo(ics))?.uid).toBe('one');
    expect(
      timed(() => expandResource(ics, at('9998-01-01T00:00:00Z'), at('9999-01-01T00:00:00Z'))),
    ).toHaveLength(1);
  });

  it('keeps a shared zone right for the next event after one it could not be expanded for', () => {
    const rules = [
      'BEGIN:VTIMEZONE',
      'TZID:Romance Standard Time',
      'BEGIN:STANDARD',
      'DTSTART:16010101T030000',
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0100',
      'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10',
      'END:STANDARD',
      'BEGIN:DAYLIGHT',
      'DTSTART:16010101T020000',
      'TZOFFSETFROM:+0100',
      'TZOFFSETTO:+0200',
      'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3',
      'END:DAYLIGHT',
      'END:VTIMEZONE',
    ];
    const on = (date: string) =>
      cal(
        ...rules,
        ...event(
          `DTSTART;TZID=Romance Standard Time:${date}T090000`,
          `DTEND;TZID=Romance Standard Time:${date}T100000`,
        ),
      );
    endsSoon(() => resourceInfo(on('99980710')));
    for (const [date, start] of [
      ['20260710', '2026-07-10T07:00:00.000Z'],
      ['20260110', '2026-01-10T08:00:00.000Z'],
      ['20350710', '2035-07-10T07:00:00.000Z'],
    ] as const) {
      const day = Date.parse(start);
      expect(expandResource(on(date), day - 86400000, day + 86400000).map((o) => o.start)).toEqual([start]);
    }
  });

  it('refuses a TZID with thousands of segments as an unknown zone', () => {
    const id = 'a/'.repeat(20_000);
    const ics = cal(...event(`DTSTART;TZID=${id}:20260310T090000`, 'DURATION:PT1H'));
    expect(timed(() => expandResource(ics, FROM, TO))[0]?.start).toBe('2026-03-10T09:00:00.000Z');
  });
});

describe('dates and durations', () => {
  it('stores no end for a DURATION no date can hold', () => {
    const ics = cal(...event('DTSTART:20260310T090000Z', 'DURATION:P99999999999W'));
    expect(timed(() => resourceInfo(ics))).toMatchObject({ uid: 'one', rangeEnd: null });
  });

  it('does not walk a DURATION month by month when it splits a series', () => {
    const ics = cal(
      ...event(
        'DTSTART:20260310T090000Z',
        'DTEND:20260310T100000Z',
        'DURATION:P9999999999W',
        'RRULE:FREQ=DAILY',
      ),
    );
    endsSoon(() => splitSeries(ics, { summary: 'x' }, { recurrenceId: '2026-03-12T09:00:00Z' }));
  });

  for (const name of ['EXDATE', 'RDATE']) {
    it(`refuses a resource with more ${name} values than it may hold, in a list or line by line`, () => {
      const date = (i: number) =>
        new Date(at('2090-01-01T00:00:00Z') - i * 3600_000).toISOString().replace(/[-:]|\.000/g, '');
      const list = Array.from({ length: 60_000 }, (_, i) => date(i));
      for (const lines of [[`${name}:${list.join(',')}`], list.slice(0, 20_000).map((d) => `${name}:${d}`)]) {
        const ics = cal(...event('RRULE:FREQ=DAILY', ...lines));
        for (const read of [resourceInfo, eventTimes, (s: string) => expandResource(s, FROM, TO)]) {
          expect(endsSoon(() => read(ics))).toMatchObject({ name: 'CostlyRecurrenceError' });
        }
      }
      expect(MAX_DATES).toBeGreaterThanOrEqual(10_000);
    });
  }

  it('takes a series with hundreds of excluded dates', () => {
    const gone = Array.from(
      { length: 400 },
      (_, i) => new Date(at('2024-01-02T09:00:00Z') + i * 2 * 86400000),
    );
    const ics = cal(
      ...event(
        'DTSTART:20240101T090000Z',
        'DTEND:20240101T100000Z',
        'RRULE:FREQ=DAILY',
        ...gone.map((d) => `EXDATE:${d.toISOString().replace(/[-:]|\.000/g, '')}`),
      ),
    );
    expect(expandResource(ics, at('2024-01-01T00:00:00Z'), at('2024-01-31T00:00:00Z'))).toHaveLength(15);
  });
});

describe('repetition', () => {
  it('refuses a line with thousands of parameters', () => {
    const ics = cal(...event(`X-A${';a=b'.repeat(400_000)}:x`));
    expect(endsSoon(() => resourceInfo(ics))).toBeInstanceOf(Error);
    const fine = Array.from({ length: MAX_PARAMETERS - 1 }, (_, i) => `;X-${i}=b`).join('');
    expect(resourceInfo(cal(...event(`X-A${fine}:x`)))?.uid).toBe('one');
  });

  it('reads one very long folded line', () => {
    const ics = cal(...event(`DESCRIPTION:${'word\\, '.repeat(20)}${'\r\n x'.repeat(300_000)}`));
    expect(timed(() => expandResource(ics, FROM, TO))[0]?.description).toHaveLength(120 + 300_000);
  });

  it('refuses an object of hundreds of thousands of lines', () => {
    const many = cal('BEGIN:VEVENT\r\nEND:VEVENT\r\n'.repeat(200_000).trimEnd());
    expect(endsSoon(() => itipObjects(many))).toMatchObject({ name: 'CostlyRecurrenceError' });
  });

  it('refuses an event with thousands of rules', () => {
    const ics = cal(...event(...Array.from({ length: 20_000 }, () => 'RRULE:FREQ=DAILY')));
    expect(endsSoon(() => expandResource(ics, FROM, at('2027-03-01T00:00:00Z')))).toMatchObject({
      name: 'CostlyRecurrenceError',
    });
  });

  it('lists tens of thousands of guests', () => {
    const guests = Array.from({ length: 60_000 }, (_, i) => `ATTENDEE:mailto:guest-number-${i}@example.org`);
    expect(timed(() => inviteInfo(cal(...event(...guests)))).attendees).toHaveLength(60_000);
  });

  it('does not give the guests of a large event back thousands of times', () => {
    const guests = Array.from({ length: 5000 }, (_, i) => `ATTENDEE:mailto:g${i}@example.org`);
    const ics = cal(...event('RRULE:FREQ=MINUTELY', ...guests));
    const out = endsSoon(() => expandResource(ics, FROM, TO));
    const people = Array.isArray(out) ? new Set((out as Occurrence[]).map((o) => o.attendees)).size : 0;
    expect(people).toBeLessThanOrEqual(1);
    expect(expandResource(ics, FROM, at('2026-03-10T09:05:00Z'))).toHaveLength(5);
  });

  it('reads the absolute alarms of an event once, not once each', async () => {
    const alarm = [
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER;VALUE=DATE-TIME:20260310T080000Z',
      'END:VALARM',
    ];
    const ics = cal(...event(...Array.from({ length: 4000 }, () => alarm).flat()));
    const since = performance.now();
    const due = await remindersBetween(ics, FROM, TO);
    expect(performance.now() - since).toBeLessThan(LIMIT_MS);
    expect(due).toHaveLength(1);
  });

  it('reads a vCard line with thousands of TYPE parameters', () => {
    const card = `BEGIN:VCARD\r\nUID:a\r\nEMAIL${';TYPE=home'.repeat(100_000)}:a@example.org\r\nEND:VCARD`;
    expect(timed(() => parseVCard(card)).emails).toEqual([
      { value: 'a@example.org', type: 'home', primary: true },
    ]);
  });
});

describe('an import', () => {
  const file = (events: number, zoneLines: string[] = []) =>
    cal(
      ...zoneLines,
      ...Array.from({ length: events }, (_, i) => [
        'BEGIN:VEVENT',
        `UID:u${i}`,
        zoneLines.length ? 'DTSTART;TZID=Custom Zone:20260310T090000' : 'DTSTART:20260310T090000Z',
        'RRULE:FREQ=DAILY;BYMONTH=3',
        'END:VEVENT',
      ]).flat(),
    );

  it('gives the event loop back, and the same entries', async () => {
    const ics = file(300);
    let pauses = 0;
    const entries = await splitImportAsync(ics, async () => {
      pauses++;
    });
    expect(entries).toEqual(splitImport(ics));
    expect(pauses).toBe(300);
    expect((await splitImportAsync(ics, eventLoopYielder())).length).toBe(300);
  });

  it('does not copy one large zone into thousands of events', () => {
    const large = zone(...Array.from({ length: 9000 }, (_, i) => `X-PADDING-${i}:${'x'.repeat(80)}`));
    const entries = splitImport(file(80, large));
    expect(entries.filter((e) => e.ok).length).toBeGreaterThan(0);
    const copied = entries.reduce((n, e) => n + (e.ok ? e.ical.length : 0), 0);
    expect(copied).toBeLessThan(60_000_000);
  });
});

describe('ordinary calendars', () => {
  it('reads the fixtures and an event of its own as before', async () => {
    const { ical } = buildEvent({
      summary: 'Standup',
      start: '2026-03-10T08:00:00Z',
      end: '2026-03-10T08:15:00Z',
      timezone: 'Europe/Zurich',
      recurrence: { freq: 'WEEKLY', interval: 2 },
    });
    expect((await expandResourceAsync(ical, FROM, at('2026-05-01T00:00:00Z'))).map((o) => o.start)).toEqual([
      '2026-03-10T08:00:00.000Z',
      '2026-03-24T08:00:00.000Z',
      '2026-04-07T07:00:00.000Z',
      '2026-04-21T07:00:00.000Z',
    ]);
    expect(
      expandResource(fixture('outlook-romance.ics'), 0, at('2030-01-01T00:00:00Z')).length,
    ).toBeGreaterThan(0);
  });
});
