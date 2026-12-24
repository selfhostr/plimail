import { describe, expect, it } from 'vitest';
import { rruleProblem } from './rrule.ts';
import { parseTask, serializeTask, type Task, TaskFormatError } from './vtodo.ts';
import { propPatchFailures } from './xml.ts';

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
      // The alarm is relative to the start (no RELATED=END): another client's, not a reminder before the due date.
      reminderMinutes: null,
      sortOrder: 42,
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
      reminderMinutes: null,
      sortOrder: null,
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
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=5',
      reminderMinutes: 30,
      sortOrder: -1024,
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

  it('writes the RRULE asked, keeps it when left out, removes it with null', () => {
    const task = parseTask(OTHER_CLIENT) as Task;
    const daily = serializeTask({ ...task, rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH' }, OTHER_CLIENT, NOW);
    expect(unfolded(daily)).toContain('RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TH\r\n');
    expect(daily).not.toContain('COUNT=4');
    const { rrule: _, ...withoutRule } = task;
    expect(parseTask(serializeTask({ ...withoutRule, summary: 'x' }, OTHER_CLIENT, NOW))?.rrule).toBe(
      'FREQ=WEEKLY;COUNT=4',
    );
    const none = serializeTask({ ...task, rrule: null }, OTHER_CLIENT, NOW);
    expect(none).not.toContain('FREQ=WEEKLY');
    // The VTIMEZONE's own rules are not the task's.
    expect(none).toContain('RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU');
    expect(() => serializeTask({ ...task, rrule: 'FREQ=SECONDLY' }, OTHER_CLIENT, NOW)).toThrow(
      TaskFormatError,
    );
  });

  it('tells which repeat rules it writes', () => {
    for (const ok of [
      'FREQ=DAILY',
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH',
      'FREQ=WEEKLY;WKST=MO;BYDAY=MO,TU',
      'FREQ=MONTHLY;BYDAY=-1FR',
      'FREQ=MONTHLY;BYMONTHDAY=15',
      'FREQ=YEARLY;UNTIL=20271231T000000Z',
      'FREQ=DAILY;COUNT=3',
    ]) {
      expect(rruleProblem(ok), ok).toBeNull();
    }
    for (const bad of [
      '',
      'garbage',
      'INTERVAL=2',
      'RRULE:FREQ=DAILY',
      'FREQ=HOURLY',
      'FREQ=FOO',
      'FREQ=DAILY;INTERVAL=0',
      'FREQ=DAILY;X-NAME=1',
      'FREQ=DAILY;FREQ=WEEKLY',
      'FREQ=WEEKLY;BYDAY=XX',
      'FREQ=DAILY;COUNT=2;UNTIL=20270101',
      'FREQ=DAILY;COUNT=0',
    ]) {
      expect(rruleProblem(bad), bad).not.toBeNull();
    }
  });

  it('keeps the reminder in one alarm before the due date, and leaves the other alarms alone', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Other//Client//EN',
      'BEGIN:VTODO',
      'UID:r',
      'SUMMARY:Ring',
      'DUE;VALUE=DATE:20261205',
      'BEGIN:VALARM',
      'ACTION:AUDIO',
      'TRIGGER;VALUE=DATE-TIME:20261205T080000Z',
      'END:VALARM',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:Theirs',
      'X-OTHER:1',
      'ACKNOWLEDGED:20261201T000000Z',
      'TRIGGER;RELATED=END:-PT15M',
      'END:VALARM',
      'END:VTODO',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    const task = parseTask(ics) as Task;
    expect(task.reminderMinutes).toBe(15);
    const later = unfolded(serializeTask({ ...task, reminderMinutes: 90 }, ics, NOW));
    expect(later).toContain('TRIGGER;RELATED=END:-PT1H30M\r\n');
    expect(later).toContain('X-OTHER:1\r\n');
    expect(later).not.toContain('ACKNOWLEDGED');
    expect(later).toContain('TRIGGER;VALUE=DATE-TIME:20261205T080000Z\r\n');
    expect(later.match(/BEGIN:VALARM/g)).toHaveLength(2);
    expect(parseTask(later)?.reminderMinutes).toBe(90);
    const removed = serializeTask({ ...task, reminderMinutes: null }, ics, NOW);
    expect(removed).not.toContain('RELATED=END');
    expect(removed).toContain('TRIGGER;VALUE=DATE-TIME:20261205T080000Z');
    expect(parseTask(removed)?.reminderMinutes).toBeNull();
    // Left out: as read.
    const { reminderMinutes: _, ...rest } = task;
    expect(serializeTask({ ...rest, summary: 'x' }, ics, NOW)).toContain('ACKNOWLEDGED');
  });

  it('adds a display alarm when the task had none, at the due time for 0', () => {
    const out = unfolded(
      serializeTask(
        { ...blank('t'), due: { value: '2026-12-05', dateOnly: true, tzid: null }, reminderMinutes: 0 },
        null,
        NOW,
      ),
    );
    expect(out).toMatch(
      /BEGIN:VALARM\r\nUID:[0-9a-f-]{36}\r\nACTION:DISPLAY\r\nDESCRIPTION:Something\r\nTRIGGER;RELATED=END:PT0S\r\nEND:VALARM/,
    );
    expect(parseTask(out)?.reminderMinutes).toBe(0);
    expect(() => serializeTask({ ...blank('t'), reminderMinutes: -5 })).toThrow(TaskFormatError);
  });

  it('reads and writes the manual order as X-APPLE-SORT-ORDER', () => {
    const task = parseTask(OTHER_CLIENT) as Task;
    const moved = unfolded(serializeTask({ ...task, sortOrder: 2048 }, OTHER_CLIENT, NOW));
    expect(moved).toContain('X-APPLE-SORT-ORDER:2048\r\n');
    expect(moved).not.toContain('X-APPLE-SORT-ORDER:42');
    expect(serializeTask({ ...task, sortOrder: null }, OTHER_CLIENT, NOW)).not.toContain(
      'X-APPLE-SORT-ORDER',
    );
    for (const raw of ['abc', '1.5', '99999999999999999']) {
      expect(
        parseTask(OTHER_CLIENT.replace('X-APPLE-SORT-ORDER:42', `X-APPLE-SORT-ORDER:${raw}`))?.sortOrder,
      ).toBeNull();
    }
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
    reminderMinutes: null,
    sortOrder: null,
    messageId: null,
    messageUrl: null,
  };
}

describe('objects too large to handle', () => {
  it('refuses a line of thousands of parameters and an object of thousands of rules', () => {
    const object = (...lines: string[]) =>
      ['BEGIN:VCALENDAR', 'BEGIN:VTODO', 'UID:a', ...lines, 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n');
    const since = performance.now();
    expect(() => parseTask(object(`X-A${';a=b'.repeat(400_000)}:x`))).toThrow(TaskFormatError);
    expect(() => parseTask(object(...Array.from({ length: 5000 }, () => 'RRULE:FREQ=DAILY')))).toThrow(
      TaskFormatError,
    );
    expect(performance.now() - since).toBeLessThan(3000);
    expect(parseTask(object('SUMMARY:Fine', 'RRULE:FREQ=DAILY'))?.summary).toBe('Fine');
  });

  it('reads a long status line of a server in one pass', () => {
    const status = `HTTP/1.1 ${'403 '.repeat(200_000)}\n.`;
    const xml = `<multistatus><response><propstat><prop><displayname/></prop><status>${status}</status></propstat></response></multistatus>`;
    const since = performance.now();
    expect(propPatchFailures(xml)[0]).toMatch(/^displayname \(403 /);
    expect(performance.now() - since).toBeLessThan(3000);
  });
});
