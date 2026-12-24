// Bounds on what ical.js does with a text someone else wrote: an invitation received by mail, an event of
// a CalDAV server, a subscribed feed, an imported file. ical.js trusts the numbers of the text, and several
// of its loops turn as many times as the text says, or forever. This process also runs the mail engine, so
// one resource must not hold it. Loading this module patches the ical.js of the whole process.
//
// Work is counted in steps. One step is one candidate date a rule tests (check_contracting_rules), about a
// microsecond; the inner loops of a rule and of a time zone pay fractions of one (INNER). A rule may take
// MAX_STEPS_PER_OCCURRENCE from one occurrence to the next, which is the longest stretch that cannot give
// the event loop back, and MAX_STEPS_PER_RULE in all; the reader of a resource adds a budget of its own
// (withBudget). Past any of them the resource throws CostlyRecurrenceError, as a malformed one would throw.

import ICAL from 'ical.js';
import { CostlyRecurrenceError } from './errors.ts';

type Component = InstanceType<typeof ICAL.Component>;
type Recur = InstanceType<typeof ICAL.Recur>;
type Time = InstanceType<typeof ICAL.Time>;
type Timezone = InstanceType<typeof ICAL.Timezone>;

export const MAX_STEPS_PER_OCCURRENCE = 2000;
export const MAX_STEPS_PER_RULE = 60000;
/** Steps one time zone definition may take to expand. */
export const ZONE_STEPS = 7000;
/** What one turn of an inner loop costs: a day added, a BYDAY value read, a day of the year laid out. */
const INNER = 1 / 64;

/** The largest INTERVAL followed: ical.js adds the days of an interval one at a time. */
export const MAX_RULE_INTERVAL = 9999;
/** The most BYDAY values followed (all seven days with every rank of a month are 77): ical.js sorts them in n². */
export const MAX_RULE_BYDAY = 100;
/** The most RRULEs one event may have: each occurrence looks at them all. */
export const MAX_RULES = 50;
/** The most RDATE and EXDATE values of a resource: each is sorted, and converted to an instant. */
export const MAX_DATES = 10_000;
/** The most lines (folded ones count for one) of a resource. */
export const MAX_CONTENT_LINES = 100_000;
/** The most parameters of one property: ical.js reads the rest of the line again for each. */
export const MAX_PARAMETERS = 200;
/** How far ahead a time zone definition is expanded; later dates take its last offset. */
export const ZONE_HORIZON_YEARS = 100;
/** The Gregorian calendar repeats after 400 years, so a yearly rule empty that long is always empty. */
const CALENDAR_CYCLE_YEARS = 400;
/** The longest DURATION ical.js may add to a date, in seconds: it walks there month by month. */
const MAX_DURATION_SECONDS = 10_000 * 366 * 86400;

// ── Budgets ───────────────────────────────────────────────────────────────────

export type Budget = { left: number };
let budget: Budget | null = null;

/** Runs `fn`, which is synchronous, against a resource's step budget. */
export function withBudget<T>(steps: Budget, fn: () => T): T {
  const outer = budget;
  budget = steps;
  try {
    return fn();
  } finally {
    budget = outer;
  }
}

/** Charges the budget in force, if any, for work done outside a rule. */
export function pay(steps: number): void {
  if (!budget) return;
  budget.left -= steps;
  if (budget.left < 0) throw new CostlyRecurrenceError();
}

// ── Rules ─────────────────────────────────────────────────────────────────────

/**
 * Whether a rule is too large to follow. Its event is kept and shows its first occurrence (and its RDATEs),
 * and the rule stays in the resource as it was written.
 */
export function refusedRule(rule: Recur): boolean {
  const byDay = (rule.parts as Record<string, unknown[] | undefined>)?.BYDAY;
  return rule.interval > MAX_RULE_INTERVAL || (byDay?.length ?? 0) > MAX_RULE_BYDAY;
}

