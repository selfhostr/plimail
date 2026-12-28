// Pure iCalendar handling for the CalDAV client: reading a calendar resource into occurrences, and
// editing one without losing what Plimail does not model. A resource is edited in place, never
// regenerated, so properties another client wrote (X-*, attachments, attendees) survive the round trip.
//
// Ported from the old backend's services/icalEvents.js, see the PR of issue #20.

import { randomUUID } from 'node:crypto';
import ICAL from 'ical.js';
import { CalendarCodeError, CalendarNotFoundError, CostlyRecurrenceError, isCostly } from './errors.ts';
import { icalColorHex, icalColorName } from './eventColor.ts';
import {
  type Budget,
  MAX_STEPS_PER_RULE,
  parseIcal,
  pay,
  refusedRule,
  withBudget,
  ZONE_STEPS,
  zoneTransitions,
} from './icalGuard.ts';

type Component = InstanceType<typeof ICAL.Component>;
type Property = InstanceType<typeof ICAL.Property>;
type Time = InstanceType<typeof ICAL.Time>;
type Timezone = InstanceType<typeof ICAL.Timezone>;
type Recur = InstanceType<typeof ICAL.Recur>;
type RecurParts = Record<string, (string | number)[] | undefined>;

// Occurrences walked for one series in one window. The walk starts near the window, not at DTSTART
// (seriesIterator), so a series of decades costs what its window holds; only the series that cannot
// be moved on (a COUNT with BYxxx parts, several RRULEs) walk from their first occurrence. The walk
// gives the event loop back as it goes (expandResourceAsync) and the work behind it is bounded in
// steps below, so the cap is about correctness, not about a hostile calendar.
export const MAX_ITERATIONS = 20000;
// resourceInfo only needs where a series ends, which it walks for at most this many occurrences.
const RANGE_SCAN_LIMIT = 1000;
const DAY_MS = 86400000;
/** The last instant a JS Date can hold, minus a day: "no end" for a window. */
export const FAR_FUTURE_MS = 8.64e15 - DAY_MS;

// Steps (icalGuard.ts) one resource may take: to expand it for one window, and to read it where nothing is
// expanded.
export const EXPANSION_STEPS = 60000;
const RESOURCE_INFO_STEPS = 10000;

/**
 * This process also runs the mail engine, so long CPU work gives the event loop back: the function
 * returned waits a turn (setImmediate) once sliceMs of work has passed since it last did.
 */
export function eventLoopYielder(sliceMs = 10): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < sliceMs) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
    since = performance.now();
  };
}

const PRODID = '-//Plimail//CalDAV//EN';
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

const utcZone = (): Timezone => ICAL.Timezone.utcTimezone;
const isUtc = (time: Time | null | undefined): boolean => time?.zone === utcZone();

function newTime(data: {
  year: number;
  month: number;
  day: number;
  hour?: number;
  minute?: number;
  second?: number;
  isDate: boolean;
}): Time {
  return new ICAL.Time(data, undefined as unknown as Timezone);
}

const timeFromString = (value: string): Time => ICAL.Time.fromString(value, null);

// Building a formatter is by far the slowest step of expanding a long series.
const formatters = new Map<string, Intl.DateTimeFormat | null>();
// Longer than any zone name, prefix included: every suffix of the name is tried below.
const MAX_TZID = 255;
function formatterFor(tz: string): Intl.DateTimeFormat | null {
  if (tz.length > MAX_TZID) return null;
  const known = formatters.get(tz);
  if (known !== undefined) return known;
  let formatter: Intl.DateTimeFormat | null = null;
  // Some clients prefix the IANA name, as in /freeassociation.sourceforge.net/Europe/Zurich.
  const segments = tz.split('/').filter(Boolean);
  const names = [tz, ...segments.slice(1).map((_, i) => segments.slice(i + 1).join('/'))];
  for (const timeZone of names) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
      break;
    } catch {
      // not a zone Intl knows
    }
  }
  if (formatters.size > 500) formatters.clear();
  formatters.set(tz, formatter);
  return formatter;
}

const isIana = (tzid: string | null | undefined): tzid is string => Boolean(tzid && formatterFor(tzid));

