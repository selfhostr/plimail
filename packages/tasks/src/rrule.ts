// Recurrence rules (RFC 5545 3.3.10) of a task: which ones Plimail writes, and a bounded walk to the next
// instance.
//
// ical.js looks for the next instance of a rule in loops with no end of their own: a rule no day can
// satisfy (FREQ=DAILY;BYMONTHDAY=31;BYMONTH=2, or FREQ=DAILY;INTERVAL=7;BYDAY=MO from a Tuesday) keeps
// RecurIterator.next() turning forever, and the API process with it. And one candidate can be dear: a
// YEARLY rule with BYSETPOS lays out a whole year per candidate year. So every walk here goes through
// `guard`, which bounds it twice: by candidates (RULE_BUDGET) and by time (RULE_TIME_MS, the clock read
// at every candidate and at each year laid out). The search also stops at a horizon. A rule
// that gives no instance within these bounds is a RecurrenceRuleError (the routes answer 400), never a
// hang, and never more than a few tens of milliseconds of a blocked event loop.
//
// @plimail/calendar, which this package loads for CaldavError (src/errors.ts), also patches
// RecurIterator.prototype for the whole process (its src/icalEvents.ts: 2 000 candidates per occurrence,
// 60 000 per rule). The walks here do not count on it: `guard` bounds them alone, and rrule.test.ts holds
// a test only `guard` passes ("guard alone stops the walk"). The patch can only refuse sooner: a rule whose
// next instance is more than 2 000 candidates away is refused, which no rule a task uses comes near.
//
// ical.js also gives dates a rule does not allow: MONTHLY with BYMONTH starts in a month BYMONTH does not
// list, and YEARLY moves a day the month lacks to the next month (29 February to 1 March). Plimail does
// not write BYMONTH outside YEARLY, and every instance found is checked against the months and days of its
// rule (`keepsToRule`): one that breaks them is skipped, never written.

import ICAL from 'ical.js';

type Time = InstanceType<typeof ICAL.Time>;
type Recur = InstanceType<typeof ICAL.Recur>;
type Iterator = InstanceType<typeof ICAL.RecurIterator>;

/** A rule that cannot be followed: malformed, or with no instance within the bounds of `guard`. */
export class RecurrenceRuleError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RecurrenceRuleError';
  }
}

export const NEVER_TEXT = 'This repeat rule gives no date to repeat on';
/** The error when a walk runs out of time (RULE_TIME_MS) before it finds an instance. */
export const TOO_DEAR_TEXT = 'This repeat rule takes too long to work out';

/**
 * Days (or other candidates) ical.js may try in one walk: 50 000 is 136 years of a daily rule, far more
 * than the sparsest real rule (29 February, or a weekday on it, comes round within 28 years) and a few
 * tens of milliseconds of CPU.
 */
export const RULE_BUDGET = 50_000;
/** Milliseconds one check or one completion may spend walking rules, all of its rules together. */
export const RULE_TIME_MS = 75;
/**
 * The largest INTERVAL walked, the one Plimail writes too: ical.js steps a DAILY or WEEKLY interval one day
 * at a time, so a single candidate of FREQ=WEEKLY;INTERVAL=9999 already costs some 70 000 steps (several
 * milliseconds), and a larger one another client wrote could hold the loop within one candidate.
 */
export const MAX_INTERVAL = 9999;

/** What a walk may still spend: candidates left, and the `performance.now()` it must stop by. */
export type RuleBudget = { left: number; deadline: number };

/** A fresh budget: one per check or completion, shared by every rule it walks. */
export function ruleBudget(): RuleBudget {
  return { left: RULE_BUDGET, deadline: performance.now() + RULE_TIME_MS };
}
/** How far past its start a rule is searched for an instance. Bounds the YEARLY set-up of ical.js too. */
export const HORIZON_YEARS = 400;

