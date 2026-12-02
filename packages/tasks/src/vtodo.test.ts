import { describe, expect, it } from 'vitest';
import { parseTask, serializeTask, type Task, TaskFormatError } from './vtodo.ts';

const NOW = new Date('2026-12-01T10:00:00Z');

const OTHER_CLIENT = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Other//Client//EN',
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Zurich',
  'BEGIN:STANDARD',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
  'BEGIN:VTODO',
  'UID:task-1',
  'DTSTAMP:20261101T080000Z',
  'SUMMARY:Pay the invoice\\, then file it',
  'DESCRIPTION:Line one\\nLine two',
  'DTSTART;TZID=Europe/Zurich:20261201T090000',
  'DUE;TZID=Europe/Zurich:20261203T170000',
  'STATUS:NEEDS-ACTION',
  'PRIORITY:1',
  'CATEGORIES:Work,Money',
  'RELATED-TO:parent-1',
  'RELATED-TO;RELTYPE=SIBLING:sibling-1',
  'RRULE:FREQ=WEEKLY;COUNT=4',
  'X-OTHER-CLIENT;X-FLAG=yes:opaque\\, value',
  'X-APPLE-SORT-ORDER:42',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'TRIGGER:-PT15M',
  'DESCRIPTION:Reminder',
  'END:VALARM',
  'END:VTODO',
  'END:VCALENDAR',
  '',
].join('\r\n');

const unfolded = (ics: string): string => ics.replace(/\r\n[ \t]/g, '');

describe('parseTask', () => {
  it('reads the known properties', () => {
    expect(parseTask(OTHER_CLIENT)).toEqual({
      uid: 'task-1',
      summary: 'Pay the invoice, then file it',
      description: 'Line one\nLine two',
      start: { value: '2026-12-01T09:00:00', dateOnly: false, tzid: 'Europe/Zurich' },
      due: { value: '2026-12-03T17:00:00', dateOnly: false, tzid: 'Europe/Zurich' },
      status: 'NEEDS-ACTION',
      completed: null,
      priority: 1,
      categories: ['Work', 'Money'],
      parentUid: 'parent-1',
      rrule: 'FREQ=WEEKLY;COUNT=4',
      messageId: null,
      messageUrl: null,
    } satisfies Task);
  });

  it('reads a date-only due, a UTC completion and no priority', () => {
    const task = parseTask(
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VTODO',
        'UID:t2',
        'SUMMARY:Done',
        'DUE;VALUE=DATE:20261224',
        'STATUS:COMPLETED',
        'COMPLETED:20261201T101500Z',
        'PRIORITY:0',
        'END:VTODO',
        'END:VCALENDAR',
      ].join('\r\n'),
    );
    expect(task?.due).toEqual({ value: '2026-12-24', dateOnly: true, tzid: null });
    expect(task?.status).toBe('COMPLETED');
    expect(task?.completed).toBe('2026-12-01T10:15:00Z');
    expect(task?.priority).toBeNull();
  });

  it('is null for an object holding an event', () => {
    expect(
      parseTask(
        'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:e\r\nDTSTART:20261201T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR',
      ),
    ).toBeNull();
  });

  it('throws a format error on text that is not iCalendar', () => {
    expect(() => parseTask('hello')).toThrow(TaskFormatError);
  });

  it('finds the mail of a task another client linked with a mid: URL only', () => {
    const task = parseTask(
      'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:t\r\nSUMMARY:x\r\nURL:mid:abc%2Fdef@example.org\r\nEND:VTODO\r\nEND:VCALENDAR',
    );
    expect(task?.messageId).toBe('abc/def@example.org');
  });
});