type Wall = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function wallParts(ms: number, tz: string): Wall {
  const formatter = formatterFor(tz);
  if (!formatter) throw new Error(`Unknown time zone ${tz}`);
  const parts = formatter.formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

function offsetMs(ms: number, tz: string): number {
  const w = wallParts(ms, tz);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(ms / 1000) * 1000;
}

// The second pass settles a wall clock next to a DST change.
function wallToUtc(t: Wall, tz: string): number {
  const wall = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  const first = wall - offsetMs(wall, tz);
  return wall - offsetMs(first, tz);
}

/**
 * The time zones a resource defines, each expanded when a date first needs it, and the zone floating times are
 * read in. `steps` is what all of them together may take: an object can hold hundreds of definitions.
 */
type Zones = {
  defined: Map<string, Component>;
  byId: Map<string, Timezone>;
  steps: Budget;
  floatingTz: string | null;
};

// Date-times are resolved through Intl for real IANA zones and through the resource's own
// VTIMEZONE otherwise (Outlook's "Romance Standard Time"). A floating time, or an unknown zone with
// no definition, is read in the viewer's zone when known, else as UTC.
function toUtcMs(time: Time, tzid: string | null, zones: Zones | null): number {
  if (isUtc(time)) return time.toUnixTime() * 1000;
  if (isIana(tzid)) return wallToUtc(time, tzid);
  const zone = zoneOf(zones, tzid);
  if (zone) {
    const copy = time.clone();
    copy.zone = zone;
    return copy.toUnixTime() * 1000;
  }
  if (zones?.floatingTz) return wallToUtc(time, zones.floatingTz);
  return Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
}

// An ICAL.Timezone works out its transitions from the definition's start, often 1601, and keeps
// them on the instance. Every event of a server repeats the same VTIMEZONE, so instances are shared
// by definition: one per event took 50 ms each and blocked the process on a large calendar.
type SharedZone = { zone: Timezone | null; weight: number };
const sharedZones = new Map<string, SharedZone>();
const SHARED_ZONES = 200;
// What the cache holds, counted in characters of definition and in transitions.
const SHARED_ZONES_WEIGHT = 20_000_000;
let sharedWeight = 0;

function sharedZone(vtz: Component, tzid: string, steps: Budget): Timezone {
  const key = JSON.stringify(vtz.toJSON());
  let entry = sharedZones.get(key);
  // Taken out and put back, so that the first entry is the one not used for longest.
  sharedZones.delete(key);
  if (!entry) {
    let zone: Timezone | null = new ICAL.Timezone({ component: vtz, tzid });
    // ical.js expands a definition in one go, from its start to a few years ahead, on first use.
    // Doing that here against a budget of its own refuses a definition whose rules would take long
    // (FREQ=SECONDLY since 1601) before reading an event in it can hold the process. Any other
    // failure is left to surface where the zone is used.
    const alone = steps.left >= ZONE_STEPS;
    try {
      const z = zone;
      withBudget(steps, () => z.utcOffset(ICAL.Time.now()));
    } catch (err) {
      if (isCostly(err)) {
        // The other zones of the object spent the budget. This one may be fine, and the cache serves everybody.
        if (!alone) throw err;
        zone = null;
      }
    }
    entry = { zone, weight: key.length + (zone ? 100 * zoneTransitions(zone) : 0) };
    sharedWeight += entry.weight;
  }
  sharedZones.set(key, entry);
  for (const [oldest, { weight }] of sharedZones) {
    if (oldest === key || (sharedZones.size <= SHARED_ZONES && sharedWeight <= SHARED_ZONES_WEIGHT)) break;
    sharedZones.delete(oldest);
    sharedWeight -= weight;
  }
  if (!entry.zone) throw new CostlyRecurrenceError();
  return entry.zone;
}

function zonesOf(root: Component, floatingTz?: string | null): Zones {
  const defined = new Map<string, Component>();
  for (const vtz of root.getAllSubcomponents('vtimezone')) {
    const tzid = vtz.getFirstPropertyValue('tzid');
    if (typeof tzid === 'string' && tzid) defined.set(tzid, vtz);
  }
  return {
    defined,
    byId: new Map(),
    steps: { left: ZONE_STEPS },
    floatingTz: isIana(floatingTz) ? floatingTz : null,
  };
}

function zoneOf(zones: Zones | null, tzid: string | null): Timezone | undefined {
  if (!zones || !tzid) return undefined;
  const known = zones.byId.get(tzid);
  if (known) return known;
  const vtz = zones.defined.get(tzid);
  if (!vtz) return undefined;
  const zone = sharedZone(vtz, tzid, zones.steps);
  zones.byId.set(tzid, zone);
  return zone;
}

// The wall clock of an instant in a zone, by the same rules as toUtcMs.
function utcToWall(ms: number, tzid: string | null, zones: Zones | null): Wall {
  if (isIana(tzid)) return wallParts(ms, tzid);
  const zone = zoneOf(zones, tzid);
  if (zone) {
    const { year, month, day, hour, minute, second } = ICAL.Time.fromJSDate(new Date(ms), true).convertToZone(
      zone,
    );
    return { year, month, day, hour, minute, second };
  }
  if (zones?.floatingTz) return wallParts(ms, zones.floatingTz);
  const d = new Date(ms);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

function parseRoot(ics: string): Component {
  const root = parseIcal(ics);
  if (root.name !== 'vcalendar') throw new Error('Not an iCalendar object');
  return root;
}

function tzidOf(prop: Property | null | undefined): string | null {
  const value = prop?.getParameter('tzid');
  return typeof value === 'string' && value ? value : null;
}
const isoDate = (t: { year: number; month: number; day: number }): string =>
  `${String(t.year).padStart(4, '0')}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
const dateToMs = (d: string): number => Date.parse(`${d}T00:00:00Z`);
const msToDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const pad2 = (n: number): string => String(n).padStart(2, '0');

const timeValue = (prop: Property | null | undefined): Time | null => {
  const v = prop?.getFirstValue();
  return v instanceof ICAL.Time ? v : null;
};

type Bounds = { start: Time; startMs: number; endMs: number; tzid: string | null; allDay: boolean };

function bounds(vevent: Component, zones: Zones | null): Bounds | null {
  const startProp = vevent.getFirstProperty('dtstart');
  const start = timeValue(startProp);
  if (!start) return null;
  const tzid = tzidOf(startProp);
  const allDay = start.isDate;
  const startMs = allDay ? dateToMs(isoDate(start)) : toUtcMs(start, tzid, zones);
  const endProp = vevent.getFirstProperty('dtend');
  const end = timeValue(endProp);
  let endMs: number;
  if (end) {
    endMs = allDay ? dateToMs(isoDate(end)) : toUtcMs(end, tzidOf(endProp) || tzid, zones);
  } else {
    const duration = vevent.getFirstPropertyValue('duration');
    endMs = startMs + (duration instanceof ICAL.Duration ? duration.toSeconds() * 1000 : allDay ? DAY_MS : 0);
  }
  if (endMs < startMs) endMs = startMs;
  return { start, startMs, endMs, tzid, allDay };
}

function masterAndOverrides(root: Component): { master: Component | null; overrides: Component[] } {
  const events = root.getAllSubcomponents('vevent');
  return {
    master: events.find((e) => !e.hasProperty('recurrence-id')) ?? null,
    overrides: events.filter((e) => e.hasProperty('recurrence-id')),
  };
}

type OccurrenceKey = string | number;

function occurrenceKey(time: Time, tzid: string | null, zones: Zones | null): OccurrenceKey {
  return time.isDate ? isoDate(time) : toUtcMs(time, tzid, zones);
}

function isSeries(master: Component): boolean {
  return master.hasProperty('rrule') || master.hasProperty('rdate');
}

const rulesOf = (vevent: Component): Recur[] =>
  vevent
    .getAllProperties('rrule')
    .map((p) => p.getFirstValue())
    .filter((r): r is Recur => r instanceof ICAL.Recur);

// The rules an expansion follows. One that is refused gives the first occurrence only (icalGuard.ts).
const followedRules = (vevent: Component): Recur[] => rulesOf(vevent).filter((r) => !refusedRule(r));

// Every occurrence of a series from `start`, DTSTART unless given. What ICAL.Event.iterator returns, without
// ICAL.Event, which sorts the exceptions of the resource again for each one it finds.
const walkFrom = (master: Component, start?: Time): Expansion =>
  new ICAL.RecurExpansion({
    component: master,
    dtstart: start ?? (master.getFirstPropertyValue('dtstart') as Time),
  });

// The end of a series' last occurrence: read from UNTIL where every rule has one, walked for only a
// short COUNT. Null for a series that never ends or would take too long to walk, which only makes
// its row match more date ranges.
function seriesEnd(master: Component, b: Bounds, zones: Zones): number | null {
  const rules = followedRules(master);
  if (rules.some((r) => !r.until && !r.count)) return null;
  const duration = b.endMs - b.startMs;
  if (rules.length && rules.every((r) => r.until) && !master.hasProperty('rdate')) {
    return (
      Math.max(
        ...rules.map((r) => {
          const until = r.until as Time;
          return until.isDate ? dateToMs(isoDate(until)) + DAY_MS : toUtcMs(until, b.tzid, zones);
        }),
      ) + duration
    );
  }
  if (rules.some((r) => (r.count ?? 0) > RANGE_SCAN_LIMIT)) return null;
  let end = Number.NEGATIVE_INFINITY;
  try {
    const it = walkFrom(master);
    let n = 0;
    for (let next = it.next(); next; next = it.next()) {
      if (++n > RANGE_SCAN_LIMIT) return null;
      const ms = next.isDate ? dateToMs(isoDate(next)) : toUtcMs(next, b.tzid, zones);
      end = Math.max(end, ms + duration);
    }
  } catch (err) {
    if (isCostly(err)) return null;
    throw err;
  }
  return end;
}

export type ResourceInfo = { uid: string | null; rangeStart: Date; rangeEnd: Date | null };

/**
 * What sync stores to find a resource by date without parsing it (`calendar_events.range_start`,
 * `range_end`), with a day of slack each side. `rangeEnd` null: the series never ends.
 */
export function resourceInfo(ics: string): ResourceInfo | null {
  return withBudget({ left: RESOURCE_INFO_STEPS }, () => readResourceInfo(ics));
}

function readResourceInfo(ics: string): ResourceInfo | null {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  const events = root.getAllSubcomponents('vevent');
  const first = events[0];
  if (!first) return null;
  const { master } = masterAndOverrides(root);
  let rangeStart = Number.POSITIVE_INFINITY;
  let rangeEnd: number | null = Number.NEGATIVE_INFINITY;
  for (const event of events) {
    const b = bounds(event, zones);
    if (!b) continue;
    rangeStart = Math.min(rangeStart, b.startMs);
    rangeEnd = Math.max(rangeEnd, b.endMs);
  }
  if (rangeStart === Number.POSITIVE_INFINITY) return null;
  if (master && isSeries(master)) {
    const b = bounds(master, zones);
    if (b) {
      const end = seriesEnd(master, b, zones);
      rangeEnd = end === null ? null : Math.max(rangeEnd, end);
    }
  }
  const uid = first.getFirstPropertyValue('uid');
  if (!Number.isFinite(new Date(rangeStart - DAY_MS).getTime())) throw new Error('Unreadable start');
  return {
    uid: uid ? String(uid) : null,
    rangeStart: new Date(rangeStart - DAY_MS),
    // An end no Date can hold (DURATION:P9999999999W) is no end: an invalid Date would refuse the whole batch
    // of rows it is written with.
    rangeEnd: rangeEnd === null || !(rangeEnd <= FAR_FUTURE_MS) ? null : new Date(rangeEnd + DAY_MS),
  };
}

// MDaemon escapes double quotes, which RFC 5545 does not, and ical.js leaves the backslash in.
function text(vevent: Component, name: string): string | null {
  const value = vevent.getFirstPropertyValue(name);
  return value == null || value === '' ? null : String(value).replace(/\\"/g, '"');
}

export type Person = { name: string | null; email: string | null; status: string | null };

function person(prop: Property): Person {
  const value = String(prop.getFirstValue() || '');
  const cn = prop.getParameter('cn');
  const partstat = prop.getParameter('partstat');
  return {
    name: typeof cn === 'string' && cn ? cn : null,
    email: value.replace(/^mailto:/i, '') || null,
    status: typeof partstat === 'string' && partstat ? partstat : null,
  };
}

// The first relative reminder the web can edit (see editableAlarm): an EMAIL alarm, one after the start or
// one relative to the end is not what the event form shows as its reminder.
function reminderOf(vevent: Component): number | null {
  for (const alarm of vevent.getAllSubcomponents('valarm')) {
    const r = editableAlarm(alarm, null);
    if (r?.kind === 'relative') return r.minutes;
  }
  return null;
}

export type Recurrence = {
  freq: string;
  interval: number;
  until: string | null;
  count: number | null;
};

function recurrenceOf(
  master: Component,
  b: Bounds,
  zones: Zones,
): { recurrence: Recurrence | null; custom: boolean } {
  const rules = followedRules(master);
  const rule = rules[0];
  // A refused rule is "custom": the web shows it as such and never rewrites it.
  if (!rule) return { recurrence: null, custom: master.hasProperty('rdate') || rulesOf(master).length > 0 };
  const parts = rule.parts as unknown as RecurParts;
  const names = Object.keys(parts ?? {});
  const w = utcToWall(b.startMs, b.tzid, zones);
  const weekday = WEEKDAYS[new Date(b.allDay ? b.startMs : Date.UTC(w.year, w.month - 1, w.day)).getUTCDay()];
  const byday = parts?.BYDAY;
  const plainWeekly =
    rule.freq === 'WEEKLY' &&
    names.length === 1 &&
    names[0] === 'BYDAY' &&
    byday?.length === 1 &&
    byday[0] === weekday;
  const custom =
    rulesOf(master).length > 1 ||
    master.hasProperty('rdate') ||
    !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rule.freq) ||
    (names.length > 0 && !plainWeekly);
  let until: string | null = null;
  if (rule.until) {
    if (rule.until.isDate) until = isoDate(rule.until);
    else if (isUtc(rule.until)) until = isoDate(utcToWall(rule.until.toUnixTime() * 1000, b.tzid, zones));
    else until = isoDate(rule.until);
  }
  return {
    recurrence: { freq: rule.freq, interval: rule.interval || 1, until, count: rule.count || null },
    custom,
  };
}

/** One occurrence as `GET /api/calendar/events` returns it, before the route adds ids. */
export type Occurrence = {
  summary: string;
  location: string | null;
  description: string | null;
  url: string | null;
  allDay: boolean;
  start: string;
  end: string;
  timezone: string | null;
  status: string | null;
  organizer: { name: string | null; email: string | null } | null;
  attendees: Person[];
  reminderMinutes: number | null;
  /** The event's own colour (COLOR, RFC 7986) as `#rrggbb`; null: the calendar's. */
  color: string | null;
  recurrenceId: string | null;
  isRecurring: boolean;
  recurrence?: Recurrence | null;
  recurrenceCustom?: boolean;
};

type Extra = Pick<Occurrence, 'recurrenceId' | 'isRecurring' | 'recurrence' | 'recurrenceCustom'>;

type Details = Pick<
  Occurrence,
  | 'summary'
  | 'location'
  | 'description'
  | 'url'
  | 'status'
  | 'organizer'
  | 'attendees'
  | 'reminderMinutes'
  | 'color'
>;

// What every occurrence of a VEVENT shares: read once for a series, not for each of its occurrences.
function detailsOf(vevent: Component): Details {
  const organizerProp = vevent.getFirstProperty('organizer');
  let organizer: Occurrence['organizer'] = null;
  if (organizerProp) {
    const { name, email } = person(organizerProp);
    organizer = { name, email };
  }
  return {
    summary: text(vevent, 'summary') || '',
    location: text(vevent, 'location'),
    description: text(vevent, 'description'),
    url: text(vevent, 'url'),
    status: text(vevent, 'status'),
    organizer,
    attendees: vevent.getAllProperties('attendee').map(person),
    reminderMinutes: reminderOf(vevent),
    color: icalColorHex(text(vevent, 'color')),
  };
}

// The steps one occurrence pays for its size: a long description and thousands of attendees come back with
// every occurrence of the series.
export const CHARS_PER_STEP = 512;
const CHARS_PER_ATTENDEE = 100;
export const detailsCost = (d: Details): number =>
  (d.summary.length +
    (d.location?.length ?? 0) +
    (d.description?.length ?? 0) +
    (d.url?.length ?? 0) +
    d.attendees.length * CHARS_PER_ATTENDEE) /
  CHARS_PER_STEP;

function describe(
  vevent: Component,
  b: Bounds,
  startMs: number,
  extra: Extra,
  details: Details = detailsOf(vevent),
): Occurrence {
  const duration = b.endMs - b.startMs;
  return {
    summary: details.summary,
    location: details.location,
    description: details.description,
    url: details.url,
    allDay: b.allDay,
    start: b.allDay ? msToDate(startMs) : new Date(startMs).toISOString(),
    end: b.allDay ? msToDate(startMs + duration) : new Date(startMs + duration).toISOString(),
    timezone: b.allDay ? null : b.tzid,
    status: details.status,
    organizer: details.organizer,
    attendees: details.attendees,
    reminderMinutes: details.reminderMinutes,
    color: details.color,
    ...extra,
  };
}

export type ExpandOptions = {
  /** IANA zone floating times are read in (the `tz` query parameter); unknown zones are ignored. */
  floatingTz?: string | null;
  /** Stop once this many occurrences are found. */
  limit?: number;
  /** Occurrences a series may walk for one window before it is cut off. Defaults to MAX_ITERATIONS. */
  maxIterations?: number;
  /** What the expansion may take, EXPANSION_STEPS unless given (OccurrenceQuota). */
  steps?: Budget;
  /** Told when a series stops expanding at `maxIterations`. */
  onWarning?: (message: string) => void;
};

/**
 * The occurrences of one resource that overlap [fromMs, toMs). Times come back as UTC ISO instants,
 * all-day dates as plain dates with an exclusive end. Overrides come first, then the series in order.
 * Throws CostlyRecurrenceError past EXPANSION_STEPS.
 */
export function expandResource(
  ics: string,
  fromMs: number,
  toMs: number,
  opts?: ExpandOptions,
): Occurrence[] {
  const steps = expansion(ics, fromMs, toMs, opts);
  const left = opts?.steps ?? { left: EXPANSION_STEPS };
  for (;;) {
    const r = withBudget(left, () => steps.next());
    if (r.done) return r.value;
  }
}

/**
 * expandResource for code running beside the mail engine: a long series gives the event loop back
 * whenever `pause` (eventLoopYielder) says so. One pause shared across resources slices them all.
 */
export async function expandResourceAsync(
  ics: string,
  fromMs: number,
  toMs: number,
  opts?: ExpandOptions,
  pause: () => Promise<void> = eventLoopYielder(),
): Promise<Occurrence[]> {
  const steps = expansion(ics, fromMs, toMs, opts);
  const left = opts?.steps ?? { left: EXPANSION_STEPS };
  for (;;) {
    const r = withBudget(left, () => steps.next());
    if (r.done) return r.value;
    await pause();
  }
}

// ── Starting a series near a window ──────────────────────────────────────────

const UNIT_SECONDS: Record<string, number> = {
  SECONDLY: 1,
  MINUTELY: 60,
  HOURLY: 3600,
  DAILY: 86400,
  WEEKLY: 7 * 86400,
};

// The shortest a period of a frequency lasts, for turning a distance into a number of periods.
const minPeriodMs = (freq: string): number =>
  freq === 'MONTHLY' ? 28 * DAY_MS : freq === 'YEARLY' ? 365 * DAY_MS : (UNIT_SECONDS[freq] ?? 0) * 1000;

// `start` moved on by `n` periods of `freq` on its wall clock, the way ical.js steps a rule: whole
// seconds to weeks, or whole months and years landing on the same day of the month. Null when that
// day does not exist in the month reached (the 31st, 29 February).
function stepWall(start: Time, freq: string, n: number): Time | null {
  const t = start.clone();
  if (freq === 'MONTHLY' || freq === 'YEARLY') {
    const months = t.year * 12 + t.month - 1 + (freq === 'YEARLY' ? 12 * n : n);
    const year = Math.floor(months / 12);
    const month = (months % 12) + 1;
    if (t.day > ICAL.Time.daysInMonth(month, year)) return null;
    t.year = year;
    t.month = month;
    return t;
  }
  const unit = UNIT_SECONDS[freq];
  if (!unit) return null;
  const d = new Date(Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second) + n * unit * 1000);
  t.year = d.getUTCFullYear();
  t.month = d.getUTCMonth() + 1;
  t.day = d.getUTCDate();
  if (!t.isDate) {
    t.hour = d.getUTCHours();
    t.minute = d.getUTCMinutes();
    t.second = d.getUTCSeconds();
  }
  return t;
}

// True when a rule gives exactly one instance per period, the first at DTSTART: no BYxxx part, and a
// DTSTART day every month (or year) has. Only then is a COUNT consumed one per period skipped.
function onePerPeriod(rule: Recur, start: Time): boolean {
  if (Object.values(rule.parts as RecurParts).some((v) => v?.length)) return false;
  if (rule.freq === 'MONTHLY') return start.day <= 28;
  if (rule.freq === 'YEARLY') return !(start.month === 2 && start.day === 29);
  return true;
}

type Expansion = InstanceType<typeof ICAL.RecurExpansion>;

/**
 * The occurrences of a series in order, starting near `fromMs` rather than at DTSTART: a series of
 * decades is not walked from its first occurrence to reach this month. A single RRULE is moved on by
 * whole periods of its INTERVAL, on the wall clock and keeping what ical.js reads from DTSTART (time
 * of day, weekday, day and month), to the last start whose occurrence still ends before the window;
 * that leaves every instance from there on as the full walk gives it, whatever the BYxxx parts,
 * UNTIL, BYSETPOS or WKST. The walk may give that start itself first, before the window. A COUNT is
 * only skipped where each period holds exactly one instance; other COUNT rules, several RRULEs and
 * RDATE-only series walk from DTSTART. RDATE and EXDATE are kept by the expansion either way.
 */
function seriesIterator(
  master: Component,
  b: Bounds,
  zones: Zones,
  fromMs: number,
): { it: Expansion; skipped: boolean } {
  const walk = () => ({ it: walkFrom(master), skipped: false });
  const rules = rulesOf(master);
  if (rules.some(refusedRule)) return walk();
  if (rules.length !== 1) return walk();
  const rule = rules[0] as Recur;
  const freq = String(rule.freq);
  const interval = Math.max(1, rule.interval || 1);
  const periodMs = minPeriodMs(freq) * interval;
  if (!periodMs || (b.start.isDate && minPeriodMs(freq) < DAY_MS)) return walk();
  if (rule.count && !onePerPeriod(rule, b.start)) return walk();
  const duration = b.endMs - b.startMs;
  // An occurrence at or after this start can overlap the window (see `overlaps`).
  const limitMs = fromMs - (b.allDay ? DAY_MS : 0) - duration - 1;
  const reach = limitMs - b.startMs;
  if (reach <= 2 * periodMs) return walk();
  let k = Math.floor(reach / periodMs);
  if (rule.count) k = Math.min(k, rule.count - 1);
  // The estimate uses the shortest period and the UTC clock: step back while the start lands on a day
  // the month lacks, or an offset change (DST, a zone moving) puts it inside the window.
  for (let tries = 0; k > 0 && tries < 64; tries++) {
    const start = stepWall(b.start, freq, k * interval);
    if (!start) {
      k -= 1;
      continue;
    }
    const startMs = start.isDate ? dateToMs(isoDate(start)) : toUtcMs(start, b.tzid, zones);
    if (startMs > limitMs) {
      k -= Math.max(1, Math.ceil((startMs - limitMs) / periodMs));
      continue;
    }
    if (!rule.count) return { it: walkFrom(master, start), skipped: true };
    // The instances before `start` are k of the COUNT: the series from there holds the rest.
    const it = walkFrom(master, start);
    const left = rule.clone();
    left.count = rule.count - k;
    const ruleIt = left.iterator(start);
    ruleIt.next();
    // ruleIterators is public in ical.js but typed private; the expansion made one per RRULE.
    (it as unknown as { ruleIterators: unknown[] }).ruleIterators = [ruleIt];
    return { it, skipped: true };
  }
  return walk();
}

// Steps an exception and an excluded date of a series pay to be read.
const OVERRIDE_STEPS = 0.25;
const EXDATE_STEPS = 0.5;

