import ICAL from 'ical.js';
import { describe, expect, it } from 'vitest';
import { completeTask } from './recurrence.ts';
import { NEVER_TEXT, nextInstance, RecurrenceRuleError, rruleProblem } from './rrule.ts';
import { parseTask, serializeTask, type Task, TaskFormatError } from './vtodo.ts';

const todo = (rule: string, dates = 'DTSTART;VALUE=DATE:20261201') =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VTODO',
    'UID:r',
    'SUMMARY:x',
    dates,
    `RRULE:${rule}`,
    'END:VTODO',
    'END:VCALENDAR',
  ].join('\r\n');

const day = (value: string) => ({ value, dateOnly: true });

/** Milliseconds `fn` took; it must return (or throw) at all. */
function timed(fn: () => unknown): number {
  const t0 = performance.now();
  try {
    fn();
  } catch (err) {
    if (!(err instanceof RecurrenceRuleError) && !(err instanceof TaskFormatError)) throw err;
  }
  return performance.now() - t0;
}

describe('rules no day satisfies', () => {
  const NEVER = 'FREQ=DAILY;BYMONTHDAY=31;BYMONTH=2';

  it('refuses the rule that hung completion (31 February)', () => {
    expect(rruleProblem(NEVER)).toBe(NEVER_TEXT);
    expect(rruleProblem(NEVER, day('2026-12-01'))).toBe(NEVER_TEXT);
  });

  it('completing a task another client gave that rule stops with an error, quickly', () => {
    const ms = timed(() => expect(() => completeTask(todo(NEVER))).toThrow(RecurrenceRuleError));
    expect(ms).toBeLessThan(1000);
  });

  it('refuses days none of the months listed has', () => {
    for (const rule of [
      'FREQ=MONTHLY;BYMONTH=2;BYMONTHDAY=30,31',
      'FREQ=YEARLY;BYMONTH=4,6,9,11;BYMONTHDAY=31',
      'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=-30',
    ]) {
      expect(rruleProblem(rule), rule).toBe(NEVER_TEXT);
    }
    // 29 February comes round, in leap years.
    expect(rruleProblem('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29')).toBeNull();
    expect(rruleProblem('FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29')).toBeNull();
  });

  it('refuses a rule whose step never lands on its days, from the task date', () => {
    // 1 December 2026 is a Tuesday: every 7 days is always a Tuesday.
    expect(rruleProblem('FREQ=DAILY;INTERVAL=7;BYDAY=MO', day('2026-12-01'))).toBe(NEVER_TEXT);
    expect(rruleProblem('FREQ=DAILY;INTERVAL=7;BYDAY=TU', day('2026-12-01'))).toBeNull();
    expect(() => completeTask(todo('FREQ=DAILY;INTERVAL=7;BYDAY=MO'))).toThrow(RecurrenceRuleError);
  });

  it('refuses the first Monday of April between the 15th and the 21st', () => {
    expect(rruleProblem('FREQ=YEARLY;BYMONTH=4;BYDAY=1MO;BYMONTHDAY=15,16,17,18,19,20,21')).toBe(NEVER_TEXT);
  });

  it('serializeTask refuses it too', () => {
    const base = parseTask(todo('FREQ=DAILY')) as Task;
    expect(() => serializeTask({ ...base, rrule: NEVER }, todo('FREQ=DAILY'))).toThrow(TaskFormatError);
  });

  it('a rule that ends by its COUNT or UNTIL is not a rule that never comes', () => {
    const start = ICAL.Time.fromDateString('2026-12-01');
    expect(nextInstance(ICAL.Recur.fromString('FREQ=DAILY;COUNT=1'), start)).toBeNull();
    expect(nextInstance(ICAL.Recur.fromString('FREQ=DAILY;UNTIL=20261201'), start)).toBeNull();
    expect(nextInstance(ICAL.Recur.fromString('FREQ=DAILY;COUNT=2'), start)?.toString()).toBe('2026-12-02');
  });
});

describe('BY parts by frequency', () => {
  it('takes what a task rule uses', () => {
    for (const ok of [
      'FREQ=DAILY',
      'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR',
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH',
      'FREQ=WEEKLY;WKST=SU;BYDAY=MO,TU',
      'FREQ=MONTHLY;BYDAY=-1FR',
      'FREQ=MONTHLY;BYMONTHDAY=15',
      'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
      'FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
      'FREQ=YEARLY;BYYEARDAY=100',
      'FREQ=YEARLY;BYWEEKNO=20;BYDAY=MO',
      'FREQ=YEARLY;UNTIL=20271231T000000Z',
    ]) {
      expect(rruleProblem(ok), ok).toBeNull();
    }
  });

  it('refuses a part its frequency does not take, or out of range', () => {
    for (const bad of [
      'FREQ=WEEKLY;BYMONTHDAY=1',
      'FREQ=DAILY;BYYEARDAY=1',
      'FREQ=MONTHLY;BYWEEKNO=1',
      'FREQ=DAILY;BYHOUR=9',
      'FREQ=DAILY;BYDAY=1MO',
      'FREQ=WEEKLY;BYDAY=-1FR',
      'FREQ=MONTHLY;BYDAY=6MO',
      'FREQ=YEARLY;BYWEEKNO=1;BYDAY=1MO',
      'FREQ=MONTHLY;BYMONTHDAY=32',
      'FREQ=MONTHLY;BYMONTHDAY=0',
      'FREQ=YEARLY;BYMONTH=13',
      'FREQ=YEARLY;BYYEARDAY=367',
      'FREQ=YEARLY;BYWEEKNO=54',
      'FREQ=MONTHLY;BYSETPOS=1',
      'FREQ=DAILY;WKST=XX',
      `FREQ=MONTHLY;BYMONTHDAY=${Array.from({ length: 32 }, (_, i) => (i % 31) + 1).join(',')}`,
    ]) {
      expect(rruleProblem(bad), bad).not.toBeNull();
    }
  });
});