/** The frequencies a rule Plimail writes may use: a task repeats by the day at most. */
const WRITABLE_FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
const WEEKDAY = '(?:MO|TU|WE|TH|FR|SA|SU)';
const NUMBER_LIST = /^[+-]?\d{1,3}(,[+-]?\d{1,3})*$/;
/** Values a BY part may list: more is not a task's rule. */
const MAX_VALUES = 31;
/** The longest month of each month (February in a leap year). */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Where each part may appear (RFC 5545 3.3.10, its table of BYxxx parts), for the frequencies Plimail
 * writes. BYSECOND, BYMINUTE and BYHOUR are left out: a task repeats on days, not times. BYMONTH is
 * YEARLY only, narrower than the RFC: ical.js does not keep to it in a MONTHLY rule (FREQ=MONTHLY;BYMONTH=4;
 * BYMONTHDAY=30 from 6 January gives 30 January), and no Plimail screen writes it elsewhere.
 */
const PARTS_BY_FREQ: Record<string, Set<string>> = {
  DAILY: new Set(['BYMONTHDAY', 'BYDAY', 'BYSETPOS']),
  WEEKLY: new Set(['BYDAY', 'BYSETPOS']),
  MONTHLY: new Set(['BYMONTHDAY', 'BYDAY', 'BYSETPOS']),
  YEARLY: new Set(['BYMONTH', 'BYWEEKNO', 'BYYEARDAY', 'BYMONTHDAY', 'BYDAY', 'BYSETPOS']),
};
const COMMON_PARTS = new Set(['FREQ', 'UNTIL', 'COUNT', 'INTERVAL', 'WKST']);

function numbers(value: string, min: number, max: number): number[] | null {
  if (!NUMBER_LIST.test(value)) return null;
  const list = value.split(',').map(Number);
  if (list.length > MAX_VALUES || list.some((n) => n === 0 || n < -max || n > max || (min > 0 && n < min))) {
    return null;
  }
  return list;
}

/**
 * Why `rule` (an RRULE value, `FREQ=...;...`) cannot be written, or null when it can:
 * - the parts of RFC 5545 3.3.10, each once; FREQ daily to yearly; INTERVAL and COUNT 1 to 9999, not both
 *   COUNT and UNTIL;
 * - each BY part only where its frequency allows it, in range: BYMONTH 1-12 (YEARLY only), BYMONTHDAY ±1-31, BYYEARDAY
 *   ±1-366, BYWEEKNO ±1-53, BYSETPOS ±1-366 with another BY part, BYDAY plain weekdays except for MONTHLY
 *   (ordinal ±1-5) and YEARLY (±1-53, none with BYWEEKNO); at most 31 values each;
 * - no impossible day: a BYMONTHDAY none of the months of BYMONTH has;
 * - an UNTIL of the same value type as `anchor` (RFC 5545 3.3.10: a DATE start takes a DATE, a DATE-TIME start
 *   a DATE-TIME, in UTC when the start is in UTC or has a time zone, floating when it is floating), checked
 *   only when an anchor is given;
 * - and, walked from `anchor` (the task's start or due date; 1 January 2026 when not given) under the
 *   bounds of `guard`, an instance comes, or the rule ends by its COUNT or UNTIL.
 */