// Yields once per occurrence walked, exception or excluded date read; returns the occurrences.
function* expansion(
  ics: string,
  fromMs: number,
  toMs: number,
  opts: ExpandOptions = {},
): Generator<void, Occurrence[], void> {
  const root = parseRoot(ics);
  return yield* expandRoot(root, zonesOf(root, opts.floatingTz), fromMs, toMs, opts);
}

function* expandRoot(
  root: Component,
  zones: Zones,
  fromMs: number,
  toMs: number,
  { limit = Number.POSITIVE_INFINITY, maxIterations = MAX_ITERATIONS, onWarning }: ExpandOptions = {},
  // Told of each occurrence with the VEVENT it comes from (remindersBetween reads its VALARMs).
  seen?: (vevent: Component, occ: Occurrence) => void,
): Generator<void, Occurrence[], void> {
  const { master, overrides } = masterAndOverrides(root);
  const out: Occurrence[] = [];
  const keep = (vevent: Component, occ: Occurrence) => {
    pay(detailsCost(occ));
    out.push(occ);
    seen?.(vevent, occ);
  };
  const overlaps = (startMs: number, endMs: number, allDay: boolean) => {
    const slack = allDay ? DAY_MS : 0;
    return (
      startMs < toMs + slack && (endMs > fromMs - slack || (endMs === startMs && startMs >= fromMs - slack))
    );
  };

  const overridden = new Set<OccurrenceKey>();
  const masterBounds = master ? bounds(master, zones) : null;
  // An exception is still part of its series, and editing the series from it shows the series' rule.
  const seriesRule =
    master && masterBounds && isSeries(master)
      ? recurrenceOf(master, masterBounds, zones)
      : { recurrence: null, custom: false };
  for (const override of overrides) {
    yield;
    pay(OVERRIDE_STEPS);
    const ridProp = override.getFirstProperty('recurrence-id');
    const rid = timeValue(ridProp);
    if (!rid) continue;
    const ridTz = tzidOf(ridProp);
    overridden.add(occurrenceKey(rid, ridTz, zones));
    const b = bounds(override, zones);
    if (!b) continue;
    if (text(override, 'status') === 'CANCELLED') continue;
    if (!overlaps(b.startMs, b.endMs, b.allDay)) continue;
    // Without a series to read a wall clock against, a zoned RECURRENCE-ID goes out as UTC.
    const sameZone = rid.isDate || (masterBounds ? ridTz === masterBounds.tzid : !ridTz);
    const recurrenceId = sameZone
      ? rid.toString()
      : `${new Date(toUtcMs(rid, ridTz, zones)).toISOString().slice(0, 19)}Z`;
    keep(
      override,
      describe(override, b, b.startMs, {
        recurrenceId,
        isRecurring: true,
        recurrence: seriesRule.recurrence,
        recurrenceCustom: seriesRule.custom,
      }),
    );
  }

  if (!master || !masterBounds || out.length >= limit) return out;
  const b = masterBounds;
  const duration = b.endMs - b.startMs;
  if (!isSeries(master)) {
    if (overlaps(b.startMs, b.endMs, b.allDay)) {
      keep(
        master,
        describe(master, b, b.startMs, {
          recurrenceId: null,
          isRecurring: false,
          recurrence: null,
          recurrenceCustom: false,
        }),
      );
    }
    return out;
  }

  const excluded = new Set<OccurrenceKey>();
  for (const prop of master.getAllProperties('exdate')) {
    for (const value of prop.getValues() as Time[]) {
      yield;
      pay(EXDATE_STEPS);
      excluded.add(occurrenceKey(value, tzidOf(prop) || b.tzid, zones));
    }
  }
  const { recurrence, custom } = seriesRule;
  const { it } = seriesIterator(master, b, zones, fromMs);
  const details = detailsOf(master);
  let n = 0;
  for (let next = it.next(); next; next = it.next()) {
    if (++n > maxIterations) {
      onWarning?.(`series ${text(master, 'uid')} stopped expanding after ${maxIterations} occurrences`);
      break;
    }
    yield;
    const startMs = next.isDate ? dateToMs(isoDate(next)) : toUtcMs(next, b.tzid, zones);
    if (startMs >= toMs + DAY_MS) break;
    const key = next.isDate ? isoDate(next) : startMs;
    if (excluded.has(key) || overridden.has(key)) continue;
    if (!overlaps(startMs, startMs + duration, b.allDay)) continue;
    keep(
      master,
      describe(
        master,
        b,
        startMs,
        { recurrenceId: next.toString(), isRecurring: true, recurrence, recurrenceCustom: custom },
        details,
      ),
    );
    if (out.length >= limit) break;
  }
  return out;
}

// ── Reminders ─────────────────────────────────────────────────────────────────

/** How far from its occurrence a relative reminder may fire (100000 minutes, the contract's limit). Farther ones are ignored. */
export const REMINDER_REACH_MS = 100_000 * 60_000;

type Alarm =
  | { kind: 'relative'; offsetMs: number; related: 'start' | 'end'; ackMs: number | null }
  | { kind: 'absolute'; atMs: number; ackMs: number | null };

// ical.js does not know ACKNOWLEDGED and leaves its value as text: a UTC date-time, else ignored.
function acknowledgedMs(alarm: Component): number | null {
  const value = alarm.getFirstPropertyValue('acknowledged');
  if (value instanceof ICAL.Time) return toUtcMs(value, null, null);
  const m = typeof value === 'string' ? /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(value) : null;
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

// The VALARMs that show something to the user (DISPLAY, AUDIO, or no ACTION): EMAIL and PROCEDURE are
// left to whoever sends them. ACKNOWLEDGED (RFC 9074) is when another client dismissed the alarm.
function alarmsOf(vevent: Component): Alarm[] {
  const out: Alarm[] = [];
  for (const alarm of vevent.getAllSubcomponents('valarm')) {
    const action = String(alarm.getFirstPropertyValue('action') ?? 'DISPLAY').toUpperCase();
    if (action !== 'DISPLAY' && action !== 'AUDIO') continue;
    const trigger = alarm.getFirstProperty('trigger');
    const value = trigger?.getFirstValue();
    const ackMs = acknowledgedMs(alarm);
    if (value instanceof ICAL.Duration) {
      const offsetMs = value.toSeconds() * 1000;
      if (Math.abs(offsetMs) > REMINDER_REACH_MS) continue;
      const related =
        String(trigger?.getParameter('related') ?? '').toUpperCase() === 'END' ? 'end' : 'start';
      out.push({ kind: 'relative', offsetMs, related, ackMs });
    } else if (value instanceof ICAL.Time) {
      out.push({ kind: 'absolute', atMs: toUtcMs(value, tzidOf(trigger), null), ackMs });
    }
  }
  return out;
}

// The instant an occurrence's `start` or `end` stands for: an all-day date begins at midnight in `tz`.
function instantOf(value: string, allDay: boolean, tz: string | null): number {
  if (!allDay) return Date.parse(value);
  if (!tz) return dateToMs(value);
  const [year = 0, month = 1, day = 1] = value.split('-').map(Number);
  return wallToUtc({ year, month, day, hour: 0, minute: 0, second: 0 }, tz);
}

// Steps each alarm of an event pays for each of its occurrences.
const ALARM_STEPS = 1 / 16;

const ridOf = (vevent: Component): string => String(vevent.getFirstPropertyValue('recurrence-id') ?? '');

/** One reminder of one occurrence, as `GET /api/calendar/reminders/due` returns it before the route adds ids. */
export type DueAlarm = Pick<
  Occurrence,
  'recurrenceId' | 'summary' | 'location' | 'allDay' | 'start' | 'end'
> & {
  /** UTC ISO instant the reminder is due. */
  at: string;
};

export type ReminderOptions = {
  /** IANA zone of the viewer: floating times are read in it and all-day events start at its midnight. */
  floatingTz?: string | null;
  /**
   * The user's default reminder (`eventReminderMinutes`), on top of the VALARMs: every occurrence also rings this
   * many minutes before its start (an all-day one at ALL_DAY_REMINDER_HOUR, see defaultReminderMs). 0, null or
   * absent: none.
   */
  defaultMinutes?: number | null;
  /** The user's addresses: an occurrence where one of them is an attendee that declined rings for nothing. */
  myEmails?: readonly string[];
  /** What reading the resource may take, EXPANSION_STEPS unless given (StepQuota). */
  steps?: Budget;
};

/** The hour of the day, in the user's zone, the default reminder of an all-day event rings. */
export const ALL_DAY_REMINDER_HOUR = 9;

/**
 * When the default reminder of an occurrence is due. A timed occurrence: `minutes` before its start. An all-day one
 * has no hour to count back from, so it rings at ALL_DAY_REMINDER_HOUR (9:00 in `tz`, else UTC) on its first day, or,
 * for a default of a day or more, that many whole days before (1440: 9:00 the day before).
 */
export function defaultReminderMs(
  occ: Pick<Occurrence, 'allDay' | 'start'>,
  minutes: number,
  tz: string | null,
): number {
  if (!occ.allDay) return Date.parse(occ.start) - minutes * 60_000;
  const [year = 0, month = 1, day = 1] = occ.start.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1, day - Math.floor(minutes / 1440)));
  const wall = {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: ALL_DAY_REMINDER_HOUR,
    minute: 0,
    second: 0,
  };
  return isIana(tz) ? wallToUtc(wall, tz) : d.getTime() + ALL_DAY_REMINDER_HOUR * 3_600_000;
}

/** A cancelled occurrence, or one the user declined, has nothing to remind of. */
function silenced(occ: Pick<Occurrence, 'status' | 'attendees'>, mine: ReadonlySet<string>): boolean {
  if ((occ.status ?? '').toUpperCase() === 'CANCELLED') return true;
  return occ.attendees.some(
    (a) => !!a.email && mine.has(a.email.toLowerCase()) && (a.status ?? '').toUpperCase() === 'DECLINED',
  );
}

/**
 * The reminders of one resource due in [fromMs, toMs): relative VALARMs of every occurrence (series
 * expanded, overrides with their own alarms), absolute ones on the occurrence they belong to, and the
 * default reminder of every occurrence when `defaultMinutes` is set. A cancelled occurrence, or one the
 * user declined (`myEmails`), gives none. Sorted by instant, one per occurrence and minute (a VALARM and
 * the default due in the same minute give one). Throws CostlyRecurrenceError past EXPANSION_STEPS.
 */
export async function remindersBetween(
  ics: string,
  fromMs: number,
  toMs: number,
  opts: ReminderOptions = {},
  pause: () => Promise<void> = eventLoopYielder(),
): Promise<DueAlarm[]> {
  const tz = isIana(opts.floatingTz) ? opts.floatingTz : null;
  const defaultMinutes =
    typeof opts.defaultMinutes === 'number' && opts.defaultMinutes > 0 && opts.defaultMinutes <= 100_000
      ? Math.floor(opts.defaultMinutes)
      : 0;
  const mine = new Set((opts.myEmails ?? []).map((e) => e.toLowerCase()));
  const left = opts.steps ?? { left: EXPANSION_STEPS };
  // Read once: the expansions below go over the same object.
  const root = parseRoot(ics);
  const zones = withBudget(left, () => zonesOf(root, tz));
  const run = async (from: number, to: number, seen: (vevent: Component, occ: Occurrence) => void) => {
    const steps = expandRoot(root, zones, from, to, {}, seen);
    for (;;) {
      const r = withBudget(left, () => steps.next());
      if (r.done) return;
      await pause();
    }
  };
  const due = (atMs: number, ackMs: number | null) =>
    atMs >= fromMs && atMs < toMs && !(ackMs !== null && ackMs >= atMs);
  const found = new Map<string, DueAlarm>();
  const add = (occ: Occurrence, atMs: number) => {
    const key = `${occ.recurrenceId ?? ''}|${Math.floor(atMs / 60_000)}`;
    if (found.has(key)) return;
    const { recurrenceId, summary, location, allDay, start, end } = occ;
    found.set(key, { recurrenceId, summary, location, allDay, start, end, at: new Date(atMs).toISOString() });
  };

  const plan = withBudget(left, () =>
    root.getAllSubcomponents('vevent').map((vevent) => ({
      vevent,
      alarms: alarmsOf(vevent),
      bounds: bounds(vevent, zones),
    })),
  );
  let before = 0;
  let after = 0;
  for (const { alarms } of plan) {
    for (const a of alarms) {
      if (a.kind !== 'relative') continue;
      before = Math.max(before, -a.offsetMs);
      after = Math.max(after, a.offsetMs);
    }
  }

  // The default of an all-day occurrence rings up to a day earlier than `minutes` before its midnight.
  if (defaultMinutes > 0) before = Math.max(before, defaultMinutes * 60_000 + DAY_MS);

  // Relative: every occurrence whose start (or end) is within reach of the window. A margin of 1 ms keeps
  // an occurrence that touches the edge.
  if (defaultMinutes > 0 || plan.some((p) => p.alarms.some((a) => a.kind === 'relative'))) {
    const cache = new Map<Component, Alarm[]>();
    await run(fromMs - after - 1, toMs + before + 1, (vevent, occ) => {
      if (silenced(occ, mine)) return;
      if (defaultMinutes > 0) {
        const atMs = defaultReminderMs(occ, defaultMinutes, tz);
        if (due(atMs, null)) add(occ, atMs);
      }
      let alarms = cache.get(vevent);
      if (!alarms) {
        alarms = alarmsOf(vevent);
        cache.set(vevent, alarms);
      }
      pay(alarms.length * ALARM_STEPS);
      for (const a of alarms) {
        if (a.kind !== 'relative') continue;
        const atMs = instantOf(a.related === 'end' ? occ.end : occ.start, occ.allDay, tz) + a.offsetMs;
        if (due(atMs, a.ackMs)) add(occ, atMs);
      }
    });
  }

  // Absolute: on the VEVENT that holds it, so an override's own occurrence, or a series' first one.
  for (const { vevent, alarms, bounds: b } of plan) {
    if (!b) continue;
    const instants = alarms.filter((a) => a.kind === 'absolute' && due(a.atMs, a.ackMs));
    if (!instants.length) continue;
    const rid = ridOf(vevent);
    // The occurrence is the same for every alarm of the VEVENT, so it is looked for once.
    const own: Occurrence[] = [];
    await run(b.startMs, b.startMs + 1, (other, occ) => {
      if (ridOf(other) !== rid || silenced(occ, mine)) return;
      if (!rid && instantOf(occ.start, occ.allDay, null) !== b.startMs) return;
      own.push(occ);
    });
    for (const a of instants) {
      if (a.kind === 'absolute') for (const occ of own) add(occ, a.atMs);
    }
  }
  return [...found.values()].sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
}

