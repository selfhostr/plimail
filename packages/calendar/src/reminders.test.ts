import { describe, expect, it } from 'vitest';
import { defaultReminderMs, REMINDER_REACH_MS, remindersBetween } from './icalEvents.ts';

const cal = (...events: string[][]) =>
  `${['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...events.flat(), 'END:VCALENDAR'].join('\r\n')}\r\n`;

const vevent = (props: string[], alarms: string[][] = []) => [
  'BEGIN:VEVENT',
  'UID:r1',
  'DTSTAMP:20990101T000000Z',
  'SUMMARY:Standup',
  ...props,
  ...alarms.flatMap((a) => [
    'BEGIN:VALARM',
    ...(a.some((l) => l.startsWith('ACTION')) ? [] : ['ACTION:DISPLAY']),
    ...a,
    'END:VALARM',
  ]),
  'END:VEVENT',
];

const ms = (iso: string) => Date.parse(iso);
const at = async (ics: string, from: string, to: string, tz?: string) =>
  (await remindersBetween(ics, ms(from), ms(to), { floatingTz: tz ?? null })).map((r) => r.at);

const ONE = ['DTSTART:20990301T090000Z', 'DTEND:20990301T100000Z'];

describe('remindersBetween', () => {
  it('gives a relative reminder due in the window, with the occurrence it belongs to', async () => {
    const ics = cal(vevent([...ONE, 'LOCATION:Room 1'], [['TRIGGER:-PT15M']]));
    expect(await remindersBetween(ics, ms('2099-03-01T00:00:00Z'), ms('2099-03-02T00:00:00Z'))).toEqual([
      {
        recurrenceId: null,
        summary: 'Standup',
        location: 'Room 1',
        allDay: false,
        start: '2099-03-01T09:00:00.000Z',
        end: '2099-03-01T10:00:00.000Z',
        at: '2099-03-01T08:45:00.000Z',
      },
    ]);
  });

  it('rings for a daily series started decades ago', async () => {
    const ics = cal(
      vevent(
        ['DTSTART;TZID=Europe/Zurich:19900101T090000', 'DURATION:PT15M', 'RRULE:FREQ=DAILY'],
        [['TRIGGER:-PT10M']],
      ),
    );
    expect(await at(ics, '2026-12-16T00:00:00Z', '2026-12-18T00:00:00Z')).toEqual([
      '2026-12-16T07:50:00.000Z',
      '2026-12-17T07:50:00.000Z',
    ]);
  });

  it('keeps the window half-open and finds a reminder whose event is past the window', async () => {
    const ics = cal(vevent(ONE, [['TRIGGER:-P2D']]));
    expect(await at(ics, '2099-02-27T09:00:00Z', '2099-02-27T09:01:00Z')).toEqual([
      '2099-02-27T09:00:00.000Z',
    ]);
    expect(await at(ics, '2099-02-27T08:00:00Z', '2099-02-27T09:00:00Z')).toEqual([]);
  });

  it('reads RELATED=END and a trigger after the start', async () => {
    const ics = cal(vevent(ONE, [['TRIGGER;RELATED=END:-PT5M'], ['TRIGGER:PT10M']]));
    expect(await at(ics, '2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z')).toEqual([
      '2099-03-01T09:10:00.000Z',
      '2099-03-01T09:55:00.000Z',
    ]);
  });

  it('expands a series, with an override that has its own alarm and an excluded date', async () => {
    const ics = cal(
      vevent([...ONE, 'RRULE:FREQ=DAILY;COUNT=4', 'EXDATE:20990303T090000Z'], [['TRIGGER:-PT10M']]),
      vevent(
        ['RECURRENCE-ID:20990302T090000Z', 'DTSTART:20990302T110000Z', 'DTEND:20990302T120000Z'],
        [['TRIGGER:-PT1H']],
      ),
    );
    const due = await remindersBetween(ics, ms('2099-03-01T00:00:00Z'), ms('2099-03-05T00:00:00Z'));
    expect(due.map((r) => [r.recurrenceId, r.at])).toEqual([
      ['2099-03-01T09:00:00Z', '2099-03-01T08:50:00.000Z'],
      ['2099-03-02T09:00:00Z', '2099-03-02T10:00:00.000Z'],
      ['2099-03-04T09:00:00Z', '2099-03-04T08:50:00.000Z'],
    ]);
  });

  it('puts an absolute reminder on its event, however far the event is', async () => {
    const ics = cal(vevent(ONE, [['TRIGGER;VALUE=DATE-TIME:20990101T080000Z']]));
    const due = await remindersBetween(ics, ms('2099-01-01T00:00:00Z'), ms('2099-01-02T00:00:00Z'));
    expect(due).toEqual([expect.objectContaining({ recurrenceId: null, at: '2099-01-01T08:00:00.000Z' })]);
    expect(due[0]?.start).toBe('2099-03-01T09:00:00.000Z');
  });

  it('puts an absolute reminder of a series on its first occurrence', async () => {
    const ics = cal(
      vevent([...ONE, 'RRULE:FREQ=DAILY;COUNT=3'], [['TRIGGER;VALUE=DATE-TIME:20990228T120000Z']]),
    );
    const due = await remindersBetween(ics, ms('2099-02-28T00:00:00Z'), ms('2099-03-01T00:00:00Z'));
    expect(due.map((r) => [r.recurrenceId, r.start])).toEqual([
      ['2099-03-01T09:00:00Z', '2099-03-01T09:00:00.000Z'],
    ]);
  });

  it('leaves out EMAIL alarms, acknowledged ones and those beyond reach', async () => {
    const far = `TRIGGER:-PT${REMINDER_REACH_MS / 60_000 + 1}M`;
    const ics = cal(
      vevent(ONE, [
        ['ACTION:EMAIL', 'TRIGGER:-PT15M'],
        ['TRIGGER:-PT30M', 'ACKNOWLEDGED:20990301T083100Z'],
        ['TRIGGER:-PT20M', 'ACKNOWLEDGED:20990301T080000Z'],
        [far],
      ]),
    );
    expect(await at(ics, '2098-01-01T00:00:00Z', '2099-03-02T00:00:00Z')).toEqual([
      '2099-03-01T08:40:00.000Z',
    ]);
  });

  it('starts an all-day event at midnight of the given zone, else of UTC', async () => {
    const ics = cal(
      vevent(['DTSTART;VALUE=DATE:20990302', 'DTEND;VALUE=DATE:20990303'], [['TRIGGER:-PT15H']]),
    );
    expect(await at(ics, '2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z')).toEqual([
      '2099-03-01T09:00:00.000Z',
    ]);
    expect(await at(ics, '2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z', 'Europe/Zurich')).toEqual([
      '2099-03-01T08:00:00.000Z',
    ]);
  });

  it('gives one reminder per occurrence and minute, and none for a resource without alarms', async () => {
    expect(
      await at(
        cal(vevent(ONE, [['TRIGGER:-PT15M'], ['TRIGGER:-PT900S']])),
        '2099-03-01T00:00:00Z',
        '2099-03-02T00:00:00Z',
      ),
    ).toHaveLength(1);
    expect(await at(cal(vevent(ONE)), '2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z')).toEqual([]);
  });
});