export function rruleProblem(rule: string, anchor?: Time | DateValue | null): string | null {
  const parts = rule.split(';');
  if (parts.some((p) => !/^[A-Z]+=[A-Za-z0-9,+:-]+$/i.test(p))) return 'Invalid repeat rule';
  const map = new Map<string, string>();
  for (const p of parts) {
    const at = p.indexOf('=');
    const name = p.slice(0, at).toUpperCase();
    if (map.has(name)) return 'Invalid repeat rule';
    map.set(name, p.slice(at + 1).toUpperCase());
  }
  const freq = map.get('FREQ');
  if (!freq) return 'A repeat rule needs a FREQ';
  const allowed = PARTS_BY_FREQ[freq];
  if (!allowed || !WRITABLE_FREQS.has(freq)) {
    return /^(SECONDLY|MINUTELY|HOURLY)$/.test(freq)
      ? 'A task repeats daily, weekly, monthly or yearly'
      : 'Invalid repeat rule';
  }
  for (const name of map.keys()) {
    if (!COMMON_PARTS.has(name) && !allowed.has(name))
      return `A ${freq.toLowerCase()} rule cannot use ${name}`;
  }
  if (map.has('COUNT') && map.has('UNTIL')) return 'A repeat rule takes COUNT or UNTIL, not both';
  const until = map.get('UNTIL');
  if (until !== undefined && anchor) {
    const kind = anchorKind(anchor);
    const untilKind = !until.includes('T') ? 'date' : until.endsWith('Z') ? 'fixed' : 'floating';
    if (kind !== untilKind) {
      if (kind === 'date') return 'UNTIL must be a date, like the start or due date';
      if (untilKind === 'date') return 'UNTIL must be a date and time, like the start or due date';
      // RFC 5545 3.3.10: a start in UTC or with a time zone takes an UNTIL in UTC, a floating one a floating one
      return kind === 'fixed'
        ? 'UNTIL must be in UTC (ending in Z), as the start or due date has a time zone'
        : 'UNTIL must be a floating time (no Z), like the start or due date';
    }
  }
  for (const name of ['INTERVAL', 'COUNT']) {
    const v = map.get(name);
    if (v !== undefined && !/^[1-9]\d{0,3}$/.test(v)) return 'Invalid repeat rule';
  }
  const wkst = map.get('WKST');
  if (wkst !== undefined && !new RegExp(`^${WEEKDAY}$`).test(wkst)) return 'Invalid repeat rule';

  const months = map.has('BYMONTH') ? numbers(map.get('BYMONTH') as string, 1, 12) : null;
  if (map.has('BYMONTH') && !months) return 'Invalid repeat rule';
  const monthDays = map.has('BYMONTHDAY') ? numbers(map.get('BYMONTHDAY') as string, 0, 31) : null;
  if (map.has('BYMONTHDAY') && !monthDays) return 'Invalid repeat rule';
  for (const [name, max] of [
    ['BYYEARDAY', 366],
    ['BYWEEKNO', 53],
    ['BYSETPOS', 366],
  ] as const) {
    const v = map.get(name);
    if (v !== undefined && !numbers(v, 0, max)) return 'Invalid repeat rule';
  }
  if (map.has('BYSETPOS') && ![...map.keys()].some((k) => k.startsWith('BY') && k !== 'BYSETPOS')) {
    return 'Invalid repeat rule';
  }
  const byDay = map.get('BYDAY');
  if (byDay !== undefined) {
    const ordinal = freq === 'MONTHLY' ? 5 : freq === 'YEARLY' && !map.has('BYWEEKNO') ? 53 : 0;
    const items = byDay.split(',');
    if (items.length > MAX_VALUES) return 'Invalid repeat rule';
    for (const item of items) {
      const m = new RegExp(`^([+-]?\\d{1,2})?(${WEEKDAY})$`).exec(item);
      if (!m) return 'Invalid repeat rule';
      if (m[1] !== undefined) {
        const n = Math.abs(Number(m[1]));
        if (n === 0 || n > ordinal) return 'Invalid repeat rule';
      }
    }
  }
  // A day of the month that none of the months listed has (31 February, 31 April...).
  if (monthDays) {
    const inMonths = months ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    if (!monthDays.some((d) => inMonths.some((m) => Math.abs(d) <= (MONTH_DAYS[m - 1] as number)))) {
      return NEVER_TEXT;
    }
  }

  let recur: Recur;
  try {
    recur = ICAL.Recur.fromString(rule);
  } catch {
    return 'Invalid repeat rule';
  }
  try {
    const start =
      anchor instanceof ICAL.Time ? anchor : anchor ? timeOf(anchor) : ICAL.Time.fromDateString('2026-01-01');
    if (!start) return 'Invalid repeat rule';
    nextInstance(recur, start);
  } catch (err) {
    if (err instanceof RecurrenceRuleError) return err.message;
    throw err;
  }
  return null;
}