type RuleIterator = {
  plimailSteps?: number;
  plimailTotal?: number;
  plimailRefused?: boolean;
  /** Years laid out in a row that hold no instance. */
  plimailEmpty?: number;
  rule: Recur;
  dtstart: Time;
  last: Time;
  days: number[];
  completed: boolean;
  initialized: boolean;
  occurrence_number: number;
  init(): void;
  next(...args: unknown[]): Time | null;
  check_contracting_rules(): boolean;
  increment_monthday(inc: number): void;
  increment_month(): void;
  ruleDayOfWeek(dow: string, weekStart?: number): [number, number];
  expand_year_days(year: number): number;
  expand_by_day(year: number): number[];
};

function charge(it: RuleIterator, steps: number): void {
  it.plimailSteps = (it.plimailSteps ?? 0) + steps;
  it.plimailTotal = (it.plimailTotal ?? 0) + steps;
  if (it.plimailSteps > MAX_STEPS_PER_OCCURRENCE || it.plimailTotal > MAX_STEPS_PER_RULE) {
    throw new CostlyRecurrenceError();
  }
  pay(steps);
}

const rules = ICAL.RecurIterator.prototype as unknown as RuleIterator;
const original = {
  init: rules.init,
  next: rules.next,
  check: rules.check_contracting_rules,
  incrementMonthday: rules.increment_monthday,
  incrementMonth: rules.increment_month,
  ruleDayOfWeek: rules.ruleDayOfWeek,
  expandYearDays: rules.expand_year_days,
  expandByDay: rules.expand_by_day,
};

// A refused rule gives its DTSTART and ends.
rules.init = function init(this: RuleIterator) {
  if (!refusedRule(this.rule)) return original.init.call(this);
  this.plimailRefused = true;
  this.initialized = true;
  this.last = this.dtstart.clone();
};
rules.next = function next(this: RuleIterator, ...args: unknown[]) {
  if (this.plimailRefused) {
    if (this.occurrence_number > 0) this.completed = true;
    if (this.completed) return null;
    this.occurrence_number = 1;
    return this.last;
  }
  this.plimailSteps = 0;
  return original.next.apply(this, args);
};
rules.check_contracting_rules = function checkContractingRules(this: RuleIterator) {
  charge(this, 1);
  return original.check.call(this);
};
// DAILY and WEEKLY: a day at a time, INTERVAL (or 7 times it) times before a candidate is tested.
rules.increment_monthday = function incrementMonthday(this: RuleIterator, inc: number) {
  charge(this, inc * INNER);
  return original.incrementMonthday.call(this, inc);
};
// MONTHLY starts by looking for a month with the day of BYDAY, forever when INTERVAL only ever falls on
// months without it.
rules.increment_month = function incrementMonth(this: RuleIterator) {
  charge(this, 8 * INNER);
  return original.incrementMonth.call(this);
};
rules.ruleDayOfWeek = function ruleDayOfWeek(this: RuleIterator, dow: string, weekStart?: number) {
  charge(this, INNER);
  return original.ruleDayOfWeek.call(this, dow, weekStart);
};
rules.expand_by_day = function expandByDay(this: RuleIterator, year: number) {
  const days = original.expandByDay.call(this, year);
  charge(this, days.length * INNER);
  return days;
};
rules.expand_year_days = function expandYearDays(this: RuleIterator, year: number) {
  charge(this, 16 * INNER);
  const result = original.expandYearDays.call(this, year);
  charge(this, this.days.length * INNER);
  if (this.days.length) this.plimailEmpty = 0;
  else {
    this.plimailEmpty = (this.plimailEmpty ?? 0) + 1;
    // Only the start of a YEARLY rule turns this long, up to the year 20000: sent past it, it ends there as
    // it would have, with no occurrence.
    if (this.plimailEmpty >= CALENDAR_CYCLE_YEARS) this.last.year = 1_000_000;
  }
  return result;
};

// ── Durations ─────────────────────────────────────────────────────────────────

const times = ICAL.Time.prototype;
const addDuration = times.addDuration;
times.addDuration = function boundedAddDuration(this: Time, duration: InstanceType<typeof ICAL.Duration>) {
  // Written so that NaN fails too.
  if (!(Math.abs(duration.toSeconds()) <= MAX_DURATION_SECONDS))
    throw new RangeError('Duration out of range');
  return addDuration.call(this, duration);
};

// ── Time zones ────────────────────────────────────────────────────────────────