// ── Writing ───────────────────────────────────────────────────────────────────

function offsetString(ms: number): string {
  const sign = ms < 0 ? '-' : '+';
  const min = Math.abs(ms) / 60000;
  return `${sign}${pad2(Math.floor(min / 60))}${pad2(min % 60)}`;
}

/**
 * RFC 5545 asks for a VTIMEZONE next to any TZID, and Intl is the only zone data at hand, so this
 * derives one from the current year's transitions as a yearly rule.
 */
export function vtimezoneBlock(tzid: string, nowMs = Date.now()): string {
  const year = new Date(nowMs).getUTCFullYear();
  const transitions: { at: number; from: number; to: number }[] = [];
  let prevMs = Date.UTC(year, 0, 1);
  let prevOffset = offsetMs(prevMs, tzid);
  for (let ms = prevMs + DAY_MS; ms <= Date.UTC(year + 1, 0, 1); ms += DAY_MS) {
    const off = offsetMs(ms, tzid);
    if (off !== prevOffset) {
      let lo = prevMs;
      let hi = ms;
      while (hi - lo > 60000) {
        const mid = Math.floor((lo + hi) / 2 / 60000) * 60000;
        if (offsetMs(mid, tzid) === prevOffset) lo = mid;
        else hi = mid;
      }
      transitions.push({ at: hi, from: prevOffset, to: off });
      prevOffset = off;
    }
    prevMs = ms;
  }
  const lines = ['BEGIN:VTIMEZONE', `TZID:${tzid}`];
  if (transitions.length !== 2) {
    lines.push(
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      `TZOFFSETFROM:${offsetString(prevOffset)}`,
      `TZOFFSETTO:${offsetString(prevOffset)}`,
      'END:STANDARD',
    );
  } else {
    for (const t of transitions) {
      const wall = new Date(t.at + t.from);
      const month = wall.getUTCMonth();
      const day = wall.getUTCDate();
      const dow = wall.getUTCDay();
      const monthDays = new Date(Date.UTC(wall.getUTCFullYear(), month + 1, 0)).getUTCDate();
      const nth = day + 7 > monthDays ? -1 : Math.ceil(day / 7);
      const candidates: number[] = [];
      const days1970 = new Date(Date.UTC(1970, month + 1, 0)).getUTCDate();
      for (let d = 1; d <= days1970; d++) {
        if (new Date(Date.UTC(1970, month, d)).getUTCDay() === dow) candidates.push(d);
      }
      const d1970 = (nth === -1 ? candidates[candidates.length - 1] : candidates[nth - 1]) ?? 1;
      const kind = t.to > t.from ? 'DAYLIGHT' : 'STANDARD';
      lines.push(
        `BEGIN:${kind}`,
        `DTSTART:1970${pad2(month + 1)}${pad2(d1970)}T${pad2(wall.getUTCHours())}${pad2(wall.getUTCMinutes())}00`,
        `TZOFFSETFROM:${offsetString(t.from)}`,
        `TZOFFSETTO:${offsetString(t.to)}`,
        `RRULE:FREQ=YEARLY;BYMONTH=${month + 1};BYDAY=${nth}${WEEKDAYS[dow]}`,
        `END:${kind}`,
      );
    }
  }
  lines.push('END:VTIMEZONE');
  return lines.join('\r\n');
}

function ensureTimezone(root: Component, tzid: string | null): void {
  if (!tzid || !isIana(tzid) || tzid === 'UTC') return;
  if (root.getAllSubcomponents('vtimezone').some((v) => v.getFirstPropertyValue('tzid') === tzid)) return;
  const vtz = parseRoot(`BEGIN:VCALENDAR\r\n${vtimezoneBlock(tzid)}\r\nEND:VCALENDAR`).getFirstSubcomponent(
    'vtimezone',
  );
  if (!vtz) return;
  // VTIMEZONE conventionally comes ahead of the events.
  const events = root.getAllSubcomponents('vevent');
  for (const e of events) root.removeSubcomponent(e);
  root.addSubcomponent(vtz);
  for (const e of events) root.addSubcomponent(e);
}

function setText(vevent: Component, name: string, value: string | null | undefined): void {
  vevent.removeAllProperties(name);
  if (value) vevent.addPropertyWithValue(name, String(value));
}

function dateProp(name: string, dateStr: string): Property {
  const prop = new ICAL.Property(name);
  prop.resetType('date');
  prop.setValue(ICAL.Time.fromDateString(dateStr));
  return prop;
}

function instantProp(name: string, ms: number, tzid: string | null, zones: Zones | null): Property {
  const prop = new ICAL.Property(name);
  if (tzid && tzid !== 'UTC' && (isIana(tzid) || zones?.defined.has(tzid))) {
    prop.setParameter('tzid', tzid);
    prop.setValue(newTime({ ...utcToWall(ms, tzid, zones), isDate: false }));
  } else {
    prop.setValue(ICAL.Time.fromJSDate(new Date(ms), true));
  }
  return prop;
}

/** The event form's fields, as the routes validated them. Absent fields are left as they are. */
export type EventInput = {
  summary?: string | null;
  location?: string | null;
  description?: string | null;
  allDay?: boolean;
  start?: string;
  end?: string;
  timezone?: string | null;
  recurrence?: {
    freq: string;
    interval?: number | null;
    until?: string | null;
    count?: number | null;
  } | null;
  reminderMinutes?: number | null;
  /** `#rrggbb`, written as COLOR (RFC 7986); null removes it (the calendar's colour again). */
  color?: string | null;
  attendees?: { email: string; name?: string | null }[];
  organizer?: { email: string; name?: string | null } | null;
};

type DatedInput = { allDay?: boolean; start: string; end: string };

function setBounds(vevent: Component, input: DatedInput, tzid: string | null, zones: Zones | null): void {
  vevent.removeAllProperties('dtstart');
  vevent.removeAllProperties('dtend');
  vevent.removeAllProperties('duration');
  if (input.allDay) {
    vevent.addProperty(dateProp('dtstart', input.start));
    vevent.addProperty(dateProp('dtend', input.end));
  } else {
    vevent.addProperty(instantProp('dtstart', Date.parse(input.start), tzid, zones));
    vevent.addProperty(instantProp('dtend', Date.parse(input.end), tzid, zones));
  }
}

// UNTIL names the last occurrence's own start rather than the end of its day: MDaemon stores it in
// local time and keeps only the date, so 23:59:59 UTC would add a day east of Greenwich.
function setRecurrence(
  vevent: Component,
  recurrence: EventInput['recurrence'],
  input: { allDay?: boolean },
  tzid: string | null,
  zones: Zones | null,
): void {
  vevent.removeAllProperties('rrule');
  if (!recurrence) return;
  const data: { freq: string; interval: number; count?: number; until?: Time } = {
    freq: recurrence.freq,
    interval: recurrence.interval && recurrence.interval > 1 ? recurrence.interval : 1,
  };
  if (recurrence.count) data.count = recurrence.count;
  else if (recurrence.until) {
    if (input.allDay) {
      data.until = ICAL.Time.fromDateString(recurrence.until);
    } else {
      const [year = 0, month = 1, day = 1] = recurrence.until.split('-').map(Number);
      const start = timeValue(vevent.getFirstProperty('dtstart'));
      const last = newTime({
        year,
        month,
        day,
        hour: start?.hour ?? 0,
        minute: start?.minute ?? 0,
        second: start?.second ?? 0,
        isDate: false,
      });
      if (isUtc(start)) last.zone = utcZone();
      data.until = ICAL.Time.fromJSDate(new Date(toUtcMs(last, tzid, zones)), true);
    }
  }
  vevent.addPropertyWithValue('rrule', new ICAL.Recur(data as ConstructorParameters<typeof ICAL.Recur>[0]));
}

function setReminder(vevent: Component, minutes: number | null): void {
  if (reminderOf(vevent) === minutes) return;
  for (const alarm of vevent.getAllSubcomponents('valarm')) {
    if (editableAlarm(alarm, null)) vevent.removeSubcomponent(alarm);
  }
  if (minutes == null) return;
  const alarm = new ICAL.Component('valarm');
  alarm.addPropertyWithValue('action', 'DISPLAY');
  alarm.addPropertyWithValue('description', vevent.getFirstPropertyValue('summary') || 'Reminder');
  alarm.addPropertyWithValue('trigger', ICAL.Duration.fromSeconds(-minutes * 60));
  vevent.addSubcomponent(alarm);
}

// COLOR holds a CSS3 name (RFC 7986). One that already stands for the same colour is kept as written.
function setColor(vevent: Component, color: string | null): void {
  if (color == null) {
    vevent.removeAllProperties('color');
    return;
  }
  const name = icalColorName(color);
  if (icalColorHex(text(vevent, 'color')) === icalColorHex(name)) return;
  vevent.removeAllProperties('color');
  vevent.addPropertyWithValue('color', name);
}

// SEQUENCE is the organizer's to raise: an attendee's copy that claims a newer revision than the
// organizer sent would make the organizer's next update look stale.
function touch(vevent: Component, { asAttendee = false }: { asAttendee?: boolean } = {}): void {
  const now = ICAL.Time.fromJSDate(new Date(), true);
  vevent.updatePropertyWithValue('dtstamp', now);
  vevent.updatePropertyWithValue('last-modified', now);
  if (!asAttendee) {
    vevent.updatePropertyWithValue('sequence', (Number(vevent.getFirstPropertyValue('sequence')) || 0) + 1);
  }
}

function applyText(vevent: Component, input: EventInput): void {
  if (input.summary !== undefined) setText(vevent, 'summary', input.summary);
  if (input.location !== undefined) setText(vevent, 'location', input.location);
  if (input.description !== undefined) setText(vevent, 'description', input.description);
}

// ── Invitations ───────────────────────────────────────────────────────────────

/** The address of an ORGANIZER or ATTENDEE property, without `mailto:`, lowercased. */
export const emailOf = (prop: Property | null | undefined): string =>
  String(prop?.getFirstValue() || '')
    .replace(/^mailto:/i, '')
    .trim()
    .toLowerCase();

/** Exactly one mail address: no list, no display name, nothing a mailer would split into several recipients. */
const ONE_ADDRESS = /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+\.[^\s@<>",;:()[\]\\]+$/;
export const isOneAddress = (text: string): boolean => text.length <= 254 && ONE_ADDRESS.test(text);

/**
 * The ORGANIZER of an object someone else wrote: null for a mail address that is not exactly one, which nobody can answer
 * to. A value that is no mail address at all (some calendar servers write a path) is kept as it is.
 */
function organizerEmail(prop: Property): string | null {
  const email = emailOf(prop);
  return email && (!email.includes('@') || isOneAddress(email)) ? email : null;
}

/** The SENT-BY parameter (RFC 5545 3.2.18), lowercased; null unless it is exactly one mail address. */
function sentByOf(prop: Property | null | undefined): string | null {
  const value = prop?.getParameter('sent-by');
  const email = (typeof value === 'string' ? value : '')
    .replace(/^mailto:/i, '')
    .trim()
    .toLowerCase();
  return isOneAddress(email) ? email : null;
}

function cnOf(prop: Property): string | null {
  const cn = prop.getParameter('cn');
  return typeof cn === 'string' && cn ? cn : null;
}

function personProp(name: string, { email, name: cn }: { email: string; name?: string | null }): Property {
  const prop = new ICAL.Property(name);
  prop.setValue(`mailto:${email}`);
  if (cn) prop.setParameter('cn', cn);
  return prop;
}

// The organizer heads the attendee list, as Thunderbird and Outlook write it. Attendees already on
// the event keep their parameters, answers included; someone new is asked to answer.
function setAttendees(
  vevent: Component,
  attendees: NonNullable<EventInput['attendees']>,
  organizer: EventInput['organizer'],
): void {
  const existing = new Map(vevent.getAllProperties('attendee').map((p) => [emailOf(p), p]));
  vevent.removeAllProperties('attendee');
  if (!attendees.length) {
    vevent.removeAllProperties('organizer');
    return;
  }
  let org = vevent.getFirstProperty('organizer');
  if (!org) {
    if (!organizer?.email) throw new CalendarCodeError('No address to send invitations from', 'no_organizer');
    org = vevent.addProperty(personProp('organizer', organizer));
  }
  const orgEmail = emailOf(org);
  const list = [{ email: orgEmail, name: cnOf(org) }, ...attendees.filter((a) => a.email !== orgEmail)];
  for (const a of list) {
    let prop = existing.get(a.email);
    if (!prop) {
      prop = personProp('attendee', a);
      prop.setParameter('cutype', 'INDIVIDUAL');
      prop.setParameter('role', a.email === orgEmail ? 'CHAIR' : 'REQ-PARTICIPANT');
      prop.setParameter('partstat', a.email === orgEmail ? 'ACCEPTED' : 'NEEDS-ACTION');
      if (a.email !== orgEmail) prop.setParameter('rsvp', 'TRUE');
    }
    vevent.addProperty(prop);
  }
}

// When an event happens, as instants: the same time written another way (UTC or a zone, DTEND or
// DURATION) is not a new time and must not ask anyone again.
function timing(vevent: Component, zones: Zones): string {
  const b = bounds(vevent, zones);
  if (!b) return '';
  const keys = (name: string) => {
    const out: (string | number)[] = [];
    for (const prop of vevent.getAllProperties(name)) {
      for (const value of prop.getValues()) {
        if (value instanceof ICAL.Time) out.push(occurrenceKey(value, tzidOf(prop) || b.tzid, zones));
        else out.push(String(value));
      }
    }
    return out.sort();
  };
  const ridProp = vevent.getFirstProperty('recurrence-id');
  const rid = timeValue(ridProp);
  return JSON.stringify([
    b.allDay,
    b.startMs,
    b.endMs - b.startMs,
    rid ? occurrenceKey(rid, tzidOf(ridProp), zones) : null,
    rulesOf(vevent)
      .map((r) => r.toString())
      .sort(),
    keys('rdate'),
    keys('exdate'),
  ]);
}

// Whether the form's dates are the ones the event already has, so it can be left as written.
function sameBounds(
  current: Bounds | null,
  input: { allDay?: boolean; start?: string; end?: string },
): boolean {
  if (!current || current.allDay !== Boolean(input.allDay)) return false;
  if (input.allDay) return msToDate(current.startMs) === input.start && msToDate(current.endMs) === input.end;
  return current.startMs === Date.parse(input.start ?? '') && current.endMs === Date.parse(input.end ?? '');
}

// A new time asks everyone again, as RFC 5546 lets the organizer do; their old answer was for another slot.
function askAgain(vevent: Component): void {
  const orgEmail = emailOf(vevent.getFirstProperty('organizer'));
  for (const prop of vevent.getAllProperties('attendee')) {
    if (emailOf(prop) === orgEmail) continue;
    prop.setParameter('partstat', 'NEEDS-ACTION');
    prop.setParameter('rsvp', 'TRUE');
  }
}

export type InviteInfo = {
  organizer: string | null;
  attendees: string[];
  summary: string;
  uid: string | null;
};

/** Who is invited to a resource: the organizer and every attendee across the series and its exceptions. */
export function inviteInfo(ics: string): InviteInfo {
  const root = parseRoot(ics);
  const events = root.getAllSubcomponents('vevent');
  const organizer = events.map((v) => emailOf(v.getFirstProperty('organizer'))).find(Boolean) || null;
  const attendees = new Set<string>();
  for (const v of events) {
    for (const prop of v.getAllProperties('attendee')) {
      const email = emailOf(prop);
      if (email && email !== organizer) attendees.add(email);
    }
  }
  const { master } = masterAndOverrides(root);
  const first = master ?? events[0];
  const uid = first?.getFirstPropertyValue('uid');
  return {
    organizer,
    attendees: [...attendees],
    summary: first ? text(first, 'summary') || '' : '',
    uid: uid ? String(uid) : null,
  };
}

/**
 * What attendees are told about an event, so an edit that leaves it alone (a reminder, the same
 * time written another way) sends nobody an update. Compare two results for equality.
 */
export function inviteContent(ics: string): string {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  return root
    .getAllSubcomponents('vevent')
    .map((v) =>
      JSON.stringify([
        timing(v, zones),
        ...['summary', 'location', 'description', 'url', 'status'].map((name) => text(v, name)),
        emailOf(v.getFirstProperty('organizer')),
        v.getAllProperties('attendee').map(emailOf).sort(),
      ]),
    )
    .sort()
    .join('\n');
}

/** One's own answer, on the series and every exception that invites the same address. */
export function setReply(ics: string, myEmails: string[], partstat: string): { ical: string; email: string } {
  const root = parseRoot(ics);
  const mine = new Set(myEmails.map((e) => e.toLowerCase()));
  let email: string | null = null;
  for (const vevent of root.getAllSubcomponents('vevent')) {
    for (const prop of vevent.getAllProperties('attendee')) {
      if (!mine.has(emailOf(prop))) continue;
      email = emailOf(prop);
      prop.setParameter('partstat', partstat);
      prop.removeParameter('rsvp');
    }
    vevent.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));
  }
  if (!email) throw new CalendarNotFoundError('You are not invited to this event');
  return { ical: root.toString(), email };
}