/** A task's date as the API carries it (`YYYY-MM-DD`, or `YYYY-MM-DDTHH:MM:SS` with an optional `Z`). */
export type DateValue = { value: string; dateOnly: boolean; tzid?: string | null };

/**
 * What an UNTIL must look like for this start or due date (RFC 5545 3.3.10): `date`, `fixed` (UTC or with a
 * time zone: UNTIL in UTC) or `floating` (UNTIL floating too).
 */
export function anchorKind(anchor: Time | DateValue): 'date' | 'fixed' | 'floating' {
  if (anchor instanceof ICAL.Time) {
    if (anchor.isDate) return 'date';
    const zone = anchor.zone;
    // `timezone`: the TZID of a value whose VTIMEZONE is not registered (untyped in ical.js)
    const tzid = (anchor as { timezone?: unknown }).timezone;
    const zoned = Boolean(tzid) || (zone != null && zone !== ICAL.Timezone.localTimezone);
    return zoned ? 'fixed' : 'floating';
  }
  if (anchor.dateOnly) return 'date';
  return anchor.value.endsWith('Z') || anchor.tzid ? 'fixed' : 'floating';
}

function timeOf(d: DateValue): Time | null {
  try {
    if (d.dateOnly) return ICAL.Time.fromDateString(d.value);
    const t = ICAL.Time.fromDateTimeString(d.value.replace(/Z$/, ''));
    if (d.value.endsWith('Z')) t.zone = ICAL.Timezone.utcTimezone;
    return t;
  } catch {
    return null;
  }
}

type Hooked = {
  check_contracting_rules(): boolean;
  expand_year_days(year: number): number;
  increment_month(): void;
  ruleDayOfWeek(dow: string, weekStart?: number): [number, number];
  init(): void;
};

/**
 * Makes `it` give up once `budget` is spent: each candidate day ical.js checks costs one, and the clock is
 * read at every candidate (one candidate can cost milliseconds) and at each year ical.js lays out (expand_year_days, the dear step
 * of a YEARLY rule, also run in a loop of its own when the iterator starts). Every loop of
 * RecurIterator.next() checks its candidate with check_contracting_rules, so none turns past the budget.
 */
export function guard(it: Iterator, budget: RuleBudget): Iterator {
  const hooked = it as unknown as Hooked;
  const check = hooked.check_contracting_rules.bind(it);
  const expand = hooked.expand_year_days.bind(it);
  const nextMonth = hooked.increment_month.bind(it);
  const dayOfWeek = hooked.ruleDayOfWeek.bind(it);
  hooked.check_contracting_rules = () => {
    if (--budget.left < 0) throw new RecurrenceRuleError(NEVER_TEXT);
    if (performance.now() > budget.deadline) throw new RecurrenceRuleError(TOO_DEAR_TEXT);
    // Past the rule's end (the horizon of withHorizon, at the latest): taking the candidate lets next()
    // see it is past UNTIL and end, instead of turning on candidates no instance can come from.
    const self = it as unknown as { last: Time | null; rule: Recur };
    if (self.rule.until && self.last && self.last.compare(self.rule.until) > 0) return true;
    return check();
  };
  hooked.expand_year_days = (year: number) => {
    if (--budget.left < 0) throw new RecurrenceRuleError(NEVER_TEXT);
    if (performance.now() > budget.deadline) throw new RecurrenceRuleError(TOO_DEAR_TEXT);
    return expand(year);
  };
  // A MONTHLY rule starts by turning month after month to its BYDAY, before any candidate is checked: forever
  // when its INTERVAL only falls on months without that day. The clock is enough for the BYDAY values.
  hooked.increment_month = () => {
    if (--budget.left < 0) throw new RecurrenceRuleError(NEVER_TEXT);
    if (performance.now() > budget.deadline) throw new RecurrenceRuleError(TOO_DEAR_TEXT);
    nextMonth();
  };
  let read = 0;
  hooked.ruleDayOfWeek = (dow, weekStart) => {
    if (++read % 256 === 0 && performance.now() > budget.deadline)
      throw new RecurrenceRuleError(TOO_DEAR_TEXT);
    return dayOfWeek(dow, weekStart);
  };
  return it;
}

