import ICAL from 'ical.js';
import { describe, expect, it } from 'vitest';
import { completeTask } from './recurrence.ts';
import {
  NEVER_TEXT,
  nextInstance,
  RecurrenceRuleError,
  RULE_BUDGET,
  RULE_TIME_MS,
  rruleProblem,
  ruleBudget,
  TOO_DEAR_TEXT,
} from './rrule.ts';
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

/**
 * The errors of a rule refused by its walk: which bound stops it first (candidates or time) depends on how
 * loaded the machine is, so a test of a rule with no date takes either.
 */
const WALK_REFUSALS = [NEVER_TEXT, TOO_DEAR_TEXT];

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
    expect(rruleProblem(NEVER)).toBe('A daily rule cannot use BYMONTH');
    expect(rruleProblem('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=31', day('2026-12-01'))).toBe(NEVER_TEXT);
  });

  it('completing a task another client gave that rule stops with an error, quickly', () => {
    const ms = timed(() => expect(() => completeTask(todo(NEVER))).toThrow(RecurrenceRuleError));
    expect(ms).toBeLessThan(1000);
  });

  it('refuses days none of the months listed has', () => {
    for (const rule of [
      'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30,31',
      'FREQ=YEARLY;BYMONTH=4,6,9,11;BYMONTHDAY=31',
      'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-30',
    ]) {
      expect(rruleProblem(rule), rule).toBe(NEVER_TEXT);
    }
    // 29 February comes round, in leap years.
    expect(rruleProblem('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29')).toBeNull();
  });

  it('refuses a rule whose step never lands on its days, from the task date', () => {
    // 1 December 2026 is a Tuesday: every 7 days is always a Tuesday.
    expect(WALK_REFUSALS).toContain(rruleProblem('FREQ=DAILY;INTERVAL=7;BYDAY=MO', day('2026-12-01')));
    expect(rruleProblem('FREQ=DAILY;INTERVAL=7;BYDAY=TU', day('2026-12-01'))).toBeNull();
    expect(() => completeTask(todo('FREQ=DAILY;INTERVAL=7;BYDAY=MO'))).toThrow(RecurrenceRuleError);
  });

  it('refuses the first Monday of April between the 15th and the 21st', () => {
    expect(WALK_REFUSALS).toContain(
      rruleProblem('FREQ=YEARLY;BYMONTH=4;BYDAY=1MO;BYMONTHDAY=15,16,17,18,19,20,21'),
    );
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
      'FREQ=DAILY;BYMONTH=4',
      'FREQ=WEEKLY;BYMONTH=4;BYDAY=MO',
      'FREQ=MONTHLY;BYMONTH=4;BYMONTHDAY=30',
      `FREQ=MONTHLY;BYMONTHDAY=${Array.from({ length: 32 }, (_, i) => (i % 31) + 1).join(',')}`,
    ]) {
      expect(rruleProblem(bad), bad).not.toBeNull();
    }
  });
});

