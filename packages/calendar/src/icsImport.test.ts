import { describe, expect, it } from 'vitest';
import {
  IcsImportError,
  type ImportCandidate,
  MAX_IMPORT_EVENTS,
  splitImport,
  withoutServerScheduling,
} from './icsImport.ts';

const cal = (...body: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'METHOD:PUBLISH', ...body, 'END:VCALENDAR'].join('\r\n');
const ev = (uid: string | null, ...props: string[]) => [
  'BEGIN:VEVENT',
  ...(uid ? [`UID:${uid}`] : []),
  'DTSTAMP:20260101T000000Z',
  ...props,
  'END:VEVENT',
];
const zurich = [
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
];
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return err instanceof IcsImportError ? err.code : 'other';
  }
  return null;
};

describe('splitImport', () => {
  it('groups a series with its exceptions, keeps the zone it names and drops METHOD', () => {
    const entries = splitImport(
      cal(
        ...zurich,
        ...ev(
          's1',
          'SUMMARY:Standup',
          'DTSTART;TZID=Europe/Zurich:20260302T090000',
          'RRULE:FREQ=DAILY;COUNT=5',
        ),
        ...ev('one', 'SUMMARY:Holiday', 'DTSTART;VALUE=DATE:20260305'),
        ...ev(
          's1',
          'RECURRENCE-ID;TZID=Europe/Zurich:20260303T090000',
          'DTSTART;TZID=Europe/Zurich:20260303T100000',
        ),
        'BEGIN:VTODO',
        'UID:task',
        'END:VTODO',
      ),
    );
    expect(entries.map((e) => e.uid)).toEqual(['s1', 'one']);
    const [series, day] = entries as ImportCandidate[];
    expect(series).toMatchObject({
      ok: true,
      summary: 'Standup',
      start: '2026-03-02T08:00:00.000Z',
      allDay: false,
      recurring: true,
    });
    expect(series?.ical.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(series?.ical).toContain('TZID:Europe/Zurich');
    expect(series?.ical).not.toContain('METHOD');
    expect(day).toMatchObject({ start: '2026-03-05', allDay: true, recurring: false });
    expect(day?.ical).not.toContain('VTIMEZONE');
  });

  it('gives an event without UID a stable one', () => {
    const file = cal(...ev(null, 'SUMMARY:Anon', 'DTSTART:20260302T090000Z'));
    const [a] = splitImport(file) as ImportCandidate[];
    const [b] = splitImport(file) as ImportCandidate[];
    expect(a?.uid).toMatch(/^[0-9a-f]{32}@plimail-import$/);
    expect(a?.uid).toBe(b?.uid);
    expect(a?.ical).toContain(`UID:${a?.uid}`);
  });

  it('hashes a UID that is not a safe path segment for the object name', () => {
    const [e] = splitImport(cal(...ev('a/../b c', 'DTSTART:20260302T090000Z'))) as ImportCandidate[];
    expect(e?.name).toMatch(/^[0-9a-f]{40}$/);
    expect(e?.summary).toBe('');
  });

  it('reports an unreadable start and a pathological rule as failed, not the file', () => {
    const entries = splitImport(
      cal(
        ...ev('bad', 'SUMMARY:No start'),
        ...ev(
          'loop',
          'SUMMARY:Never',
          'DTSTART:20260302T090000Z',
          'RRULE:FREQ=SECONDLY;BYMONTH=2;BYMONTHDAY=30',
        ),
        ...ev('ok', 'SUMMARY:Fine', 'DTSTART:20260302T090000Z', 'RRULE:FREQ=DAILY;COUNT=999999999'),
      ),
    );
    expect(entries.map((e) => [e.uid, e.ok])).toEqual([
      ['bad', false],
      ['loop', false],
      ['ok', true],
    ]);
    expect(entries[0]).toMatchObject({ summary: 'No start', reason: 'Unreadable start (DTSTART)' });
    expect(entries[1]).toMatchObject({ reason: 'Recurrence rule too costly to read' });
  });

  it('refuses a file that is not iCalendar, unbalanced or nested too deeply', () => {
    expect(code(() => splitImport('BEGIN:VCARD\r\nEND:VCARD'))).toBe('not_vcalendar');
    expect(code(() => splitImport(''))).toBe('not_vcalendar');
    expect(code(() => splitImport('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR'))).toBe('malformed');
    expect(code(() => splitImport('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VEVENT'))).toBe('malformed');
    const deep = [
      'BEGIN:VCALENDAR',
      ...Array.from({ length: 10 }, () => 'BEGIN:X'),
      ...Array.from({ length: 10 }, () => 'END:X'),
      'END:VCALENDAR',
    ];
    expect(code(() => splitImport(deep.join('\r\n')))).toBe('malformed');
  });

  it('refuses too many events or a file over 5 000 000 characters as too large', () => {
    const many = cal(
      ...Array.from({ length: MAX_IMPORT_EVENTS + 1 }, (_, i) =>
        ev(`u${i}`, 'DTSTART:20260302T090000Z'),
      ).flat(),
    );
    expect(code(() => splitImport(many))).toBe('too_large');
    expect(code(() => splitImport(`BEGIN:VCALENDAR\r\n${'X'.repeat(5_000_000)}`))).toBe('too_large');
  });

  it('accepts several VCALENDAR objects and LF line ends', () => {
    const file =
      `${cal(...ev('a', 'DTSTART:20260302T090000Z'))}\n${cal(...ev('b', 'DTSTART:20260303T090000Z'))}`.replace(
        /\r\n/g,
        '\n',
      );
    expect(splitImport(file).map((e) => e.uid)).toEqual(['a', 'b']);
  });
});

describe('withoutServerScheduling', () => {
  it('sets SCHEDULE-AGENT=CLIENT on ORGANIZER and ATTENDEE, quoted and folded parameters included', () => {
    const out = withoutServerScheduling(
      'ORGANIZER;CN="Doe: Ann; Jr":mailto:ann@x\r\nATTENDEE;RSVP=TRUE;\r\n PARTSTAT=ACCEPTED:mailto:bob@x\r\nATTENDEE;SCHEDULE-AGENT=SERVER;CN=C:mailto:c@x\r\nSUMMARY:ATTENDEE',
    );
    expect(out).toBe(
      'ORGANIZER;CN="Doe: Ann; Jr";SCHEDULE-AGENT=CLIENT:mailto:ann@x\r\nATTENDEE;RSVP=TRUE;PARTSTAT=ACCEPTED;SCHEDULE-AGENT=CLIENT:mailto:bob@x\r\nATTENDEE;CN=C;SCHEDULE-AGENT=CLIENT:mailto:c@x\r\nSUMMARY:ATTENDEE',
    );
  });
});
