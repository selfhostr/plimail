import { describe, expect, it } from 'vitest';
import {
  applyEdit,
  eventReminders,
  expandResource,
  remindersBetween,
  setEventReminders,
} from './icalEvents.ts';

const cal = (...events: string[][]) =>
  `${['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...events.flat(), 'END:VCALENDAR'].join('\r\n')}\r\n`;

const vevent = (props: string[], alarms: string[][] = []) => [
  'BEGIN:VEVENT',
  'UID:r1',
  'DTSTAMP:20990101T000000Z',
  'SEQUENCE:3',
  'SUMMARY:Standup',
  ...props,
  ...alarms.flatMap((a) => ['BEGIN:VALARM', ...a, 'END:VALARM']),
  'END:VEVENT',
];

const ONE = ['DTSTART:20990301T090000Z', 'DTEND:20990301T100000Z'];
const DAILY = [...ONE, 'RRULE:FREQ=DAILY;COUNT=5'];

describe('eventReminders', () => {
  it('reads relative and absolute reminders in order, and skips those the web cannot edit', () => {
    const ics = cal(
      vevent(ONE, [
        ['ACTION:DISPLAY', 'TRIGGER:-PT15M'],
        ['ACTION:EMAIL', 'TRIGGER:-PT30M', 'SUMMARY:x', 'ATTENDEE:mailto:a@example.com'],
        ['ACTION:AUDIO', 'TRIGGER;VALUE=DATE-TIME:20990228T180000Z'],
        ['ACTION:DISPLAY', 'TRIGGER;RELATED=END:-PT5M'],
        ['ACTION:DISPLAY', 'TRIGGER:PT5M'],
        ['TRIGGER:-P1D'],
        ['ACTION:DISPLAY', 'TRIGGER:-P100D'],
      ]),
    );
    expect(eventReminders(ics)).toEqual([
      { kind: 'relative', minutes: 15 },
      { kind: 'absolute', at: '2099-02-28T18:00:00.000Z' },
      { kind: 'relative', minutes: 1440 },
    ]);
  });

  it('reads the override of the occurrence asked, else the series', () => {
    const ics = cal(
      vevent(DAILY, [['ACTION:DISPLAY', 'TRIGGER:-PT10M']]),
      vevent(
        ['RECURRENCE-ID:20990302T090000Z', 'DTSTART:20990302T110000Z', 'DTEND:20990302T120000Z'],
        [['ACTION:DISPLAY', 'TRIGGER:-PT60M']],
      ),
    );
    expect(eventReminders(ics, '2099-03-02T09:00:00Z')).toEqual([{ kind: 'relative', minutes: 60 }]);
    expect(eventReminders(ics, '2099-03-03T09:00:00Z')).toEqual([{ kind: 'relative', minutes: 10 }]);
    expect(eventReminders(ics)).toEqual([{ kind: 'relative', minutes: 10 }]);
  });
});