/** Whether `partstat` is one's answer already, everywhere `setReply` would write it. */
export function hasReplied(ics: string, myEmails: string[], partstat: string): boolean {
  const mine = new Set(myEmails.map((e) => e.toLowerCase()));
  const asked = parseRoot(ics)
    .getAllSubcomponents('vevent')
    .flatMap((v) => v.getAllProperties('attendee'))
    .filter((prop) => mine.has(emailOf(prop)));
  return (
    asked.length > 0 &&
    asked.every((p) => String(p.getParameter('partstat') ?? '').toUpperCase() === partstat)
  );
}

export type ItipMethod = 'REQUEST' | 'CANCEL' | 'REPLY';

/**
 * RFC 6047 message body for an invitation (REQUEST), a cancellation (CANCEL) or an answer (REPLY).
 * Alarms and the colour are the sender's own. `only` narrows the attendees: the people a CANCEL removes, or the
 * one answering a REPLY.
 */
export function itipMessage(
  ics: string,
  method: ItipMethod,
  { only }: { only?: string[] | null } = {},
): string {
  const root = parseRoot(ics);
  root.removeAllProperties('method');
  root.addPropertyWithValue('method', method);
  const keep = only ? new Set(only.map((e) => e.toLowerCase())) : null;
  for (const vevent of root.getAllSubcomponents('vevent')) {
    for (const alarm of vevent.getAllSubcomponents('valarm')) vevent.removeSubcomponent(alarm);
    vevent.removeAllProperties('color');
    if (keep) {
      const orgEmail = emailOf(vevent.getFirstProperty('organizer'));
      for (const prop of vevent.getAllProperties('attendee')) {
        const email = emailOf(prop);
        if (!keep.has(email) && !(method === 'CANCEL' && email === orgEmail)) vevent.removeProperty(prop);
      }
    }
    if (method === 'CANCEL') {
      vevent.updatePropertyWithValue('status', 'CANCELLED');
      vevent.updatePropertyWithValue('sequence', (Number(vevent.getFirstPropertyValue('sequence')) || 0) + 1);
    }
  }
  return root.toString();
}

/** A new resource from the event form (`calendar.createEvent`). */
export function buildEvent(
  input: EventInput & DatedInput,
  uid: string = randomUUID(),
): { uid: string; ical: string } {
  const root = new ICAL.Component('vcalendar');
  root.addPropertyWithValue('version', '2.0');
  root.addPropertyWithValue('prodid', PRODID);
  root.addPropertyWithValue('calscale', 'GREGORIAN');
  const vevent = new ICAL.Component('vevent');
  vevent.addPropertyWithValue('uid', uid);
  const now = ICAL.Time.fromJSDate(new Date(), true);
  vevent.addPropertyWithValue('dtstamp', now);
  vevent.addPropertyWithValue('created', now);
  vevent.addPropertyWithValue('last-modified', now);
  vevent.addPropertyWithValue('sequence', 0);
  applyText(vevent, input);
  const tzid = input.allDay ? null : (input.timezone ?? null);
  setBounds(vevent, input, tzid, null);
  if (input.recurrence) setRecurrence(vevent, input.recurrence, input, tzid, null);
  if (input.reminderMinutes != null) setReminder(vevent, input.reminderMinutes);
  if (input.color != null) setColor(vevent, input.color);
  if (input.attendees?.length) setAttendees(vevent, input.attendees, input.organizer);
  root.addSubcomponent(vevent);
  if (tzid) ensureTimezone(root, tzid);
  return { uid, ical: root.toString() };
}

// Reads a recurrenceId from the API: a plain date, a wall clock in the series' zone, or a UTC time
// ending in Z (see expandResource).
function ridKey(recurrenceId: string, masterBounds: Bounds | null, zones: Zones): OccurrenceKey {
  return occurrenceKey(timeFromString(recurrenceId), masterBounds?.tzid ?? null, zones);
}

function findOverride(overrides: Component[], key: OccurrenceKey, zones: Zones): Component | undefined {
  return overrides.find((o) => {
    const prop = o.getFirstProperty('recurrence-id');
    const rid = timeValue(prop);
    return rid ? occurrenceKey(rid, tzidOf(prop), zones) === key : false;
  });
}

// Steps an edit may take to find its occurrence, all the rules of the series together.
const EDIT_STEPS = 2 * MAX_STEPS_PER_RULE;

function assertOccurs(
  master: Component | null,
  b: Bounds | null,
  key: OccurrenceKey,
  zones: Zones,
): asserts master is Component {
  if (!master || !b) throw new CalendarNotFoundError('Occurrence not found');
  const found = withBudget({ left: EDIT_STEPS }, () => {
    // Walked from near the occurrence, so one years into an old series is still found.
    const { it } = seriesIterator(master, b, zones, typeof key === 'number' ? key : dateToMs(key));
    let n = 0;
    for (let next = it.next(); next && ++n <= MAX_ITERATIONS; next = it.next()) {
      const k = next.isDate ? isoDate(next) : toUtcMs(next, b.tzid, zones);
      if (k === key) return true;
      if (typeof k === typeof key && k > key) break;
    }
    return false;
  });
  if (!found) throw new CalendarNotFoundError('Occurrence not found');
}

function ridValue(recurrenceId: string, b: Bounds | null, name: string): Property {
  const time = timeFromString(recurrenceId);
  const prop = new ICAL.Property(name);
  if (time.isDate) prop.resetType('date');
  else if (b?.tzid && !isUtc(time)) prop.setParameter('tzid', b.tzid);
  prop.setValue(time);
  return prop;
}

const cloneComponent = (c: Component): Component =>
  new ICAL.Component(JSON.parse(JSON.stringify(c.toJSON())) as unknown[]);

type EditOpts = { asAttendee: boolean };

function editOccurrence(
  root: Component,
  input: EventInput,
  recurrenceId: string,
  zones: Zones,
  opts: EditOpts,
): void {
  const { master, overrides } = masterAndOverrides(root);
  const b = master ? bounds(master, zones) : null;
  const key = ridKey(recurrenceId, b, zones);
  let target = findOverride(overrides, key, zones);
  if (!target) {
    assertOccurs(master, b, key, zones);
    target = cloneComponent(master);
    for (const name of ['rrule', 'rdate', 'exdate', 'recurrence-id']) target.removeAllProperties(name);
    target.addProperty(ridValue(recurrenceId, b, 'recurrence-id'));
    root.addSubcomponent(target);
  }
  editComponent(root, target, input, zones, opts);
}

function editComponent(
  root: Component,
  target: Component,
  input: EventInput,
  zones: Zones,
  opts: EditOpts,
): void {
  const current = bounds(target, zones);
  const keepUtc = current && !current.allDay && !input.allDay && isUtc(current.start);
  const tzid = input.allDay || keepUtc ? null : current?.tzid || input.timezone || null;
  const before = timing(target, zones);
  applyText(target, input);
  const moved = input.start !== undefined && !sameBounds(current, input);
  if (moved) setBounds(target, input as DatedInput, tzid, zones);
  if (input.reminderMinutes !== undefined) setReminder(target, input.reminderMinutes);
  if (input.color !== undefined) setColor(target, input.color);
  if (input.attendees !== undefined) setAttendees(target, input.attendees, input.organizer);
  if (!opts.asAttendee && timing(target, zones) !== before) askAgain(target);
  touch(target, opts);
  if (moved && tzid) ensureTimezone(root, tzid);
}

// A series moves on its own wall clock: a week later at the same time stays at that time across a
// DST change, which a fixed number of milliseconds would not. A series written in UTC keeps to UTC.
function seriesShift(b: Bounds, fromMs: number, toMs: number, zones: Zones): (ms: number) => number {
  if (b.allDay || isUtc(b.start)) {
    const delta = toMs - fromMs;
    return (ms) => ms + delta;
  }
  const wall = (ms: number) => {
    const w = utcToWall(ms, b.tzid, zones);
    return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  };
  const delta = wall(toMs) - wall(fromMs);
  return (ms) => {
    const d = new Date(wall(ms) + delta);
    const time = newTime({
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
      isDate: false,
    });
    return toUtcMs(time, b.tzid, zones);
  };
}

function shiftTime(value: Time, shift: (ms: number) => number, tzid: string | null, zones: Zones): Time {
  if (value.isDate) {
    return ICAL.Time.fromDateString(msToDate(shift(dateToMs(isoDate(value)))));
  }
  const ms = shift(toUtcMs(value, tzid, zones));
  if (isUtc(value)) return ICAL.Time.fromJSDate(new Date(ms), true);
  return newTime({ ...utcToWall(ms, tzid, zones), isDate: false });
}

// A series whose start moved: its EXDATEs and its overrides' RECURRENCE-IDs name occurrences by
// their old start, so they move with it, or they would stop matching and the skipped or edited
// occurrences would come back.
function shiftSeriesMarkers(
  master: Component,
  overrides: Component[],
  shift: (ms: number) => number,
  tzid: string | null,
  zones: Zones,
): void {
  for (const prop of master.getAllProperties('exdate')) {
    const ptz = tzidOf(prop) || tzid;
    prop.setValues((prop.getValues() as Time[]).map((v) => shiftTime(v, shift, ptz, zones)));
  }
  for (const o of overrides) {
    const prop = o.getFirstProperty('recurrence-id');
    const rid = timeValue(prop);
    if (prop && rid) prop.setValue(shiftTime(rid, shift, tzidOf(prop) || tzid, zones));
  }
}

// A rule pinned to weekdays or a month day has to follow a series dragged to another day.
function shiftRuleDays(master: Component, b: Bounds, newStartMs: number, zones: Zones): void {
  const dayOf = (ms: number) => {
    if (b.allDay) return new Date(ms);
    const w = utcToWall(ms, b.tzid, zones);
    return new Date(Date.UTC(w.year, w.month - 1, w.day));
  };
  const before = dayOf(b.startMs);
  const after = dayOf(newStartMs);
  const dayDelta = Math.round((after.getTime() - before.getTime()) / DAY_MS);
  if (!dayDelta) return;
  for (const prop of master.getAllProperties('rrule')) {
    const rule = prop.getFirstValue();
    if (!(rule instanceof ICAL.Recur)) continue;
    const parts = rule.parts as unknown as RecurParts;
    if (parts.BYDAY) {
      parts.BYDAY = parts.BYDAY.map((d) => {
        const m = /^([+-]?\d+)?([A-Z]{2})$/.exec(String(d));
        if (!m) return d;
        const i = WEEKDAYS.indexOf(m[2] as (typeof WEEKDAYS)[number]);
        return `${m[1] || ''}${WEEKDAYS[(((i + dayDelta) % 7) + 7) % 7]}`;
      });
    }
    if (parts.BYMONTHDAY?.length === 1) parts.BYMONTHDAY = [after.getUTCDate()];
    if (parts.BYMONTH?.length === 1) parts.BYMONTH = [after.getUTCMonth() + 1];
    prop.setValue(rule);
  }
}