/** An iterator of `rule` from `start`, guarded before it starts: its set-up walks years too. */
export function guardedIterator(rule: Recur, start: Time, budget: RuleBudget): Iterator {
  const it = new ICAL.RecurIterator({ rule, dtstart: start, initialized: true });
  guard(it, budget);
  // What the constructor does without `initialized`, now under the budget.
  (it as unknown as Hooked).init();
  return it;
}

const DAY_PARTS = ['BYDAY', 'BYMONTHDAY', 'BYYEARDAY', 'BYWEEKNO'];

/**
 * Whether `t`, an instance ical.js gave for `rule` started at `start`, keeps to the months and days of the
 * rule: its BYMONTH and BYMONTHDAY, or, for a MONTHLY or YEARLY rule without them, the day (and, YEARLY,
 * the month) of `start` (RFC 5545 3.3.10: what the rule does not say comes from DTSTART). ical.js breaks
 * them in a few cases: 29 February moved to 1 March, a 31st moved into the next month, a MONTHLY rule's
 * BYMONTH not kept in its first month.
 */
export function keepsToRule(rule: Recur, start: Time, t: Time): boolean {
  const parts = rule.parts as Record<string, (number | string)[] | undefined>;
  const byDayParts = DAY_PARTS.some((p) => parts[p]);
  const yearly = rule.freq === 'YEARLY';
  const months =
    (parts.BYMONTH as number[] | undefined) ?? (yearly && !byDayParts ? [start.month] : undefined);
  const monthDays =
    (parts.BYMONTHDAY as number[] | undefined) ??
    ((yearly || rule.freq === 'MONTHLY') && !byDayParts ? [start.day] : undefined);
  if (months && !months.includes(t.month)) return false;
  if (monthDays) {
    const length = ICAL.Time.daysInMonth(t.month, t.year);
    if (!monthDays.some((d) => d === t.day || d === t.day - length - 1)) return false;
  }
  return true;
}

/** `rule` with an UNTIL at the horizon from `start` when it has none nearer, for the YEARLY set-up of ical.js. */
export function withHorizon(rule: Recur, start: Time): Recur {
  const capped = rule.clone();
  const horizon = start.clone();
  horizon.year += HORIZON_YEARS;
  if (!capped.until || capped.until.compare(horizon) > 0) capped.until = horizon;
  return capped;
}

/**
 * The first instance of `rule`, started at `start`, after `start` and keeping to the rule (`keepsToRule`);
 * null when the rule ends (COUNT, UNTIL) first. A rule that gives none within the budget and the horizon
 * is a RecurrenceRuleError.
 */
export function nextInstance(rule: Recur, start: Time, budget: RuleBudget = ruleBudget()): Time | null {
  if (rule.interval > MAX_INTERVAL) throw new RecurrenceRuleError('Invalid repeat rule');
  let it: Iterator;
  try {
    it = guardedIterator(withHorizon(rule, start), start, budget);
  } catch (err) {
    if (err instanceof RecurrenceRuleError) throw err;
    throw new RecurrenceRuleError(NEVER_TEXT, { cause: err });
  }
  let given = 0;
  try {
    for (let t = it.next(); t; t = it.next()) {
      given++;
      if (t.compare(start) > 0 && keepsToRule(rule, start, t)) return t;
    }
  } catch (err) {
    if (err instanceof RecurrenceRuleError) throw err;
    throw new RecurrenceRuleError(NEVER_TEXT, { cause: err });
  }
  // Ended: by its own COUNT or UNTIL, or only by the horizon added here.
  const ownEnd =
    (rule.count != null && given >= rule.count) ||
    (rule.until != null && rule.until.compare(withHorizon(rule, start).until as Time) <= 0);
  if (!ownEnd) throw new RecurrenceRuleError(NEVER_TEXT);
  return null;
}