describe('setEventReminders', () => {
  it('replaces the editable alarms, keeps the others and does not raise SEQUENCE', () => {
    const ics = cal(
      vevent(ONE, [
        ['ACTION:DISPLAY', 'TRIGGER:-PT15M', 'ACKNOWLEDGED:20990301T084600Z'],
        ['ACTION:EMAIL', 'TRIGGER:-PT30M', 'SUMMARY:x', 'ATTENDEE:mailto:a@example.com'],
        ['ACTION:DISPLAY', 'TRIGGER:-PT5M'],
      ]),
    );
    const out = setEventReminders(ics, [
      { kind: 'absolute', at: '2099-02-28T18:00:00.000Z' },
      { kind: 'relative', minutes: 15 },
      { kind: 'relative', minutes: 15 },
    ]);
    expect(eventReminders(out)).toEqual([
      { kind: 'absolute', at: '2099-02-28T18:00:00.000Z' },
      { kind: 'relative', minutes: 15 },
    ]);
    expect(out).toContain('ACTION:EMAIL');
    expect(out).toContain('TRIGGER;VALUE=DATE-TIME:20990228T180000Z');
    expect(out).toContain('ACKNOWLEDGED:20990301T084600Z');
    expect(out).not.toContain('-PT5M');
    expect(out).toContain('SEQUENCE:3');
    expect(out).not.toContain('DTSTAMP:20990101T000000Z');
  });

  it('removes every editable alarm for an empty list', () => {
    const ics = cal(vevent(ONE, [['ACTION:DISPLAY', 'TRIGGER:-PT15M']]));
    const out = setEventReminders(ics, []);
    expect(eventReminders(out)).toEqual([]);
    expect(out).not.toContain('VALARM');
  });

  it('gives one occurrence its own reminders with scope this, the series keeps its own', async () => {
    const ics = cal(vevent(DAILY, [['ACTION:DISPLAY', 'TRIGGER:-PT10M']]));
    const out = setEventReminders(ics, [{ kind: 'relative', minutes: 60 }], {
      scope: 'this',
      recurrenceId: '2099-03-02T09:00:00Z',
    });
    expect(eventReminders(out)).toEqual([{ kind: 'relative', minutes: 10 }]);
    expect(eventReminders(out, '2099-03-02T09:00:00Z')).toEqual([{ kind: 'relative', minutes: 60 }]);
    const due = await remindersBetween(
      out,
      Date.parse('2099-03-01T00:00:00Z'),
      Date.parse('2099-03-04T00:00:00Z'),
    );
    expect(due.map((d) => d.at)).toEqual([
      '2099-03-01T08:50:00.000Z',
      '2099-03-02T08:00:00.000Z',
      '2099-03-03T08:50:00.000Z',
    ]);
  });

  it('makes the override of a zoned series at the wall time of the occurrence', async () => {
    const ics = cal(
      vevent(
        [
          'DTSTART;TZID=Europe/Zurich:20990301T090000',
          'DTEND;TZID=Europe/Zurich:20990301T093000',
          'RRULE:FREQ=DAILY;COUNT=5',
        ],
        [['ACTION:DISPLAY', 'TRIGGER:-PT10M']],
      ),
    );
    const out = setEventReminders(ics, [], { scope: 'this', recurrenceId: '2099-03-02T09:00:00' });
    expect(out).toContain('DTSTART;TZID=Europe/Zurich:20990302T090000');
    expect(out).toContain('DTEND;TZID=Europe/Zurich:20990302T093000');
    const due = await remindersBetween(
      out,
      Date.parse('2099-03-01T00:00:00Z'),
      Date.parse('2099-03-04T00:00:00Z'),
    );
    expect(due.map((d) => d.at)).toEqual(['2099-03-01T07:50:00.000Z', '2099-03-03T07:50:00.000Z']);
  });

  it('refuses an occurrence the series does not have', () => {
    const ics = cal(vevent(DAILY));
    expect(() => setEventReminders(ics, [], { scope: 'this', recurrenceId: '2099-04-02T09:00:00Z' })).toThrow(
      'Occurrence not found',
    );
    expect(() => setEventReminders(ics, [], { scope: 'this' })).toThrow('Occurrence not found');
  });
});

describe('reminderMinutes next to the other reminders', () => {
  const ics = cal(
    vevent(ONE, [
      ['ACTION:EMAIL', 'TRIGGER:-PT30M', 'SUMMARY:x', 'ATTENDEE:mailto:a@example.com'],
      ['ACTION:DISPLAY', 'TRIGGER;RELATED=END:-PT5M'],
      ['ACTION:DISPLAY', 'TRIGGER:-PT15M'],
      ['ACTION:DISPLAY', 'TRIGGER:-PT60M'],
    ]),
  );
  const window = [Date.parse('2099-03-01T00:00:00Z'), Date.parse('2099-03-02T00:00:00Z')] as const;

  it('is the first relative reminder the web can edit', () => {
    expect(expandResource(ics, ...window)[0]?.reminderMinutes).toBe(15);
  });

  it('replaces the editable reminders when it changes, and keeps the others', () => {
    const out = applyEdit(ics, { reminderMinutes: 10 });
    expect(eventReminders(out)).toEqual([{ kind: 'relative', minutes: 10 }]);
    expect(out).toContain('ACTION:EMAIL');
    expect(out).toContain('TRIGGER;RELATED=END:-PT5M');
    expect(eventReminders(applyEdit(ics, { reminderMinutes: null }))).toEqual([]);
  });
});