describe('no rule hangs (fuzz)', () => {
  // A small seeded generator, so a failure replays.
  function rng(seed: number) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
  }
  const FREQS = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
  const DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

  function randomRule(r: () => number): string {
    const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)] as T;
    const some = (n: number, f: () => string) =>
      [...new Set(Array.from({ length: 1 + Math.floor(r() * n) }, f))].join(',');
    const sign = () => (r() < 0.2 ? '-' : '');
    const parts = [`FREQ=${pick(FREQS)}`];
    if (r() < 0.4) parts.push(`INTERVAL=${1 + Math.floor(r() * 14)}`);
    if (r() < 0.5) parts.push(`BYMONTH=${some(3, () => String(1 + Math.floor(r() * 12)))}`);
    if (r() < 0.5) parts.push(`BYMONTHDAY=${some(3, () => `${sign()}${1 + Math.floor(r() * 31)}`)}`);
    if (r() < 0.5) {
      parts.push(
        `BYDAY=${some(3, () => `${r() < 0.4 ? `${sign()}${1 + Math.floor(r() * 5)}` : ''}${pick(DAYS)}`)}`,
      );
    }
    if (r() < 0.2) parts.push(`BYYEARDAY=${some(2, () => `${sign()}${1 + Math.floor(r() * 366)}`)}`);
    if (r() < 0.2) parts.push(`BYWEEKNO=${some(2, () => `${sign()}${1 + Math.floor(r() * 53)}`)}`);
    if (r() < 0.15) parts.push(`BYSETPOS=${sign()}${1 + Math.floor(r() * 5)}`);
    if (r() < 0.15) parts.push(`COUNT=${1 + Math.floor(r() * 5)}`);
    return parts.join(';');
  }

  it('every random BY combination is checked, and completed, in bounded time', () => {
    const r = rng(20261202);
    let worst = 0;
    let total = 0;
    let accepted = 0;
    for (let i = 0; i < 400; i++) {
      const rule = randomRule(r);
      const start = `2026${String(1 + Math.floor(r() * 12)).padStart(2, '0')}${String(1 + Math.floor(r() * 28)).padStart(2, '0')}`;
      const anchor = day(`${start.slice(0, 4)}-${start.slice(4, 6)}-${start.slice(6)}`);
      let problem: string | null = null;
      const check = timed(() => {
        problem = rruleProblem(rule, anchor);
      });
      if (problem === null) accepted++;
      // Completion holds a rule another client wrote, unchecked, to the same bounds: it ends or refuses.
      const complete = timed(() => completeTask(todo(rule, `DTSTART;VALUE=DATE:${start}`)));
      worst = Math.max(worst, check, complete);
      total += check + complete;
      expect(check + complete, rule).toBeLessThan(2000);
    }
    expect(accepted).toBeGreaterThan(20);
    expect(total).toBeLessThan(20_000);
    expect(worst).toBeLessThan(2000);
  }, 30_000);
});

describe('UNTIL against the start or due date (RFC 5545 3.3.10)', () => {
  const date = { value: '2026-12-01', dateOnly: true };
  const dateTime = { value: '2026-12-01T08:00:00Z', dateOnly: false };

  it('accepts an UNTIL of the anchor kind', () => {
    expect(rruleProblem('FREQ=DAILY;UNTIL=20261231', date)).toBeNull();
    expect(rruleProblem('FREQ=DAILY;UNTIL=20261231T080000Z', dateTime)).toBeNull();
    expect(rruleProblem('FREQ=DAILY;UNTIL=20261231', ICAL.Time.fromDateString('2026-12-01'))).toBeNull();
  });

  it('refuses a DATE-TIME UNTIL on a date and a DATE UNTIL on a date-time', () => {
    expect(rruleProblem('FREQ=DAILY;UNTIL=20261231T080000Z', date)).toMatch(/UNTIL must be a date/);
    expect(rruleProblem('FREQ=DAILY;UNTIL=20261231', dateTime)).toMatch(/UNTIL must be a date and time/);
    expect(
      rruleProblem('FREQ=DAILY;UNTIL=20261231', ICAL.Time.fromDateTimeString('2026-12-01T08:00:00')),
    ).not.toBeNull();
  });

  it('does not check without an anchor', () => {
    expect(rruleProblem('FREQ=DAILY;UNTIL=20261231T080000Z')).toBeNull();
  });
});