// An invitation to some occurrences of someone else's series holds only those, with no series to
// edit: the whole event is each of them. New dates belong to the one shown, the rest to all.
function editOverridesOnly(
  root: Component,
  overrides: Component[],
  input: EventInput,
  recurrenceId: string | null | undefined,
  zones: Zones,
  opts: EditOpts,
): void {
  const key = recurrenceId ? ridKey(recurrenceId, null, zones) : null;
  const shown =
    (key != null ? findOverride(overrides, key, zones) : undefined) ??
    (overrides.length === 1 ? overrides[0] : null);
  if (!overrides.length || (input.start !== undefined && !shown)) {
    throw new CalendarNotFoundError('Event not found');
  }
  const { allDay: _a, start: _s, end: _e, recurrence: _r, ...rest } = input;
  for (const o of overrides) {
    editComponent(
      root,
      o,
      o === shown ? { ...rest, allDay: input.allDay, start: input.start, end: input.end } : rest,
      zones,
      opts,
    );
  }
}

// The days a series' EXDATEs fall on, in the series' own zone.
function exdateDays(master: Component, b: Bounds, zones: Zones): string[] {
  const days = new Set<string>();
  for (const prop of master.getAllProperties('exdate')) {
    const ptz = tzidOf(prop) || b.tzid;
    for (const v of prop.getValues() as Time[]) {
      days.add(v.isDate ? isoDate(v) : isoDate(utcToWall(toUtcMs(v, ptz, zones), b.tzid, zones)));
    }
  }
  return [...days].sort();
}

// EXDATEs on those days, in the value type and at the time of day of the series' start.
function setExdateDays(master: Component, days: string[]): void {
  master.removeAllProperties('exdate');
  const startProp = master.getFirstProperty('dtstart');
  const start = timeValue(startProp);
  if (!start) return;
  for (const d of days) {
    const prop = new ICAL.Property('exdate');
    if (start.isDate) {
      prop.resetType('date');
      prop.setValue(ICAL.Time.fromDateString(d));
    } else {
      const [year = 0, month = 1, day = 1] = d.split('-').map(Number);
      const time = newTime({
        year,
        month,
        day,
        hour: start.hour,
        minute: start.minute,
        second: start.second,
        isDate: false,
      });
      const tz = tzidOf(startProp);
      if (isUtc(start)) time.zone = utcZone();
      else if (tz) prop.setParameter('tzid', tz);
      prop.setValue(time);
    }
    master.addProperty(prop);
  }
}

function editSeries(
  root: Component,
  input: EventInput,
  recurrenceId: string | null | undefined,
  zones: Zones,
  opts: EditOpts,
): void {
  const { master, overrides } = masterAndOverrides(root);
  if (!master) {
    editOverridesOnly(root, overrides, input, recurrenceId, zones, opts);
    return;
  }
  const b = bounds(master, zones);
  if (!b) throw new CalendarNotFoundError('Event not found');
  const wasSeries = isSeries(master);
  const before = timing(master, zones);
  applyText(master, input);
  if (input.start !== undefined && input.end !== undefined) {
    // The form holds one occurrence's dates. The series moves by the same amount, from its own start.
    // An exception shows its own moved start, so a shift is measured from there, not from the slot
    // its RECURRENCE-ID names.
    let anchorMs = b.startMs;
    if (recurrenceId && isSeries(master)) {
      const exception = findOverride(overrides, ridKey(recurrenceId, b, zones), zones);
      const shown = exception && bounds(exception, zones);
      if (shown && shown.allDay === b.allDay) anchorMs = shown.startMs;
      else {
        const time = timeFromString(recurrenceId);
        anchorMs = time.isDate ? dateToMs(isoDate(time)) : toUtcMs(time, b.tzid, zones);
      }
    }
    const allDay = Boolean(input.allDay);
    const inStart = allDay ? dateToMs(input.start) : Date.parse(input.start);
    const inEnd = allDay ? dateToMs(input.end) : Date.parse(input.end);
    const shift = seriesShift(b, anchorMs, inStart, zones);
    const newStartMs = shift(b.startMs);
    const newEndMs = newStartMs + (inEnd - inStart);
    const kindChanged = allDay !== b.allDay;
    const startMs = kindChanged ? inStart : newStartMs;
    const endMs = kindChanged ? inEnd : newEndMs;
    const moved: EventInput & DatedInput = allDay
      ? { ...input, allDay, start: msToDate(startMs), end: msToDate(endMs) }
      : { ...input, allDay, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() };
    const tzid = allDay || (!kindChanged && isUtc(b.start)) ? null : b.tzid || input.timezone || null;
    const unchanged = !kindChanged && sameBounds(b, moved);
    if (isSeries(master) && !kindChanged && newStartMs !== b.startMs) {
      shiftSeriesMarkers(master, overrides, shift, b.tzid, zones);
      shiftRuleDays(master, b, newStartMs, zones);
    }
    // An exception in the old value type no longer names any occurrence. Exclusions are kept by day,
    // or the occurrences deleted from the series would come back.
    const excludedDays = kindChanged ? exdateDays(master, b, zones) : null;
    if (kindChanged) for (const o of overrides) root.removeSubcomponent(o);
    if (!unchanged) {
      setBounds(master, moved, tzid, zones);
      if (tzid) ensureTimezone(root, tzid);
    }
    if (excludedDays) setExdateDays(master, excludedDays);
    if (input.recurrence !== undefined) setRecurrence(master, input.recurrence, moved, tzid, zones);
  } else if (input.recurrence !== undefined) {
    setRecurrence(master, input.recurrence, { allDay: b.allDay }, b.tzid, zones);
  }
  // A series made a single event takes its exclusions, extra dates and exceptions with it, or they
  // would linger as stray events of an event that no longer repeats.
  if (input.recurrence === null && wasSeries) {
    master.removeAllProperties('rdate');
    master.removeAllProperties('exdate');
    for (const o of overrides) root.removeSubcomponent(o);
  }
  if (input.reminderMinutes !== undefined) setReminder(master, input.reminderMinutes);
  // The colour is the whole series': its exceptions wear it too.
  if (input.color !== undefined) {
    setColor(master, input.color);
    for (const o of masterAndOverrides(root).overrides) setColor(o, input.color);
  }
  if (input.attendees !== undefined) {
    setAttendees(master, input.attendees, input.organizer);
    for (const o of masterAndOverrides(root).overrides) setAttendees(o, input.attendees, input.organizer);
  }
  if (!opts.asAttendee && timing(master, zones) !== before) askAgain(master);
  touch(master, opts);
}

/** How many exceptions and exclusions a resource holds, to notice a server dropping them. */
export function seriesMarkers(ics: string): number {
  const { master, overrides } = masterAndOverrides(parseRoot(ics));
  const excluded = master
    ? master.getAllProperties('exdate').reduce((n, prop) => n + prop.getValues().length, 0)
    : 0;
  return overrides.length + excluded;
}

export type EditOptions = {
  scope?: 'this' | 'all';
  recurrenceId?: string | null;
  /** The user's own copy of someone else's invitation: keeps the organizer's answers and revision. */
  asAttendee?: boolean;
};

/** Applies the event form to a resource (`calendar.updateEvent`), in place. */
export function applyEdit(
  ics: string,
  input: EventInput,
  { scope = 'all', recurrenceId, asAttendee = false }: EditOptions = {},
): string {
  const root = parseRoot(ics);
  const zones = zonesOf(root, input.timezone);
  const opts = { asAttendee };
  if (scope === 'this') {
    if (!recurrenceId) throw new CalendarNotFoundError('Occurrence not found');
    editOccurrence(root, input, recurrenceId, zones, opts);
  } else editSeries(root, input, recurrenceId, zones, opts);
  return root.toString();
}

// ── Reminders of one event (calendar.getEventReminders / setEventReminders) ──────

/** The longest relative reminder the web offers, in minutes (about 69 days). */
export const MAX_REMINDER_MINUTES = 100_000;

/** One reminder as the web edits it: minutes before the start, or a UTC instant. */
export type EventReminder = { kind: 'relative'; minutes: number } | { kind: 'absolute'; at: string };

// The VALARMs the web can show and edit: shown to the user (DISPLAY, AUDIO or no ACTION) and either an
// absolute instant or at most MAX_REMINDER_MINUTES before the start. Others (EMAIL, after the start,
// RELATED=END) are left as they are by a write.
function editableAlarm(alarm: Component, zones: Zones | null): EventReminder | null {
  const action = String(alarm.getFirstPropertyValue('action') ?? 'DISPLAY').toUpperCase();
  if (action !== 'DISPLAY' && action !== 'AUDIO') return null;
  const trigger = alarm.getFirstProperty('trigger');
  const value = trigger?.getFirstValue();
  if (value instanceof ICAL.Duration) {
    if (String(trigger?.getParameter('related') ?? '').toUpperCase() === 'END') return null;
    const seconds = value.toSeconds();
    if (seconds > 0 || seconds % 60 !== 0) return null;
    const minutes = -seconds / 60;
    return minutes <= MAX_REMINDER_MINUTES ? { kind: 'relative', minutes } : null;
  }
  if (value instanceof ICAL.Time) {
    const ms = toUtcMs(value, tzidOf(trigger), zones);
    return Number.isFinite(ms) ? { kind: 'absolute', at: new Date(ms).toISOString() } : null;
  }
  return null;
}

const reminderKey = (r: EventReminder): string =>
  r.kind === 'relative' ? `r${r.minutes}` : `a${Date.parse(r.at)}`;

// The VEVENT a reminder request is about: the override of `recurrenceId` when there is one, else the
// series (or the lone event, or the first override of a resource holding only overrides).
function reminderTarget(root: Component, recurrenceId: string | null, zones: Zones): Component | null {
  const { master, overrides } = masterAndOverrides(root);
  if (recurrenceId) {
    const b = master ? bounds(master, zones) : null;
    const found = findOverride(overrides, ridKey(recurrenceId, b, zones), zones);
    if (found) return found;
  }
  return master ?? overrides[0] ?? null;
}

/**
 * The reminders of an event the web can edit, in the order of its VALARMs: the series' (or the
 * override's of `recurrenceId`, when it has one). Throws CalendarNotFoundError for a resource without VEVENT.
 */
export function eventReminders(ics: string, recurrenceId: string | null = null): EventReminder[] {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  const target = reminderTarget(root, recurrenceId, zones);
  if (!target) throw new CalendarNotFoundError('Event not found');
  const out: EventReminder[] = [];
  for (const alarm of target.getAllSubcomponents('valarm')) {
    const r = editableAlarm(alarm, zones);
    if (r) out.push(r);
  }
  return out;
}

/**
 * Replaces the editable reminders of an event (`calendar.setEventReminders`): the series', or with scope
 * `this` those of one occurrence (an override is made for it, as an edit of that occurrence would).
 * A VALARM the web cannot show is kept; one asked again is kept as it was (its ACKNOWLEDGED included).
 * DTSTAMP and LAST-MODIFIED move, SEQUENCE does not: a reminder is the user's own, not news for attendees.
 */
export function setEventReminders(
  ics: string,
  reminders: EventReminder[],
  { scope = 'all', recurrenceId = null }: { scope?: 'this' | 'all'; recurrenceId?: string | null } = {},
): string {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  let target: Component | null;
  if (scope === 'this') {
    if (!recurrenceId) throw new CalendarNotFoundError('Occurrence not found');
    const { master, overrides } = masterAndOverrides(root);
    const b = master ? bounds(master, zones) : null;
    const key = ridKey(recurrenceId, b, zones);
    target = findOverride(overrides, key, zones) ?? null;
    if (!target) {
      assertOccurs(master, b, key, zones);
      target = cloneComponent(master);
      for (const name of ['rrule', 'rdate', 'exdate', 'recurrence-id']) target.removeAllProperties(name);
      target.addProperty(ridValue(recurrenceId, b, 'recurrence-id'));
      // The override happens when the occurrence does: its RECURRENCE-ID, for as long as the series lasts.
      const duration = new ICAL.Event(master).duration;
      const start = ridValue(recurrenceId, b, 'dtstart');
      target.removeAllProperties('dtstart');
      target.addProperty(start);
      if (target.hasProperty('dtend')) {
        const end = ridValue(recurrenceId, b, 'dtend');
        const endTime = (end.getFirstValue() as Time).clone();
        endTime.addDuration(duration);
        end.setValue(endTime);
        target.removeAllProperties('dtend');
        target.addProperty(end);
      }
      root.addSubcomponent(target);
    }
  } else {
    target = reminderTarget(root, null, zones);
  }
  if (!target) throw new CalendarNotFoundError('Event not found');

  const kept = new Map<string, Component>();
  for (const alarm of target.getAllSubcomponents('valarm')) {
    const r = editableAlarm(alarm, zones);
    if (!r) continue;
    target.removeSubcomponent(alarm);
    if (!kept.has(reminderKey(r))) kept.set(reminderKey(r), alarm);
  }
  const seen = new Set<string>();
  for (const r of reminders) {
    const key = reminderKey(r);
    if (seen.has(key)) continue;
    seen.add(key);
    const old = kept.get(key);
    if (old) {
      target.addSubcomponent(old);
      continue;
    }
    const alarm = new ICAL.Component('valarm');
    alarm.addPropertyWithValue('action', 'DISPLAY');
    alarm.addPropertyWithValue('description', target.getFirstPropertyValue('summary') || 'Reminder');
    if (r.kind === 'relative') {
      alarm.addPropertyWithValue('trigger', ICAL.Duration.fromSeconds(-r.minutes * 60));
    } else {
      const prop = new ICAL.Property('trigger');
      prop.resetType('date-time');
      prop.setValue(ICAL.Time.fromJSDate(new Date(Date.parse(r.at)), true));
      alarm.addProperty(prop);
    }
    target.addSubcomponent(alarm);
  }
  touch(target, { asAttendee: true });
  return root.toString();
}

/** When a resource's events happen, however the times are written. */
export function eventTimes(ics: string): string {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  return root
    .getAllSubcomponents('vevent')
    .map((v) => timing(v, zones))
    .sort()
    .join('\n');
}

/**
 * What a CANCEL for one occurrence carries (RFC 5546 3.2.5): that occurrence alone, named by its
 * RECURRENCE-ID, so attendees drop it rather than the series.
 */