describe('no rule holds the event loop', () => {
  // Rules the checks of their form let through, or that another client wrote, whose walk is dear: the
  // first lays out every candidate year in full (BYSETPOS over each month), 2.4 s to 3.4 s of a blocked
  // event loop when only candidates were counted.
  const DEAR = [
    'FREQ=YEARLY;BYSETPOS=-366;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYMONTH=1,2,3,4,5,6,7,8,9,10,11,12',
    'FREQ=MONTHLY;BYSETPOS=31;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYMONTH=2',
    'FREQ=WEEKLY;INTERVAL=9999;BYMONTH=2;BYDAY=MO',
    'FREQ=DAILY;BYMONTHDAY=31;BYMONTH=2',
  ];

  it('the first one runs out of time, not of candidates, and says so', () => {
    expect(rruleProblem(DEAR[0] as string, day('2026-01-06'))).toBe(TOO_DEAR_TEXT);
    expect(() => completeTask(todo(DEAR[0] as string, 'DTSTART;VALUE=DATE:20260106'))).toThrow(TOO_DEAR_TEXT);
  });

  it.each(DEAR)('%s is refused, checked or completed, within 250 ms', (rule) => {
    let problem: string | null = null;
    const check = timed(() => {
      problem = rruleProblem(rule, day('2026-01-06'));
    });
    expect(problem).not.toBeNull();
    expect(check).toBeLessThan(250);
    const complete = timed(() =>
      expect(() => completeTask(todo(rule, 'DTSTART;VALUE=DATE:20260106'))).toThrow(RecurrenceRuleError),
    );
    expect(complete).toBeLessThan(250);
  });

  it('guard alone stops the walk, by candidates and by time', () => {
    // @plimail/calendar is loaded too and stops a walk at 2 000 candidates with a CostlyRecurrenceError,
    // which nextInstance would wrap as the cause. Only guard throws first, with no cause.
    const rule = ICAL.Recur.fromString('FREQ=DAILY;INTERVAL=7;BYDAY=MO');
    const start = ICAL.Time.fromDateString('2026-12-01');
    const few = { left: 500, deadline: Number.POSITIVE_INFINITY };
    const err = (() => {
      try {
        nextInstance(rule, start, few);
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(RecurrenceRuleError);
    expect((err as Error).cause).toBeUndefined();
    expect(few.left).toBeLessThan(0);
    const late = { left: RULE_BUDGET, deadline: performance.now() - 1 };
    expect(() => nextInstance(rule, start, late)).toThrow(TOO_DEAR_TEXT);
    expect(RULE_BUDGET - late.left).toBeLessThan(100);
  });

  it('a fresh budget has its deadline ahead', () => {
    const b = ruleBudget();
    expect(b.left).toBe(RULE_BUDGET);
    expect(b.deadline).toBeGreaterThan(performance.now());
  });
});

describe('dates the rule gives, not the ones ical.js slides to', () => {
  const next = (rule: string, start: string) =>
    completeTask(todo(rule, `DTSTART;VALUE=DATE:${start}`)).task.start?.value;

  it('29 February comes in a leap year, not on 1 March', () => {
    expect(next('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', '20260106')).toBe('2028-02-29');
    expect(next('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', '20280229')).toBe('2032-02-29');
    expect(next('FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYMONTHDAY=29', '20280229')).toBe('2032-02-29');
    // Every fourth year from 2026 is never a leap year: no date, as RFC 5545 has it.
    expect(WALK_REFUSALS).toContain(
      rruleProblem('FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYMONTHDAY=29', day('2026-01-06')),
    );
    expect(() => completeTask(todo('FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYMONTHDAY=29'))).toThrow(
      RecurrenceRuleError,
    );
  });

  it('a yearly rule from 29 February, or a 31st, keeps its day', () => {
    expect(next('FREQ=YEARLY', '20280229')).toBe('2032-02-29');
    expect(next('FREQ=YEARLY;BYMONTH=2,3', '20260131')).toBe('2026-03-31');
    expect(next('FREQ=MONTHLY', '20260131')).toBe('2026-03-31');
    expect(next('FREQ=YEARLY;BYMONTH=2;BYDAY=-1SU', '20260131')).toBe('2026-02-22');
  });

  it('a MONTHLY rule another client wrote with BYMONTH never lands outside its months', () => {
    // ical.js gives 30 January first: skipped. It then skips April 2026 itself.
    expect(next('FREQ=MONTHLY;BYMONTH=4;BYMONTHDAY=30', '20260106')).toMatch(/^\d{4}-04-30$/);
    expect(next('FREQ=MONTHLY;BYMONTH=2,3;BYMONTHDAY=30,31', '20260106')).toBe('2026-03-30');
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
      // The time bound of guard (RULE_TIME_MS) plus slack for a loaded CI runner: a walk that escapes
      // guard takes seconds, not tens of milliseconds.
      expect(check, `check ${rule}`).toBeLessThan(250);
      expect(complete, `complete ${rule}`).toBeLessThan(250);
    }
    expect(accepted).toBeGreaterThan(20);
    expect(total).toBeLessThan(400 * 2 * RULE_TIME_MS);
    expect(worst).toBeLessThan(250);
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

  it('takes an UNTIL in UTC for a start in UTC or with a time zone, a floating one for a floating start', () => {
    // Zurich in winter (UTC+1) and in summer (UTC+2): a floating UNTIL would be compared without conversion
    for (const value of ['2026-12-04T09:00:00', '2026-07-04T09:00:00']) {
      const zurich = { value, dateOnly: false, tzid: 'Europe/Zurich' };
      expect(rruleProblem('FREQ=DAILY;UNTIL=20271231T080000Z', zurich)).toBeNull();
      expect(rruleProblem('FREQ=DAILY;UNTIL=20271231T090000', zurich)).toMatch(/UNTIL must be in UTC/);
      const floating = { value, dateOnly: false, tzid: null };
      expect(rruleProblem('FREQ=DAILY;UNTIL=20271231T090000', floating)).toBeNull();
      expect(rruleProblem('FREQ=DAILY;UNTIL=20271231T080000Z', floating)).toMatch(/UNTIL must be a floating/);
    }
    expect(rruleProblem('FREQ=DAILY;UNTIL=20261231T090000', dateTime)).toMatch(/UNTIL must be in UTC/);
    // the same from the ICAL.Time a stored VTODO gives (setRrule)
    const stored = ICAL.Component.fromString(
      'BEGIN:VTODO\r\nDTSTART;TZID=Europe/Zurich:20261204T090000\r\nDUE:20261204T090000\r\nEND:VTODO',
    );
    const zoned = stored.getFirstPropertyValue('dtstart') as InstanceType<typeof ICAL.Time>;
    const floatingTime = stored.getFirstPropertyValue('due') as InstanceType<typeof ICAL.Time>;
    expect(rruleProblem('FREQ=DAILY;UNTIL=20261231T090000', zoned)).toMatch(/UNTIL must be in UTC/);
    expect(rruleProblem('FREQ=DAILY;UNTIL=20261231T080000Z', zoned)).toBeNull();
    expect(rruleProblem('FREQ=DAILY;UNTIL=20261231T080000Z', floatingTime)).toMatch(
      /UNTIL must be a floating/,
    );
  });

  it('does not check without an anchor', () => {
    expect(rruleProblem('FREQ=DAILY;UNTIL=20261231T080000Z')).toBeNull();
  });
});

describe('rules that turn before any date is tried', () => {
  // Every 400 years the calendar repeats, so this one falls on Februaries of four Mondays for ever.
  const rule = 'FREQ=MONTHLY;INTERVAL=4800;BYDAY=5MO';

  it('refuses a monthly rule whose interval only falls on months without its day', () => {
    const since = performance.now();
    const problem = rruleProblem(rule, { value: '2026-02-02', dateOnly: true });
    expect(performance.now() - since).toBeLessThan(3000);
    expect([NEVER_TEXT, TOO_DEAR_TEXT]).toContain(problem);
  });

  it('guard alone stops it, with no cause from elsewhere', () => {
    const few = { left: 100, deadline: Number.POSITIVE_INFINITY };
    let err: unknown;
    try {
      nextInstance(ICAL.Recur.fromString(rule), ICAL.Time.fromDateString('2026-02-02'), few);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(RecurrenceRuleError);
    expect((err as Error).cause).toBeUndefined();
  });

  it('refuses a rule of a thousand BYDAY values within the time of a check', () => {
    const days = Array.from({ length: 53 }, (_, i) =>
      ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'].flatMap((d) => [
        `${i + 1}${d}`,
        `+${i + 1}${d}`,
        `-${i + 1}${d}`,
      ]),
    ).flat();
    const start = ICAL.Time.fromDateString('2026-02-02');
    const since = performance.now();
    expect(nextInstance(ICAL.Recur.fromString('FREQ=DAILY;COUNT=1'), start)).toBeNull();
    try {
      nextInstance(ICAL.Recur.fromString(`FREQ=YEARLY;BYDAY=${days.join(',')};BYSETPOS=300`), start);
    } catch (err) {
      expect(err).toBeInstanceOf(RecurrenceRuleError);
    }
    expect(performance.now() - since).toBeLessThan(3000);
  });
});
