// Recurrence rules (RFC 5545 3.3.10) of a task: which ones Plimail writes, and a bounded walk to the next
// instance.
//
// ical.js looks for the next instance of a rule in loops with no end of their own: a rule no day can
// satisfy (FREQ=DAILY;BYMONTHDAY=31;BYMONTH=2, or FREQ=DAILY;INTERVAL=7;BYDAY=MO from a Tuesday) keeps
// RecurIterator.next() turning forever, and the API process with it. So every walk here goes through
// `guard`: each day ical.js tries counts against a budget, the search stops at a horizon, and a rule that
// gives no instance within them is a RecurrenceRuleError (the routes answer 400), never a hang.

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

/**
 * Days (or other candidates) ical.js may try in one walk: 50 000 is 136 years of a daily rule, far more
 * than the sparsest real rule (29 February, or a weekday on it, comes round within 28 years) and a few
 * tens of milliseconds of CPU.
 */
export const RULE_BUDGET = 50_000;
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
 * writes. BYSECOND, BYMINUTE and BYHOUR are left out: a task repeats on days, not times.
 */
const PARTS_BY_FREQ: Record<string, Set<string>> = {
  DAILY: new Set(['BYMONTH', 'BYMONTHDAY', 'BYDAY', 'BYSETPOS']),
  WEEKLY: new Set(['BYMONTH', 'BYDAY', 'BYSETPOS']),
  MONTHLY: new Set(['BYMONTH', 'BYMONTHDAY', 'BYDAY', 'BYSETPOS']),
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
 * - each BY part only where its frequency allows it, in range: BYMONTH 1-12, BYMONTHDAY ±1-31, BYYEARDAY
 *   ±1-366, BYWEEKNO ±1-53, BYSETPOS ±1-366 with another BY part, BYDAY plain weekdays except for MONTHLY
 *   (ordinal ±1-5) and YEARLY (±1-53, none with BYWEEKNO); at most 31 values each;
 * - no impossible day: a BYMONTHDAY none of the months of BYMONTH has;
 * - an UNTIL of the same value type as `anchor` (RFC 5545 3.3.10: a DATE start takes a DATE, a DATE-TIME start
 *   a DATE-TIME), checked only when an anchor is given;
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
    const anchorIsDate = anchor instanceof ICAL.Time ? anchor.isDate : anchor.dateOnly;
    const untilIsDate = !until.includes('T');
    if (anchorIsDate !== untilIsDate) {
      return anchorIsDate
        ? 'UNTIL must be a date, like the start or due date'
        : 'UNTIL must be a date and time, like the start or due date';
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
export type DateValue = { value: string; dateOnly: boolean };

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

/**
 * Makes `it` give up past `budget.left` tries: each candidate day ical.js checks costs one. Every loop of
 * RecurIterator.next() checks its candidate with check_contracting_rules, so none turns past the budget.
 */
export function guard(it: Iterator, budget: { left: number }): Iterator {
  const check = it.check_contracting_rules.bind(it);
  it.check_contracting_rules = () => {
    if (--budget.left < 0) throw new RecurrenceRuleError(NEVER_TEXT);
    return check();
  };
  return it;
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
 * The first instance of `rule`, started at `start`, after `start`; null when the rule ends (COUNT, UNTIL)
 * first. A rule that gives none within the budget and the horizon is a RecurrenceRuleError.
 */
export function nextInstance(rule: Recur, start: Time, budget = { left: RULE_BUDGET }): Time | null {
  let it: Iterator;
  try {
    it = guard(withHorizon(rule, start).iterator(start), budget);
  } catch (err) {
    if (err instanceof RecurrenceRuleError) throw err;
    throw new RecurrenceRuleError(NEVER_TEXT, { cause: err });
  }
  let given = 0;
  try {
    for (let t = it.next(); t; t = it.next()) {
      given++;
      if (t.compare(start) > 0) return t;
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