describe('the default reminder', () => {
  const dflt = async (ics: string, from: string, to: string, minutes: number | null, extra = {}) =>
    (
      await remindersBetween(ics, ms(from), ms(to), {
        floatingTz: 'Europe/Zurich',
        defaultMinutes: minutes,
        ...extra,
      })
    ).map((r) => r.at);

  it('rings every timed occurrence that many minutes before, without any VALARM', async () => {
    expect(await dflt(cal(vevent(ONE)), '2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z', 60)).toEqual([
      '2099-03-01T08:00:00.000Z',
    ]);
  });

  it('rings nothing when off (0 or null), as before', async () => {
    for (const off of [0, null]) {
      expect(await dflt(cal(vevent(ONE)), '2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z', off)).toEqual([]);
    }
  });

  it('adds to the VALARMs, and merges with one due in the same minute', async () => {
    const ics = cal(vevent(ONE, [['TRIGGER:-PT15M']]));
    expect(await dflt(ics, '2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z', 60)).toEqual([
      '2099-03-01T08:00:00.000Z',
      '2099-03-01T08:45:00.000Z',
    ]);
    const same = cal(vevent(ONE, [['TRIGGER:-PT1H']]));
    expect(await dflt(same, '2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z', 60)).toEqual([
      '2099-03-01T08:00:00.000Z',
    ]);
  });

  it('rings each occurrence of a series, an override at its own time, not an excluded date', async () => {
    const ics = cal(
      vevent([
        'DTSTART;TZID=Europe/Zurich:20990301T100000',
        'DURATION:PT30M',
        'RRULE:FREQ=DAILY;COUNT=4',
        'EXDATE;TZID=Europe/Zurich:20990303T100000',
      ]),
      [
        'BEGIN:VEVENT',
        'UID:r1',
        'DTSTAMP:20990101T000000Z',
        'RECURRENCE-ID;TZID=Europe/Zurich:20990302T100000',
        'DTSTART;TZID=Europe/Zurich:20990302T140000',
        'DURATION:PT30M',
        'SUMMARY:Moved',
        'END:VEVENT',
      ],
    );
    expect(await dflt(ics, '2099-03-01T00:00:00Z', '2099-03-05T00:00:00Z', 30)).toEqual([
      '2099-03-01T08:30:00.000Z',
      '2099-03-02T12:30:00.000Z',
      '2099-03-04T08:30:00.000Z',
    ]);
  });

  it('rings an all-day event at 9:00 in the zone on its day, or whole days before for a day or more', async () => {
    const ics = cal(vevent(['DTSTART;VALUE=DATE:20990302', 'DTEND;VALUE=DATE:20990303']));
    expect(await dflt(ics, '2099-02-28T00:00:00Z', '2099-03-03T00:00:00Z', 60)).toEqual([
      '2099-03-02T08:00:00.000Z',
    ]);
    expect(await dflt(ics, '2099-02-28T00:00:00Z', '2099-03-03T00:00:00Z', 1440)).toEqual([
      '2099-03-01T08:00:00.000Z',
    ]);
    // A summer date: 9:00 in Zurich is 7:00 UTC; with no zone, 9:00 UTC.
    expect(defaultReminderMs({ allDay: true, start: '2099-07-01' }, 60, 'Europe/Zurich')).toBe(
      ms('2099-07-01T07:00:00Z'),
    );
    expect(defaultReminderMs({ allDay: true, start: '2099-03-01' }, 2880, null)).toBe(
      ms('2099-02-27T09:00:00Z'),
    );
  });

  it('rings nothing, VALARM or default, for a cancelled event or one the user declined', async () => {
    const cancelled = cal(vevent([...ONE, 'STATUS:CANCELLED'], [['TRIGGER:-PT15M']]));
    expect(await dflt(cancelled, '2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z', 60)).toEqual([]);
    const declined = cal(
      vevent(
        [
          ...ONE,
          'ORGANIZER:mailto:boss@example.com',
          'ATTENDEE;PARTSTAT=DECLINED:mailto:Me@Example.com',
          'ATTENDEE;PARTSTAT=ACCEPTED:mailto:other@example.com',
        ],
        [['TRIGGER:-PT15M'], ['TRIGGER;VALUE=DATE-TIME:20990301T080500Z']],
      ),
    );
    const mine = { myEmails: ['me@example.com'] };
    expect(await dflt(declined, '2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z', 60, mine)).toEqual([]);
    // Declined by someone else: it still rings.
    expect(
      await dflt(declined, '2099-03-01T00:00:00Z', '2099-03-02T00:00:00Z', 60, {
        myEmails: ['x@example.com'],
      }),
    ).toHaveLength(3);
  });
});