describe('serializeTask', () => {
  it('writes no lone CR or LF, so a value cannot add a property', () => {
    const task: Task = {
      uid: 'u1',
      summary: 'Hi\rATTACH:https://evil.test/x',
      description: 'a\rb\r\nc',
      start: null,
      due: null,
      status: 'NEEDS-ACTION',
      completed: null,
      priority: null,
      categories: ['x\rURL:https://evil.test'],
      parentUid: 'p\r\nX-EVIL:1',
      rrule: null,
      messageId: 'm@x\rX-EVIL:2',
      messageUrl: null,
    };
    for (const out of [
      serializeTask(task, null, NOW),
      serializeTask(task, serializeTask({ ...task, summary: 'x' }, null, NOW), NOW),
    ]) {
      expect(unfolded(out).replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
      expect(out).not.toMatch(/^(ATTACH:https:\/\/evil|URL:https:\/\/evil|X-EVIL)/m);
      const back = parseTask(out) as Task;
      expect(back.summary).toBe('Hi\nATTACH:https://evil.test/x');
      expect(back.description).toBe('a\nb\nc');
    }
  });

  it('keeps what it does not know when editing, byte for byte', () => {
    const task = parseTask(OTHER_CLIENT) as Task;
    const out = unfolded(serializeTask({ ...task, summary: 'Paid' }, OTHER_CLIENT, NOW));
    expect(out).toContain('SUMMARY:Paid\r\n');
    for (const line of [
      'X-OTHER-CLIENT;X-FLAG=yes:opaque\\, value',
      'X-APPLE-SORT-ORDER:42',
      'RRULE:FREQ=WEEKLY;COUNT=4',
      'RELATED-TO;RELTYPE=SIBLING:sibling-1',
      'BEGIN:VALARM',
      'TRIGGER:-PT15M',
      'PRODID:-//Other//Client//EN',
      'DTSTART;TZID=Europe/Zurich:20261201T090000',
      'CATEGORIES:Work,Money',
    ]) {
      expect(out).toContain(`${line}\r\n`);
    }
    expect(out).toContain('LAST-MODIFIED:20261201T100000Z');
    expect(parseTask(out)).toEqual({ ...task, summary: 'Paid' });
  });

  it('round-trips every field of a new task', () => {
    const task: Task = {
      uid: 'new-1',
      summary: 'Answer Ann; then, call Bob',
      description: 'about the\nquote',
      start: { value: '2026-12-02', dateOnly: true, tzid: null },
      due: { value: '2026-12-05T18:30:00', dateOnly: false, tzid: 'America/New_York' },
      status: 'NEEDS-ACTION',
      completed: null,
      priority: 5,
      categories: ['Home', 'Calls, misc'],
      parentUid: 'parent-9',
      rrule: null,
      messageId: 'CAF+x@mail.example.org',
      messageUrl: 'https://mail.example.org/#/message/42',
    };
    const out = serializeTask(task, null, NOW);
    expect(parseTask(out)).toEqual(task);
    const text = unfolded(out);
    expect(text).toContain('X-PLIMAIL-MESSAGE-ID:CAF+x@mail.example.org\r\n');
    expect(text).toContain('ATTACH;X-PLIMAIL-LINK=message:https://mail.example.org/#/message/42\r\n');
    expect(text).toContain('URL:https://mail.example.org/#/message/42\r\n');
    expect(text).toContain('DUE;TZID=America/New_York:20261205T183000\r\n');
    // A VTIMEZONE for each TZID used (RFC 5545 3.2.19).
    expect(text).toContain('BEGIN:VTIMEZONE\r\nTZID:America/New_York\r\n');
  });

  it('links a mail with a mid: URI when no address is given', () => {
    const out = unfolded(
      serializeTask(
        {
          ...(parseTask(serializeTask(blank('t'), null, NOW)) as Task),
          messageId: '<a/b@example.org>',
          messageUrl: null,
        },
        serializeTask(blank('t'), null, NOW),
        NOW,
      ),
    );
    expect(out).toContain('X-PLIMAIL-MESSAGE-ID:a/b@example.org\r\n');
    expect(out).toContain('URL:mid:a%2Fb@example.org\r\n');
    expect(parseTask(out)?.messageId).toBe('a/b@example.org');
  });

  it("does not take over a URL of the task's own, and unlinking leaves it", () => {
    const own = serializeTask(blank('t'), null, NOW).replace(
      'END:VTODO',
      'URL:https://shop.example/order/1\r\nEND:VTODO',
    );
    const linked = serializeTask({ ...(parseTask(own) as Task), messageId: 'm@x' }, own, NOW);
    expect(unfolded(linked)).toContain('URL:https://shop.example/order/1\r\n');
    expect(parseTask(linked)?.messageUrl).toBe('mid:m@x');
    const unlinked = serializeTask(
      { ...(parseTask(linked) as Task), messageId: null, messageUrl: null },
      linked,
      NOW,
    );
    expect(unfolded(unlinked)).toContain('URL:https://shop.example/order/1\r\n');
    expect(unlinked).not.toContain('X-PLIMAIL');
    expect(unlinked).not.toContain('ATTACH');
  });

  it('unlinking removes the URL it wrote', () => {
    const linked = serializeTask({ ...blank('t'), messageId: 'm@x' }, null, NOW);
    const unlinked = serializeTask(
      { ...(parseTask(linked) as Task), messageId: null, messageUrl: null },
      linked,
      NOW,
    );
    expect(unlinked).not.toContain('URL:');
  });

  it('completing sets COMPLETED and PERCENT-COMPLETE, reopening clears them', () => {
    const open = serializeTask(blank('t'), null, NOW);
    const done = serializeTask({ ...(parseTask(open) as Task), status: 'COMPLETED' }, open, NOW);
    expect(done).toContain('COMPLETED:20261201T100000Z');
    expect(done).toContain('PERCENT-COMPLETE:100');
    expect(parseTask(done)?.completed).toBe('2026-12-01T10:00:00Z');
    const reopened = serializeTask({ ...(parseTask(done) as Task), status: 'NEEDS-ACTION' }, done, NOW);
    expect(reopened).not.toContain('COMPLETED:');
    expect(reopened).not.toContain('PERCENT-COMPLETE');
  });

  it('changes the parent without touching other relations', () => {
    const out = serializeTask(
      { ...(parseTask(OTHER_CLIENT) as Task), parentUid: 'parent-2' },
      OTHER_CLIENT,
      NOW,
    );
    expect(out).toContain('RELATED-TO:parent-2');
    expect(out).not.toContain('parent-1');
    expect(out).toContain('RELATED-TO;RELTYPE=SIBLING:sibling-1');
  });

  it('never changes the RRULE', () => {
    const out = serializeTask(
      { ...(parseTask(OTHER_CLIENT) as Task), rrule: 'FREQ=DAILY' },
      OTHER_CLIENT,
      NOW,
    );
    expect(parseTask(out)?.rrule).toBe('FREQ=WEEKLY;COUNT=4');
  });

  it('refuses a UID that is not the one of the object edited', () => {
    expect(() => serializeTask(blank('other'), OTHER_CLIENT, NOW)).toThrow(TaskFormatError);
  });

  it('refuses a malformed date and an out-of-range priority', () => {
    expect(() =>
      serializeTask({ ...blank('t'), due: { value: '2026-1-2', dateOnly: true, tzid: null } }),
    ).toThrow(TaskFormatError);
    expect(() => serializeTask({ ...blank('t'), priority: 12 })).toThrow(TaskFormatError);
  });
});

function blank(uid: string): Task {
  return {
    uid,
    summary: 'Something',
    description: null,
    start: null,
    due: null,
    status: 'NEEDS-ACTION',
    completed: null,
    priority: null,
    categories: [],
    parentUid: null,
    rrule: null,
    messageId: null,
    messageUrl: null,
  };
}