type ZoneInternals = {
  changes: unknown[];
  expandedUntilYear: number;
  _ensureCoverage(year: number): void;
};
type ZoneStatics = { adjust_change(...args: unknown[]): unknown };

const zones = ICAL.Timezone.prototype as unknown as ZoneInternals;
const ensureCoverage = zones._ensureCoverage;
// ical.js expands a definition again from its start for each later year it is asked about, adds the result
// to what it had, and leaves half of it when a rule throws. Here an expansion replaces the one before, or
// changes nothing; it stops at the horizon, and has a budget even where the caller has none.
zones._ensureCoverage = function boundedEnsureCoverage(this: ZoneInternals, year: number) {
  const wanted = Math.min(year, new Date().getFullYear() + ZONE_HORIZON_YEARS);
  const { changes, expandedUntilYear } = this;
  // Also for a definition that gave no transition, which ical.js goes over again at every conversion.
  if (expandedUntilYear > 0 && expandedUntilYear >= wanted) return;
  this.changes = [];
  try {
    withBudget(budget ?? { left: ZONE_STEPS }, () => ensureCoverage.call(this, wanted));
  } catch (err) {
    this.changes = changes;
    this.expandedUntilYear = expandedUntilYear;
    throw err;
  }
};
// Called for each transition laid out, and for each one a conversion walks past to find its own.
const zoneStatics = ICAL.Timezone as unknown as ZoneStatics;
const adjustChange = zoneStatics.adjust_change;
zoneStatics.adjust_change = function paidAdjustChange(this: unknown, ...args: unknown[]) {
  pay(INNER);
  return adjustChange.apply(this, args);
};

/** The size of what a zone holds once expanded, for a cache to bound. */
export const zoneTransitions = (zone: Timezone): number => (zone as unknown as ZoneInternals).changes.length;

// ── Reading a text ────────────────────────────────────────────────────────────

type Parser = {
  _parseParameters(line: string, start: number, designSet: unknown): unknown;
  _rfc6868Escape(value: string): string;
};
const parser = ICAL.parse as unknown as Parser;
const parseParameters = parser._parseParameters;
const rfc6868Escape = parser._rfc6868Escape;
let parameters = 0;
parser._parseParameters = function boundedParseParameters(line, start, designSet) {
  parameters = 0;
  return parseParameters.call(this, line, start, designSet);
};
// Called once for each parameter value.
parser._rfc6868Escape = function countedEscape(value) {
  if (++parameters > MAX_PARAMETERS) throw new ICAL.parse.ParserError('Too many parameters in a line');
  return rfc6868Escape.call(this, value);
};

function checkLines(ics: string): void {
  let lines = 1;
  for (let at = ics.indexOf('\n'); at !== -1; at = ics.indexOf('\n', at + 1)) {
    const next = ics.charCodeAt(at + 1);
    if (next === 32 || next === 9) continue;
    if (++lines > MAX_CONTENT_LINES) throw new CostlyRecurrenceError('A calendar object has too many lines');
  }
}

type RawProperty = [name: string, params: unknown, type: string, ...values: unknown[]];
type RawComponent = [name: string, properties: RawProperty[], components: RawComponent[]];

function checkDates(root: RawComponent): void {
  let dates = 0;
  const pending = [root];
  for (let c = pending.pop(); c; c = pending.pop()) {
    let ruleCount = 0;
    for (const p of c[1]) {
      if (p[0] === 'rdate' || p[0] === 'exdate') dates += p.length - 3;
      else if (p[0] === 'rrule') ruleCount++;
    }
    if (dates > MAX_DATES) throw new CostlyRecurrenceError('A calendar object has too many dates');
    if (ruleCount > MAX_RULES) throw new CostlyRecurrenceError('An event has too many recurrence rules');
    for (const sub of c[2]) pending.push(sub);
  }
}

/** The root component of an iCalendar text. Throws CostlyRecurrenceError for one too large to handle. */
export function parseIcal(ics: string): Component {
  checkLines(ics);
  const raw = ICAL.parse(ics) as unknown[];
  // Several objects in one text are an array of components, which no caller takes for a calendar.
  if (typeof raw[0] === 'string') checkDates(raw as unknown as RawComponent);
  return new ICAL.Component(raw);
}
