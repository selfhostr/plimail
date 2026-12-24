import { itipObjects } from '@plimail/calendar';
import { describe, expect, it } from 'vitest';
import {
  IMPORT_ALARMS_MAX,
  importedGuests,
  markImportedGuests,
  withoutAlarms,
  withSafeAlarms,
} from './received.ts';
import { ics } from './testKit.ts';

const alarm = (action: string) => ['BEGIN:VALARM', `ACTION:${action}`, 'TRIGGER:-PT5M', 'END:VALARM'];
const count = (text: string, part: string) => text.split(part).length - 1;

describe('what others wrote in an object', () => {
  it('drops the alarms of an invitation and nothing else', () => {
    const from = ics({ uid: 'a', extra: [...alarm('DISPLAY'), ...alarm('EMAIL'), 'LOCATION:Bern'] });
    expect(withoutAlarms(from)).toBe(ics({ uid: 'a', extra: ['LOCATION:Bern'] }));
  });

  it('keeps a few alarms of an import, none that mails or runs something', () => {
    const many = Array.from({ length: 9 }, () => alarm('AUDIO')).flat();
    const text = withSafeAlarms(
      ics({ uid: 'a', extra: [...alarm('EMAIL'), ...alarm('PROCEDURE'), ...many] }),
    );
    expect(count(text, 'BEGIN:VALARM')).toBe(IMPORT_ALARMS_MAX);
    expect(text).not.toMatch(/EMAIL|PROCEDURE/);
    const two = ics({ uid: 'a', extra: ['BEGIN:VALARM', 'ACTION:DISPLAY', 'ACTION:EMAIL', 'END:VALARM'] });
    expect(withSafeAlarms(two)).not.toContain('VALARM');
  });

  it('marks the guests of an import, quoted and folded parameters included', () => {
    const marked = markImportedGuests(
      ics({
        uid: 'a',
        attendees: [{ email: 'Bob@Example.org' }],
        extra: [
          'ATTENDEE;CN="Doe; Jane: x";X-PLIMAIL-IMPORTED=0;ROLE=CH\r\n AIR:MAILTO:jane@example.org',
          'ATTENDEE;CN="open:mailto:lost@example.org',
        ],
      }),
    );
    expect(importedGuests(marked)).toEqual(new Set(['bob@example.org', 'jane@example.org']));
    // What the parser reads is what was marked: nobody is left out of it.
    expect(itipObjects(marked).events[0]?.attendees.map((a) => a.email)).toEqual([
      'bob@example.org',
      'jane@example.org',
    ]);
    expect(importedGuests(ics({ uid: 'a', attendees: [{ email: 'bob@example.org' }] })).size).toBe(0);
  });
});