export function occurrenceOnly(ics: string, recurrenceId: string): string {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  const { master, overrides } = masterAndOverrides(root);
  const b = master ? bounds(master, zones) : null;
  const key = ridKey(recurrenceId, b, zones);
  let target = findOverride(overrides, key, zones);
  if (!target) {
    assertOccurs(master, b, key, zones);
    const mb = b as Bounds;
    target = cloneComponent(master);
    for (const name of ['rrule', 'rdate', 'exdate', 'recurrence-id']) target.removeAllProperties(name);
    target.addProperty(ridValue(recurrenceId, mb, 'recurrence-id'));
    const startMs = typeof key === 'number' ? key : dateToMs(key);
    const endMs = startMs + (mb.endMs - mb.startMs);
    setBounds(
      target,
      mb.allDay
        ? { allDay: true, start: msToDate(startMs), end: msToDate(endMs) }
        : { allDay: false, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() },
      mb.allDay || isUtc(mb.start) ? null : mb.tzid,
      zones,
    );
  }
  for (const v of root.getAllSubcomponents('vevent')) root.removeSubcomponent(v);
  root.addSubcomponent(target);
  return root.toString();
}

/** One occurrence off a series. Returns null when nothing is left of the resource. */
export function removeOccurrence(ics: string, recurrenceId: string): string | null {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  const { master, overrides } = masterAndOverrides(root);
  const b = master ? bounds(master, zones) : null;
  const key = ridKey(recurrenceId, b, zones);
  const override = findOverride(overrides, key, zones);
  if (!override && !master) throw new CalendarNotFoundError('Occurrence not found');
  if (override) root.removeSubcomponent(override);
  if (master) {
    let prop: Property;
    const ridProp = override?.getFirstProperty('recurrence-id');
    const rid = timeValue(ridProp);
    if (ridProp && rid) {
      prop = new ICAL.Property('exdate');
      const tz = tzidOf(ridProp);
      if (rid.isDate) prop.resetType('date');
      else if (tz) prop.setParameter('tzid', tz);
      prop.setValue(rid);
    } else {
      assertOccurs(master, b, key, zones);
      prop = ridValue(recurrenceId, b, 'exdate');
    }
    master.addProperty(prop);
    touch(master);
  } else if (!root.getAllSubcomponents('vevent').length) {
    return null;
  }
  return root.toString();
}

// ── This occurrence and the ones after it (scope `following`) ───────────────────

// RFC 5545 has no "this and future" edit of a series outside iTIP's RANGE=THISANDFUTURE, which few clients
// read. A series is split instead, as Google, Apple and Thunderbird do: the old one ends before the occurrence
// (its RRULE gets an UNTIL), and a new series, with a UID of its own, starts at it.

const msOf = (time: Time, tzid: string | null, zones: Zones): number =>
  time.isDate ? dateToMs(isoDate(time)) : toUtcMs(time, tzid, zones);

type SplitPoint = {
  master: Component;
  overrides: Component[];
  b: Bounds;
  /** The occurrence's original start, as an instant. */
  ms: number;
  /** That start as the series writes its DTSTART (a date, a wall clock in its zone, or UTC). */
  slot: Time;
  /** The start of the last occurrence before it; null when it is the first one. */
  previous: Time | null;
};

const splitPoint = (root: Component, recurrenceId: string, zones: Zones): SplitPoint =>
  withBudget({ left: EDIT_STEPS }, () => findSplitPoint(root, recurrenceId, zones));

function findSplitPoint(root: Component, recurrenceId: string, zones: Zones): SplitPoint {
  const { master, overrides } = masterAndOverrides(root);
  const b = master ? bounds(master, zones) : null;
  if (!master || !b || !isSeries(master)) throw new CalendarNotFoundError('Occurrence not found');
  const key = ridKey(recurrenceId, b, zones);
  const target = typeof key === 'number' ? key : dateToMs(key);
  const it = walkFrom(master);
  let previous: Time | null = null;
  let n = 0;
  for (let next = it.next(); next && ++n <= MAX_ITERATIONS; next = it.next()) {
    if (occurrenceKey(next, b.tzid, zones) === key) {
      return { master, overrides, b, ms: target, slot: next.clone(), previous };
    }
    if (msOf(next, b.tzid, zones) > target) break;
    previous = next.clone();
  }
  throw new CalendarNotFoundError('Occurrence not found');
}

const valueMs = (value: unknown, tzid: string | null, zones: Zones): number | null => {
  const time = value instanceof ICAL.Period ? value.start : value;
  return time instanceof ICAL.Time ? msOf(time, tzid, zones) : null;
};

// Keeps the EXDATE and RDATE values on one side of the split, dropping a property left empty.
function keepDates(master: Component, b: Bounds, zones: Zones, keep: (ms: number) => boolean): void {
  for (const name of ['exdate', 'rdate']) {
    for (const prop of master.getAllProperties(name)) {
      const tz = tzidOf(prop) || b.tzid;
      const values = prop.getValues().filter((v) => {
        const ms = valueMs(v, tz, zones);
        return ms === null || keep(ms);
      });
      if (values.length) prop.setValues(values);
      else master.removeProperty(prop);
    }
  }
}

function overrideMs(o: Component, zones: Zones): number | null {
  const prop = o.getFirstProperty('recurrence-id');
  const rid = timeValue(prop);
  return rid ? msOf(rid, tzidOf(prop), zones) : null;
}

// UNTIL is the start of the last occurrence kept (see setRecurrence), in the form RFC 5545 3.3.10 asks: a
// date for a series of dates, a floating time for a floating series, else UTC.
function untilAt(previous: Time, b: Bounds, zones: Zones): Time {
  if (previous.isDate) return ICAL.Time.fromDateString(isoDate(previous));
  const floating = !isUtc(b.start) && !b.tzid;
  if (floating) {
    const { year, month, day, hour, minute, second } = previous;
    return newTime({ year, month, day, hour, minute, second, isDate: false });
  }
  return ICAL.Time.fromJSDate(new Date(toUtcMs(previous, b.tzid, zones)), true);
}

/** The series made to end before the split point. Its occurrences from there on, and what names them, go. */
function endSeriesBefore(root: Component, p: SplitPoint, zones: Zones): void {
  const { master, overrides, b } = p;
  const previous = p.previous as Time;
  const until = untilAt(previous, b, zones);
  const untilMs = msOf(until, b.tzid, zones);
  for (const prop of master.getAllProperties('rrule')) {
    const rule = prop.getFirstValue();
    if (!(rule instanceof ICAL.Recur)) continue;
    if (rule.until && msOf(rule.until, b.tzid, zones) <= untilMs) continue;
    // COUNT and UNTIL may not go together; every occurrence COUNT allowed before the split is still kept.
    rule.count = null as unknown as number;
    rule.until = until.clone();
    prop.setValue(rule);
  }
  keepDates(master, b, zones, (ms) => ms < p.ms);
  for (const o of overrides) {
    const ms = overrideMs(o, zones);
    if (ms !== null && ms >= p.ms) root.removeSubcomponent(o);
  }
  touch(master);
}

/**
 * The series without the occurrence `recurrenceId` and the ones after it (`calendar.deleteEvent` with scope
 * `following`): its rules end at the occurrence before, and the exclusions, extra dates and exceptions from
 * there on are dropped. Null when the occurrence is the first: nothing is left of the resource. Throws
 * CalendarNotFoundError for an occurrence the series does not have.
 */
export function truncateSeries(ics: string, recurrenceId: string): string | null {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  const point = splitPoint(root, recurrenceId, zones);
  if (!point.previous) return null;
  endSeriesBefore(root, point, zones);
  return root.toString();
}

// The new series of a split: the same resource, starting at the split point, with its own UID.
function seriesFrom(root: Component, p: SplitPoint, zones: Zones, uid: string): void {
  const { master, overrides, b } = p;
  const startProp = master.getFirstProperty('dtstart') as Property;
  const duration = new ICAL.Event(master).duration;
  // Each COUNT goes on with what it had left: the occurrences of the rule before the split are spent.
  for (const prop of master.getAllProperties('rrule')) {
    const rule = prop.getFirstValue();
    if (!(rule instanceof ICAL.Recur) || !rule.count) continue;
    const it = rule.iterator(b.start);
    let spent = 0;
    for (let next = it.next(); next && spent <= MAX_ITERATIONS; next = it.next()) {
      if (msOf(next, b.tzid, zones) >= p.ms) break;
      spent++;
    }
    if (spent >= rule.count) master.removeProperty(prop);
    else {
      rule.count -= spent;
      prop.setValue(rule);
    }
  }
  const start = newTime({
    year: p.slot.year,
    month: p.slot.month,
    day: p.slot.day,
    hour: p.slot.hour,
    minute: p.slot.minute,
    second: p.slot.second,
    isDate: p.slot.isDate,
  });
  if (isUtc(b.start)) start.zone = utcZone();
  startProp.setValue(start);
  if (master.hasProperty('dtend')) {
    master.removeAllProperties('dtend');
    const end = new ICAL.Property('dtend');
    if (start.isDate) end.resetType('date');
    else if (b.tzid) end.setParameter('tzid', b.tzid);
    const endTime = start.clone();
    endTime.addDuration(duration);
    end.setValue(endTime);
    master.addProperty(end);
  }
  keepDates(master, b, zones, (ms) => ms >= p.ms);
  for (const o of overrides) {
    const ms = overrideMs(o, zones);
    if (ms !== null && ms < p.ms) root.removeSubcomponent(o);
  }
  const now = ICAL.Time.fromJSDate(new Date(), true);
  for (const v of [master, ...masterAndOverrides(root).overrides]) {
    v.updatePropertyWithValue('uid', uid);
    v.updatePropertyWithValue('sequence', 0);
    v.updatePropertyWithValue('created', now);
    v.updatePropertyWithValue('dtstamp', now);
  }
}

export type SeriesSplit = {
  /** The old series, ending before the occurrence; same UID, SEQUENCE bumped. */
  before: string;
  /** The new series from the occurrence on, with the edit applied. */
  after: string;
  uid: string;
};

/**
 * Applies the event form to the occurrence `recurrenceId` and the ones after it (`calendar.updateEvent` with
 * scope `following`). The series is split at the occurrence: the old one ends before it, and a new series,
 * with a new UID, starts there, takes the exclusions, extra dates and exceptions from there on, and gets the
 * edit as an edit of the whole series would. Null when the occurrence is the first: the edit is then one of
 * the whole series. Throws CalendarNotFoundError for an occurrence the series does not have.
 */
export function splitSeries(
  ics: string,
  input: EventInput,
  { recurrenceId, asAttendee = false }: { recurrenceId: string; asAttendee?: boolean },
): SeriesSplit | null {
  const root = parseRoot(ics);
  const zones = zonesOf(root, input.timezone);
  const point = splitPoint(root, recurrenceId, zones);
  if (!point.previous) return null;
  const next = parseRoot(ics);
  const nextZones = zonesOf(next, input.timezone);
  const uid = randomUUID();
  const nextPoint = splitPoint(next, recurrenceId, nextZones);
  withBudget({ left: EDIT_STEPS }, () => seriesFrom(next, nextPoint, nextZones, uid));
  editSeries(next, input, recurrenceId, nextZones, { asAttendee });
  endSeriesBefore(root, point, zones);
  return { before: root.toString(), after: next.toString(), uid };
}

// ── Received invitations (iTIP, RFC 5546) ────────────────────────────────────

// One occurrence's RECURRENCE-ID as the same string whoever wrote it: a date, or the UTC instant.
// A mailed invitation and the server's copy of the same meeting name an occurrence in other zones.
function recurrenceKeyOf(vevent: Component, zones: Zones): string | null {
  const prop = vevent.getFirstProperty('recurrence-id');
  const value = timeValue(prop);
  if (!value) return null;
  return value.isDate ? isoDate(value) : new Date(toUtcMs(value, tzidOf(prop), zones)).toISOString();
}

function stampOf(vevent: Component): number {
  const value = vevent.getFirstPropertyValue('dtstamp') || vevent.getFirstPropertyValue('last-modified');
  try {
    return value instanceof ICAL.Time ? value.toUnixTime() * 1000 : 0;
  } catch {
    return 0;
  }
}

export type ItipEvent = {
  uid: string | null;
  recurrenceId: string | null;
  sequence: number;
  stamp: number;
  cancelled: boolean;
  organizer: { email: string | null; name: string | null } | null;
  /** The SENT-BY of the ORGANIZER, when it is one address: who may write for them, if the mail is really theirs. */
  organizerSentBy: string | null;
  /** Every ATTENDEE, addresses lowercased. */
  attendees: { email: string; status: string }[];
  me: { email: string; status: string } | null;
};

/**
 * What an iTIP object says, component by component: who organizes, the revision, and the
 * recipient's own attendee line when one of `myEmails` is invited.
 */
export function itipObjects(
  ics: string,
  myEmails: string[] = [],
): { method: string | null; events: ItipEvent[] } {
  return withBudget({ left: RESOURCE_INFO_STEPS }, () => {
    const root = parseRoot(ics);
    const zones = zonesOf(root);
    const mine = new Set(myEmails.map((e) => e.toLowerCase()));
    const method = String(root.getFirstPropertyValue('method') || '').toUpperCase() || null;
    const events = root.getAllSubcomponents('vevent').map((vevent): ItipEvent => {
      const organizerProp = vevent.getFirstProperty('organizer');
      const meProp = vevent.getAllProperties('attendee').find((p) => mine.has(emailOf(p)));
      const partstat = meProp?.getParameter('partstat');
      return {
        uid: String(vevent.getFirstPropertyValue('uid') || '') || null,
        recurrenceId: recurrenceKeyOf(vevent, zones),
        sequence: Number(vevent.getFirstPropertyValue('sequence')) || 0,
        stamp: stampOf(vevent),
        cancelled: text(vevent, 'status') === 'CANCELLED',
        organizer: organizerProp ? { email: organizerEmail(organizerProp), name: cnOf(organizerProp) } : null,
        organizerSentBy: sentByOf(organizerProp),
        attendees: vevent
          .getAllProperties('attendee')
          .filter((p) => emailOf(p))
          .map((p) => {
            const ps = p.getParameter('partstat');
            return {
              email: emailOf(p),
              status: String((typeof ps === 'string' && ps) || 'NEEDS-ACTION').toUpperCase(),
            };
          }),
        me: meProp
          ? {
              email: emailOf(meProp),
              status: String((typeof partstat === 'string' && partstat) || 'NEEDS-ACTION').toUpperCase(),
            }
          : null,
      };
    });
    return { method, events };
  });
}

/**
 * The next occurrence an invitation is about, for showing it: one occurrence when recurrenceId
 * names one (in the form itipObjects gives), else the series' next. Null when nothing is still to come.
 */
