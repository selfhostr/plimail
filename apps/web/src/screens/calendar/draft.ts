// The event being created or edited, as the form holds it, and how it becomes the body of a write.
// Dates stay `YYYY-MM-DD` and times `HH:MM` strings in the viewer's zone (what the inputs hold); an instant is
// only made when the write is built.
import type { CreateEventBody, UpdateEventBody } from '@plimail/contract';
import type { z } from 'zod';
import type { Occurrence } from '../../app/api.ts';
import { currentLanguage } from '../../i18n/core.ts';
import { allDaySpan } from './layout.ts';
import { expressible, fromContract, problemOf, type Rule, sameRule, toContract } from './recurrence.ts';
import { legacyMinutes, type Reminder, relative, sameReminders } from './reminders.ts';
import { addDays, instantAt, isoDay, parseIsoDay, wall } from './zone.ts';

export type Guest = { email: string; name: string | null };

export type Draft = {
  /** null for an event that does not exist yet. */
  eventId: string | null;
  recurrenceId: string | null;
  isRecurring: boolean;
  /** A rule the form cannot show (several rules, RDATE, a BYDAY it cannot read…): it is left alone. */
  recurrenceCustom: boolean;
  /** The rule of the event; null for a single event. */
  recurrence: Rule | null;
  /** The rule as it was opened, so that an unchanged rule is neither checked nor sent. */
  recurrenceInitial: Rule | null;
  /** The full rule of a series the contract's rule cannot say was read (or does not need to be). */
  recurrenceLoaded: boolean;
  summary: string;
  location: string;
  description: string;
  calendarId: string;
  allDay: boolean;
  startDay: string;
  startTime: string;
  /** The last day of an all-day event, included. */
  endDay: string;
  endTime: string;
  /** Every reminder; `reminderMinutes` of the contract holds the first relative one, the rest travels by `calendar.setEventReminders`. */
  reminders: Reminder[];
  /** The reminders the server holds were read, so that a save knows whether it has to rewrite them. */
  remindersLoaded: boolean;
  attendees: Guest[];
  /** Some guests came with an imported file (`Occurrence.guestsImported`). */
  guestsImported?: boolean;
  organizerIsMe: boolean;
  /** The event's own colour (`#rrggbb` of `Calendar.eventColors`); null: its calendar's. */
  color: string | null;
};

export type CreateBody = z.input<typeof CreateEventBody>;
export type UpdateBody = z.input<typeof UpdateEventBody>;

