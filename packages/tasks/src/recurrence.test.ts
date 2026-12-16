import { describe, expect, it } from 'vitest';
import { completeTask } from './recurrence.ts';
import { parseTask } from './vtodo.ts';

const NOW = new Date('2026-12-10T12:00:00Z');

const todo = (...lines: string[]): string =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VTODO',
    'UID:r1',
    'SUMMARY:Water the plants',
    ...lines,
    'END:VTODO',
    'END:VCALENDAR',
  ].join('\r\n');

describe('completeTask', () => {
  it('completes a task that does not recur', () => {
    const { ical, task, advanced } = completeTask(
      todo('DUE;VALUE=DATE:20261201', 'STATUS:NEEDS-ACTION'),
      NOW,
    );
    expect(advanced).toBe(false);
    expect(task.status).toBe('COMPLETED');
    expect(task.completed).toBe('2026-12-10T12:00:00Z');
    expect(ical).toContain('PERCENT-COMPLETE:100');
  });

  it('moves a weekly task to its next instance, keeping the start-to-due distance', () => {
    const { task, advanced, ical } = completeTask(
      todo(
        'DTSTART;TZID=Europe/Zurich:20261201T090000',
        'DUE;TZID=Europe/Zurich:20261202T170000',
        'RRULE:FREQ=WEEKLY',
        'STATUS:IN-PROCESS',
        'PERCENT-COMPLETE:40',
      ),
      NOW,
    );
    expect(advanced).toBe(true);
    expect(task.status).toBe('NEEDS-ACTION');
    expect(task.completed).toBeNull();
    expect(task.start).toEqual({ value: '2026-12-08T09:00:00', dateOnly: false, tzid: 'Europe/Zurich' });
    expect(task.due).toEqual({ value: '2026-12-09T17:00:00', dateOnly: false, tzid: 'Europe/Zurich' });
    expect(task.rrule).toBe('FREQ=WEEKLY');
    expect(ical).not.toContain('PERCENT-COMPLETE');
  });

  it('anchors on DUE when there is no DTSTART, and skips an EXDATE', () => {
    const { task } = completeTask(
      todo('DUE;VALUE=DATE:20261201', 'RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20261202'),
      NOW,
    );
    expect(task.due).toEqual({ value: '2026-12-03', dateOnly: true, tzid: null });
  });

  it('follows the series, not the completion date, for a task completed late', () => {
    const { task } = completeTask(todo('DUE:20261101T080000Z', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=1'), NOW);
    expect(task.due?.value).toBe('2026-12-01T08:00:00Z');
  });

  it('counts down a COUNT, and completes the task on its last instance', () => {
    const first = completeTask(todo('DUE;VALUE=DATE:20261201', 'RRULE:FREQ=DAILY;COUNT=2'), NOW);
    expect(first.advanced).toBe(true);
    expect(first.task.rrule).toBe('FREQ=DAILY;COUNT=1');
    expect(first.task.due?.value).toBe('2026-12-02');
    const last = completeTask(first.ical, NOW);
    expect(last.advanced).toBe(false);
    expect(last.task.status).toBe('COMPLETED');
    expect(last.task.due?.value).toBe('2026-12-02');
  });

  it('counts an instance an EXDATE hides against the COUNT', () => {
    const first = completeTask(
      todo('DUE;VALUE=DATE:20261201', 'RRULE:FREQ=DAILY;COUNT=3', 'EXDATE;VALUE=DATE:20261202'),
      NOW,
    );
    expect(first.task.due?.value).toBe('2026-12-03');
    expect(first.task.rrule).toBe('FREQ=DAILY;COUNT=1');
    const last = completeTask(first.ical, NOW);
    expect(last.advanced).toBe(false);
    expect(last.task.due?.value).toBe('2026-12-03');
  });

  it('drops a COUNT rule all of whose instances were passed, keeping the RDATEs', () => {
    const { task, advanced, ical } = completeTask(
      todo(
        'DUE;VALUE=DATE:20261201',
        'RRULE:FREQ=DAILY;COUNT=2',
        'EXDATE;VALUE=DATE:20261202',
        'RDATE;VALUE=DATE:20261220',
      ),
      NOW,
    );
    expect(advanced).toBe(true);
    expect(task.due?.value).toBe('2026-12-20');
    expect(ical).not.toContain('RRULE');
  });

  it('completes the task once an UNTIL is passed', () => {
    const { advanced, task } = completeTask(
      todo('DUE;VALUE=DATE:20261201', 'RRULE:FREQ=WEEKLY;UNTIL=20261205'),
      NOW,
    );
    expect(advanced).toBe(false);
    expect(task.status).toBe('COMPLETED');
  });

  it('clears the reminder ACKNOWLEDGED when the task moves to its next instance', () => {
    const alarm = [
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:Reminder',
      'ACKNOWLEDGED:20261201T000000Z',
      'TRIGGER;RELATED=END:-PT15M',
      'END:VALARM',
    ];
    const advanced = completeTask(todo('DUE:20261201T080000Z', 'RRULE:FREQ=DAILY', ...alarm), NOW);
    expect(advanced.advanced).toBe(true);
    expect(advanced.ical).not.toContain('ACKNOWLEDGED');
    expect(advanced.ical).toContain('TRIGGER;RELATED=END:-PT15M');
    // Completed for good, nothing moves: the acknowledgement stays.
    const done = completeTask(todo('DUE:20261201T080000Z', ...alarm), NOW);
    expect(done.ical).toContain('ACKNOWLEDGED');
  });

  it('keeps the ACKNOWLEDGED of an absolute alarm, which does not move with the task', () => {
    const alarm = [
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:Other client',
      'TRIGGER;VALUE=DATE-TIME:20261201T080000Z',
      'ACKNOWLEDGED:20261201T080100Z',
      'END:VALARM',
    ];
    const advanced = completeTask(todo('DUE:20261201T080000Z', 'RRULE:FREQ=DAILY', ...alarm), NOW);
    expect(advanced.advanced).toBe(true);
    expect(advanced.task.due?.value).toBe('2026-12-02T08:00:00Z');
    // still in the past and already rung: clearing it would ring it again at once
    expect(advanced.ical).toContain('TRIGGER;VALUE=DATE-TIME:20261201T080000Z');
    expect(advanced.ical).toContain('ACKNOWLEDGED:20261201T080100Z');
  });

  it('keeps the rest of the object', () => {
    const { ical } = completeTask(
      todo('DUE;VALUE=DATE:20261201', 'RRULE:FREQ=DAILY', 'X-KEEP-ME;A=b:yes'),
      NOW,
    );
    expect(ical).toContain('X-KEEP-ME;A=b:yes');
    expect(parseTask(ical)?.summary).toBe('Water the plants');
  });
});