export function nextOccurrence(
  ics: string,
  recurrenceId: string | null,
  nowMs: number = Date.now(),
): Occurrence | null {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  if (recurrenceId) {
    const override = masterAndOverrides(root).overrides.find(
      (v) => recurrenceKeyOf(v, zones) === recurrenceId,
    );
    const b = override ? bounds(override, zones) : null;
    if (!override || !b || b.endMs <= nowMs || text(override, 'status') === 'CANCELLED') return null;
    return describe(override, b, b.startMs, { recurrenceId, isRecurring: true });
  }
  let occurrences: Occurrence[];
  try {
    // No end to the window: a meeting years ahead is still to come. `limit` bounds the walk.
    occurrences = expandResource(ics, nowMs, FAR_FUTURE_MS, { limit: 50 });
  } catch (err) {
    if (isCostly(err)) return null;
    throw err;
  }
  const endMs = (o: Occurrence) => (o.allDay ? dateToMs(o.end) : Date.parse(o.end));
  const startMs = (o: Occurrence) => (o.allDay ? dateToMs(o.start) : Date.parse(o.start));
  return occurrences.filter((o) => endMs(o) > nowMs).sort((a, b) => startMs(a) - startMs(b))[0] ?? null;
}

// The components an answer covers: one occurrence's, or all of them for the series.
function answered(root: Component, recurrenceId: string | null, zones: Zones): Component[] {
  const events = root.getAllSubcomponents('vevent');
  return recurrenceId ? events.filter((v) => recurrenceKeyOf(v, zones) === recurrenceId) : events;
}

/** One's own answer on a copy of an invitation, kept to one occurrence when recurrenceId names one. */
export function setInviteReply(
  ics: string,
  myEmails: string[],
  partstat: string,
  recurrenceId: string | null = null,
): { ical: string; email: string } {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  root.removeAllProperties('method');
  const mine = new Set(myEmails.map((e) => e.toLowerCase()));
  let email: string | null = null;
  for (const vevent of answered(root, recurrenceId, zones)) {
    for (const prop of vevent.getAllProperties('attendee')) {
      if (!mine.has(emailOf(prop))) continue;
      email ||= emailOf(prop);
      prop.setParameter('partstat', partstat);
      prop.removeParameter('rsvp');
    }
  }
  if (!email) throw new CalendarNotFoundError('You are not invited to this event');
  return { ical: root.toString(), email };
}

/**
 * The REPLY for an answer (RFC 5546 3.2.3): the components answered, with only the one answering
 * among the attendees and a fresh DTSTAMP.
 */
export function replyMessage(ics: string, email: string, recurrenceId: string | null = null): string {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  const keep = new Set(answered(root, recurrenceId, zones));
  for (const vevent of root.getAllSubcomponents('vevent')) {
    if (!keep.has(vevent)) {
      root.removeSubcomponent(vevent);
      continue;
    }
    vevent.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));
  }
  return itipMessage(root.toString(), 'REPLY', { only: [email] });
}

/**
 * The calendar copy of a newer invitation: the object as the organizer sent it, or, for one
 * occurrence, the existing copy with that occurrence replaced. Alarms the user set are kept.
 */
export function mergeInvite(
  existing: string | null,
  incoming: string,
  recurrenceId: string | null = null,
): string {
  const inRoot = parseRoot(incoming);
  inRoot.removeAllProperties('method');
  if (!existing) return inRoot.toString();
  const root = parseRoot(existing);
  const zones = zonesOf(root);
  const inZones = zonesOf(inRoot);
  const alarms = new Map(
    root
      .getAllSubcomponents('vevent')
      .map((v) => [recurrenceKeyOf(v, zones) || '', v.getAllSubcomponents('valarm')]),
  );
  const takeAlarms = (vevent: Component, key: string) => {
    if (vevent.getAllSubcomponents('valarm').length) return;
    for (const alarm of alarms.get(key) ?? alarms.get('') ?? [])
      vevent.addSubcomponent(cloneComponent(alarm));
  };
  if (!recurrenceId) {
    for (const v of inRoot.getAllSubcomponents('vevent')) takeAlarms(v, recurrenceKeyOf(v, inZones) || '');
    return inRoot.toString();
  }
  for (const v of root.getAllSubcomponents('vevent')) {
    if (recurrenceKeyOf(v, zones) === recurrenceId) root.removeSubcomponent(v);
  }
  const have = new Set(root.getAllSubcomponents('vtimezone').map((z) => z.getFirstPropertyValue('tzid')));
  for (const vtz of inRoot.getAllSubcomponents('vtimezone')) {
    if (!have.has(vtz.getFirstPropertyValue('tzid'))) root.addSubcomponent(cloneComponent(vtz));
  }
  for (const v of answered(inRoot, recurrenceId, inZones)) {
    const copy = cloneComponent(v);
    takeAlarms(copy, recurrenceId);
    root.addSubcomponent(copy);
  }
  return root.toString();
}

// ── The whole rule of a series (calendar.getRecurrence / setRecurrence) ──────────

const WIRE_FREQS = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;
const WIRE_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
type WireDay = (typeof WIRE_DAYS)[number];

/** The RRULE of a series as the web edits it: the weekdays (`n`: the Nth of the month, 1 to 4 or -1), days of the month. */
export type WireRule = {
  freq: (typeof WIRE_FREQS)[number];
  interval: number;
  byDay?: { n: number | null; day: WireDay }[];
  byMonthDay?: number[];
  count?: number | null;
  until?: string | null;
};

/** What `GET /api/calendar/events/:id/recurrence` lists for the cancelled, moved and edited occurrences. */
export type SeriesException = {
  recurrenceId: string;
  kind: 'cancelled' | 'moved' | 'edited';
  summary: string;
  start: string;
  end: string;
  allDay: boolean;
  newStart: string | null;
};

const BYDAY_RE = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/;

/** True for a rule `setSeriesRecurrence` writes: the checks the route answers 400 `Invalid recurrence` for. */
export function validWireRule(rule: WireRule): boolean {
  if (!WIRE_FREQS.includes(rule.freq)) return false;
  if (!Number.isInteger(rule.interval) || rule.interval < 1 || rule.interval > 1000) return false;
  if (rule.count != null && (!Number.isInteger(rule.count) || rule.count < 1 || rule.count > 10_000))
    return false;
  if (rule.count != null && rule.until) return false;
  if (rule.until != null && !/^\d{4}-\d{2}-\d{2}$/.test(rule.until)) return false;
  for (const d of rule.byDay ?? []) {
    if (!WIRE_DAYS.includes(d.day)) return false;
    // A rank only means something in a month (or a year); 5 is not in every month, so it is not offered.
    if (
      d.n != null &&
      (!['MONTHLY', 'YEARLY'].includes(rule.freq) || !([1, 2, 3, 4, -1] as number[]).includes(d.n))
    ) {
      return false;
    }
  }
  if ((rule.byDay?.length ?? 0) > 7) return false;
  if (rule.byMonthDay?.length) {
    if (rule.freq !== 'MONTHLY' || rule.byMonthDay.length > 31) return false;
    if (rule.byMonthDay.some((d) => !Number.isInteger(d) || d < 1 || d > 31)) return false;
    if (rule.byDay?.length) return false;
  }
  if (rule.byDay?.length && rule.freq === 'DAILY') return false;
  return true;
}

function wireRuleOf(master: Component, b: Bounds, zones: Zones): WireRule | null {
  const rules = rulesOf(master);
  if (rules.some(refusedRule)) return null;
  const rule = rules[0];
  // Not representable without changing what it means: several rules, RDATEs, BYSETPOS, BYMONTH... The web
  // opens such a series as "custom" and never rewrites it.
  if (!rule || rules.length > 1 || master.hasProperty('rdate') || master.hasProperty('exrule')) return null;
  if (!WIRE_FREQS.includes(rule.freq as WireRule['freq'])) return null;
  const parts = rule.parts as unknown as Record<string, unknown[] | undefined>;
  for (const name of Object.keys(parts ?? {})) if (name !== 'BYDAY' && name !== 'BYMONTHDAY') return null;
  const wire: WireRule = { freq: rule.freq as WireRule['freq'], interval: rule.interval || 1 };
  if (parts?.BYDAY?.length) {
    wire.byDay = [];
    for (const raw of parts.BYDAY) {
      const m = BYDAY_RE.exec(String(raw));
      if (!m) return null;
      wire.byDay.push({ n: m[1] ? Number(m[1]) : null, day: m[2] as WireDay });
    }
  }
  if (parts?.BYMONTHDAY?.length) wire.byMonthDay = parts.BYMONTHDAY.map(Number);
  const { recurrence } = recurrenceOf(master, b, zones);
  wire.count = recurrence?.count ?? null;
  wire.until = recurrence?.until ?? null;
  return validWireRule(wire) ? wire : null;
}

/** The rule of the series and what was done to single occurrences of it. `rule` null: none, or too rich to edit. */
export function seriesRecurrence(ics: string): { rule: WireRule | null; exceptions: SeriesException[] } {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  const { master, overrides } = masterAndOverrides(root);
  const b = master ? bounds(master, zones) : null;
  if (!master || !b) return { rule: null, exceptions: [] };
  const span = b.endMs - b.startMs;
  const slot = (time: Time) => {
    const ms = time.isDate ? dateToMs(isoDate(time)) : toUtcMs(time, b.tzid, zones);
    return b.allDay
      ? { start: msToDate(ms), end: msToDate(ms + span) }
      : { start: new Date(ms).toISOString(), end: new Date(ms + span).toISOString() };
  };
  const summary = (v: Component) => text(v, 'summary') ?? '';
  const exceptions: SeriesException[] = [];
  for (const prop of master.getAllProperties('exdate')) {
    for (const value of prop.getValues()) {
      if (!(value instanceof ICAL.Time)) continue;
      exceptions.push({
        recurrenceId: value.toString(),
        kind: 'cancelled',
        summary: summary(master),
        ...slot(value),
        allDay: b.allDay,
        newStart: null,
      });
    }
  }
  for (const o of overrides) {
    const rid = timeValue(o.getFirstProperty('recurrence-id'));
    const ob = bounds(o, zones);
    if (!rid) continue;
    const original = slot(rid);
    const moved =
      ob && (ob.allDay ? msToDate(ob.startMs) : new Date(ob.startMs).toISOString()) !== original.start;
    exceptions.push({
      recurrenceId: rid.toString(),
      kind: moved ? 'moved' : 'edited',
      summary: summary(o),
      ...original,
      allDay: b.allDay,
      newStart: moved && ob ? (ob.allDay ? msToDate(ob.startMs) : new Date(ob.startMs).toISOString()) : null,
    });
  }
  exceptions.sort((x, y) => x.start.localeCompare(y.start));
  return { rule: wireRuleOf(master, b, zones), exceptions };
}

/**
 * True when the series' recurrence can be written back by `setSeriesRecurrence` without losing any of it: no
 * recurrence at all, or one RRULE that `seriesRecurrence` reads as a wire rule. False for several RRULEs,
 * RDATE, EXRULE, BYSETPOS, BYMONTH and the like, which the web shows as "custom".
 */
function recurrenceEditable(master: Component, b: Bounds, zones: Zones): boolean {
  if (!isSeries(master) && !master.hasProperty('exrule')) return true;
  return wireRuleOf(master, b, zones) !== null;
}

/**
 * The series with `rule` as its only RRULE (null: none). Throws CalendarNotFoundError for a resource with no
 * master, and CalendarCodeError `rule_not_editable` (nothing written) when the series' current recurrence is
 * one the wire rule cannot hold: replacing it would silently drop BYSETPOS, a second RRULE, RDATEs...
 * Everything else of the event is untouched, SEQUENCE and DTSTAMP are bumped.
 */
export function setSeriesRecurrence(ics: string, rule: WireRule | null): string {
  const root = parseRoot(ics);
  const zones = zonesOf(root);
  const { master } = masterAndOverrides(root);
  const b = master ? bounds(master, zones) : null;
  if (!master || !b) throw new CalendarNotFoundError('Event not found');
  if (!recurrenceEditable(master, b, zones)) {
    throw new CalendarCodeError('This recurrence rule cannot be edited here', 'rule_not_editable');
  }
  const tzid = b.allDay || isUtc(b.start) ? null : b.tzid;
  setRecurrence(
    master,
    rule
      ? { freq: rule.freq, interval: rule.interval, until: rule.until ?? null, count: rule.count ?? null }
      : null,
    { allDay: b.allDay },
    tzid,
    zones,
  );
  const written = master.getFirstPropertyValue('rrule');
  if (rule && written instanceof ICAL.Recur) {
    if (rule.byDay?.length) {
      written.setComponent(
        'BYDAY',
        rule.byDay.map((d) => `${d.n ?? ''}${d.day}`),
      );
    }
    if (rule.byMonthDay?.length) written.setComponent('BYMONTHDAY', rule.byMonthDay);
    master.updatePropertyWithValue('rrule', written);
  }
  touch(master);
  return root.toString();
}

/** What an import shows of one resource before writing it (specs/api/calendar.md#calendarimportics). */
export type ImportPreview = {
  uid: string | null;
  summary: string | null;
  /** An instant (ISO, UTC), or `YYYY-MM-DD` for an all-day event. */
  start: string;
  allDay: boolean;
  recurring: boolean;
};

/**
 * Reads one resource the way the calendar will: its start, and for a series its first occurrence, under the
 * same step budget as `resourceInfo`. Throws for a resource that has no readable DTSTART or a rule too costly
 * to walk, which an import reports as failed instead of storing.
 */
export function importPreview(ics: string): ImportPreview {
  return withBudget({ left: RESOURCE_INFO_STEPS }, () => {
    const root = parseRoot(ics);
    const zones = zonesOf(root);
    const { master, overrides } = masterAndOverrides(root);
    const first = master ?? overrides[0];
    if (!first) throw new Error('No event');
    const b = bounds(first, zones);
    if (!b || !Number.isFinite(b.startMs) || !Number.isFinite(b.endMs)) throw new Error('Unreadable start');
    const recurring = master ? isSeries(master) : false;
    // The first step of the walk the calendar does for every display: a rule that cannot take it is refused.
    if (master && recurring) walkFrom(master).next();
    const uid = first.getFirstPropertyValue('uid');
    return {
      uid: uid ? String(uid) : null,
      summary: text(first, 'summary'),
      start: b.allDay ? isoDate(b.start) : new Date(b.startMs).toISOString(),
      allDay: b.allDay,
      recurring,
    };
  });
}