export function timeText(minutes: number): string {
  const m = Math.min(Math.max(Math.round(minutes), 0), 1440);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Minutes since midnight of an `HH:MM` input, or null when it is empty or malformed. */
export function parseTime(value: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  return minutes <= 1440 && Number(m[2]) < 60 ? minutes : null;
}

const EMPTY: Draft = {
  eventId: null,
  recurrenceId: null,
  isRecurring: false,
  recurrenceCustom: false,
  recurrence: null,
  recurrenceInitial: null,
  recurrenceLoaded: true,
  summary: '',
  location: '',
  description: '',
  calendarId: '',
  allDay: false,
  startDay: '',
  startTime: '09:00',
  endDay: '',
  endTime: '10:00',
  reminders: [],
  remindersLoaded: true,
  attendees: [],
  organizerIsMe: true,
  color: null,
};

/** A new event on `day` between two minutes of the day (an end past midnight runs into the next day). */
export function newDraft(init: {
  day: Date;
  start: number;
  end: number;
  calendarId: string;
  allDay?: boolean;
}): Draft {
  const endsNextDay = init.end > 1440;
  return {
    ...EMPTY,
    calendarId: init.calendarId,
    allDay: init.allDay ?? false,
    startDay: isoDay(init.day),
    startTime: timeText(init.start),
    endDay: isoDay(endsNextDay ? addDays(init.day, 1) : init.day),
    endTime: timeText(endsNextDay ? init.end - 1440 : init.end),
  };
}

/** The day the rule counts from: the slot of an occurrence that was moved, else the day it is on. */
export function ruleStartOf(d: Pick<Draft, 'recurrenceId' | 'startDay'>): Date | null {
  const slot = d.recurrenceId ? parseIsoDay(d.recurrenceId.slice(0, 10)) : null;
  return slot ?? parseIsoDay(d.startDay);
}

export function draftFromOccurrence(o: Occurrence, zone: string): Draft {
  const withRule = (d: Draft): Draft => {
    const start = ruleStartOf(d);
    // A rule the contract cannot say (BYDAY…) is read by `calendar.getEventRecurrence` once the form is open.
    const recurrence = !o.recurrenceCustom && start ? fromContract(o.recurrence, start) : null;
    return {
      ...d,
      recurrence,
      recurrenceInitial: recurrence,
      recurrenceLoaded: !o.recurrenceCustom,
    };
  };
  const base = {
    ...EMPTY,
    eventId: o.eventId,
    recurrenceId: o.recurrenceId,
    isRecurring: o.isRecurring,
    recurrenceCustom: o.recurrenceCustom,
    summary: o.summary,
    location: o.location ?? '',
    description: o.description ?? '',
    calendarId: o.calendarId,
    allDay: o.allDay,
    reminders: o.reminderMinutes === null ? [] : [relative(o.reminderMinutes)],
    // The other reminders come from `calendar.getEventReminders` once the form is open.
    remindersLoaded: false,
    guestsImported: o.guestsImported,
    attendees: o.attendees.flatMap((a) => (a.email ? [{ email: a.email, name: a.name }] : [])),
    organizerIsMe: o.organizerIsMe || o.organizer === null,
    color: o.color ?? null,
  };
  if (o.allDay) {
    const { first, last } = allDaySpan(o);
    return withRule({ ...base, startDay: isoDay(first), endDay: isoDay(last) });
  }
  const start = wall(new Date(o.start), zone);
  const end = wall(new Date(o.end), zone);
  return withRule({
    ...base,
    startDay: isoDay(start.day),
    startTime: timeText(start.minutes),
    endDay: isoDay(end.day),
    endTime: timeText(end.minutes),
  });
}

/** The instants of a timed draft, the days of an all-day one; null when a field is empty or malformed. */
export function draftRange(
  d: Draft,
  zone: string,
): { start: string; end: string; startMs: number; endMs: number } | null {
  const startDay = parseIsoDay(d.startDay);
  const endDay = parseIsoDay(d.endDay);
  if (!startDay || !endDay) return null;
  if (d.allDay) {
    return {
      start: d.startDay,
      end: isoDay(addDays(endDay, 1)),
      startMs: startDay.getTime(),
      endMs: addDays(endDay, 1).getTime(),
    };
  }
  const from = parseTime(d.startTime);
  const to = parseTime(d.endTime);
  if (from === null || to === null) return null;
  const start = instantAt(startDay, from, zone);
  const end = instantAt(endDay, to, zone);
  return {
    start: start.toISOString(),
    end: end.toISOString(),
    startMs: start.getTime(),
    endMs: end.getTime(),
  };
}

export type DraftProblem = 'dates' | 'order' | 'recurrence';

/** What stops the draft from being saved, if anything. A timed event may be empty-length, never negative. */
export function draftProblem(d: Draft, zone: string, rules = false): DraftProblem | null {
  const range = draftRange(d, zone);
  if (!range) return 'dates';
  if (range.endMs < range.startMs || (d.allDay && range.endMs <= range.startMs)) return 'order';
  return recurrenceProblem(d, rules) ? 'recurrence' : null;
}

/** What is wrong with the rule, when the user changed it: a rule left as it was opened is never refused. */
export function recurrenceProblem(d: Draft, rules = false) {
  if (!d.recurrence || sameRule(d.recurrence, d.recurrenceInitial)) return null;
  const start = ruleStartOf(d);
  return start ? problemOf(d.recurrence, start, rules) : null;
}

export function sameGuests(a: Guest[], b: Guest[]): boolean {
  const key = (g: Guest) => g.email.toLowerCase();
  return a.length === b.length && a.every((g, i) => key(g) === (b[i] ? key(b[i]) : ''));
}

/** The language of the mail the server sends about the change: the app's own. */
const mail = () => ({ lang: currentLanguage() });

function guests(list: Guest[]) {
  return list.map((g) => ({ email: g.email, ...(g.name ? { name: g.name } : {}) }));
}

function ruleOf(d: Draft) {
  return d.recurrence ? toContract(d.recurrence) : null;
}

/**
 * Whether the rule has to travel by `calendar.setEventRecurrence` as well: the contract's `recurrence` holds the
 * step and the end, not the weekdays or the Nth weekday, and must be cleared of them when the rule goes back.
 */
export function needsWireRule(d: Draft, initial: Draft | null): boolean {
  if (!d.recurrence || d.recurrenceCustom) return false;
  const start = ruleStartOf(d);
  if (!start) return false;
  if (initial && sameRule(d.recurrence, initial.recurrence)) return false;
  const was = initial?.recurrence ?? null;
  const wasStart = initial ? ruleStartOf(initial) : null;
  return !expressible(d.recurrence, start) || (!!was && !!wasStart && !expressible(was, wasStart));
}

export function createBody(d: Draft, zone: string): CreateBody | null {
  const range = draftRange(d, zone);
  if (!range) return null;
  return {
    ...mail(),
    calendarId: d.calendarId,
    summary: d.summary.trim(),
    location: d.location.trim() || null,
    description: d.description.trim() || null,
    allDay: d.allDay,
    start: range.start,
    end: range.end,
    timezone: zone,
    recurrence: ruleOf(d),
    attendees: guests(d.attendees),
    reminderMinutes: legacyMinutes(d.reminders),
    ...(d.color ? { color: d.color } : {}),
  };
}

/** Which occurrences a write about a recurring event reaches: one, it and the ones after it, or all. */
export type Scope = 'this' | 'following' | 'all';

/**
 * A partial update: only what the user changed goes, so that saving a title does not rewrite the series'
 * dates, nor claim the attendee list from an organizer who did not touch it. One occurrence (`scope: this`)
 * always carries its own id and dates, and no rule.
 */
export function updateBody(d: Draft, initial: Draft, zone: string, scope: Scope): UpdateBody | null {
  const range = draftRange(d, zone);
  if (!range) return null;
  const body: UpdateBody = { ...mail(), scope };
  if (d.summary.trim() !== initial.summary.trim()) body.summary = d.summary.trim();
  if (d.location.trim() !== initial.location.trim()) body.location = d.location.trim() || null;
  if (d.description.trim() !== initial.description.trim()) body.description = d.description.trim() || null;
  if (legacyMinutes(d.reminders) !== legacyMinutes(initial.reminders))
    body.reminderMinutes = legacyMinutes(d.reminders);
  if (d.calendarId !== initial.calendarId) body.calendarId = d.calendarId;
  if (d.color !== initial.color) body.color = d.color;
  const datesChanged =
    d.allDay !== initial.allDay ||
    d.startDay !== initial.startDay ||
    d.endDay !== initial.endDay ||
    (!d.allDay && (d.startTime !== initial.startTime || d.endTime !== initial.endTime));
  if (scope === 'following') {
    // This occurrence and the next: the server cuts the series here, so the occurrence's own dates are sent.
    if (!d.recurrenceId) return null;
    body.recurrenceId = d.recurrenceId;
    body.allDay = d.allDay;
    body.start = range.start;
    body.end = range.end;
    body.timezone = zone;
    if (!d.recurrenceCustom && !sameRule(d.recurrence, initial.recurrence)) body.recurrence = ruleOf(d);
    if (d.organizerIsMe && !sameGuests(d.attendees, initial.attendees)) body.attendees = guests(d.attendees);
    return body;
  }
  if (scope === 'this') {
    if (!d.recurrenceId) return null;
    body.recurrenceId = d.recurrenceId;
    body.allDay = d.allDay;
    body.start = range.start;
    body.end = range.end;
    body.timezone = zone;
    return body;
  }
  if (datesChanged) {
    body.allDay = d.allDay;
    body.start = range.start;
    body.end = range.end;
    body.timezone = zone;
  }
  if (!d.recurrenceCustom && !sameRule(d.recurrence, initial.recurrence)) body.recurrence = ruleOf(d);
  if (d.organizerIsMe && !sameGuests(d.attendees, initial.attendees)) body.attendees = guests(d.attendees);
  return body;
}

/** True when saving would change nothing. */
export function isUnchanged(d: Draft, initial: Draft, zone: string): boolean {
  const body = updateBody(d, initial, zone, 'all');
  return (
    !!body &&
    Object.keys(body).every((k) => k === 'lang' || k === 'scope') &&
    sameReminders(d.reminders, initial.reminders)
  );
}

/**
 * The write for dragging an occurrence to other instants. A recurring one moves alone: the dragged dates are
 * this occurrence's, and sent for the whole series they would become the series' start, shifting every
 * occurrence (and dropping the earlier ones) instead of moving them by the dragged distance.
 */
export function moveBody(o: Occurrence, start: Date, end: Date, zone: string): UpdateBody {
  const scope = o.isRecurring ? 'this' : 'all';
  const body: UpdateBody = {
    ...mail(),
    scope,
    allDay: false,
    start: start.toISOString(),
    end: end.toISOString(),
    timezone: zone,
  };
  if (scope === 'this' && o.recurrenceId) body.recurrenceId = o.recurrenceId;
  return body;
}

/** A copy of an occurrence as a new, single event in the same calendar: no series, no guests (nobody is invited twice). */
export function duplicateBody(o: Occurrence, zone: string): CreateBody | null {
  const draft = draftFromOccurrence(o, zone);
  return createBody(
    {
      ...draft,
      eventId: null,
      recurrenceId: null,
      isRecurring: false,
      recurrence: null,
      attendees: [],
      // The reminder travels in `reminderMinutes`, which the occurrence already carries.
      remindersLoaded: true,
    },
    zone,
  );
}

/** The write that moves an event (the whole series) to another calendar. */
export function calendarBody(calendarId: string): UpdateBody {
  return { ...mail(), scope: 'all', calendarId };
}

function wallMs(day: string, time: string): number | null {
  const d = parseIsoDay(day);
  const m = parseTime(time);
  return d && m !== null ? d.getTime() + m * 60_000 : null;
}

/**
 * Moves the start and carries the end along, so that the event keeps its length (the habit of every calendar).
 * The arithmetic is on the wall clock, which is what the inputs show.
 */
export function withStart(d: Draft, patch: { startDay?: string; startTime?: string }): Draft {
  const next = { ...d, ...patch };
  const was = wallMs(d.startDay, d.startTime);
  const now = wallMs(next.startDay, next.startTime);
  const end = wallMs(d.endDay, d.endTime);
  if (was === null || now === null || end === null) return next;
  const moved = new Date(end + (now - was));
  const day = new Date(Date.UTC(moved.getUTCFullYear(), moved.getUTCMonth(), moved.getUTCDate()));
  return {
    ...next,
    endDay: isoDay(day),
    endTime: timeText(moved.getUTCHours() * 60 + moved.getUTCMinutes()),
  };
}

/**
 * A new end time. Within a day, or overnight for less than 24 hours, an end before the start is the next day's,
 * and one at or after it comes back to the day of the start; a longer event keeps its last day.
 */
export function withEndTime(d: Draft, endTime: string): Draft {
  const next = { ...d, endTime };
  const day = parseIsoDay(d.startDay);
  const start = parseTime(d.startTime);
  const end = parseTime(endTime);
  if (!day || start === null || end === null) return next;
  const tomorrow = isoDay(addDays(day, 1));
  const was = parseTime(d.endTime);
  const overnight = d.endDay === tomorrow && was !== null && was < start;
  if (d.endDay !== d.startDay && !overnight) return next;
  return { ...next, endDay: end < start ? tomorrow : d.startDay };
}
