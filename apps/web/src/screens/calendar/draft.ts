// The event being created or edited, as the form holds it, and how it becomes the body of a write.
// Dates stay `YYYY-MM-DD` and times `HH:MM` strings in the viewer's zone (what the inputs hold); an instant is
// only made when the write is built.
import type { CreateEventBody, UpdateEventBody } from '@plimail/contract';
import type { z } from 'zod';
import type { Occurrence } from '../../app/api.ts';
import { allDaySpan } from './layout.ts';
import { legacyMinutes, type Reminder, relative, sameReminders } from './reminders.ts';
import { addDays, instantAt, isoDay, parseIsoDay, wall } from './zone.ts';

export type Repeat = 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export type Guest = { email: string; name: string | null };

export type Draft = {
  /** null for an event that does not exist yet. */
  eventId: string | null;
  recurrenceId: string | null;
  isRecurring: boolean;
  /** A rule the form cannot show (BYDAY, several rules…): it is left alone. */
  recurrenceCustom: boolean;
  /** The rule as the server holds it, kept so that an unchanged choice sends nothing. */
  rule: Occurrence['recurrence'];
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
  repeat: Repeat;
  attendees: Guest[];
  organizerIsMe: boolean;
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
  rule: null,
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
  repeat: 'NONE',
  attendees: [],
  organizerIsMe: true,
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

const FREQS: ReadonlySet<string> = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);

export function draftFromOccurrence(o: Occurrence, zone: string): Draft {
  const base = {
    ...EMPTY,
    eventId: o.eventId,
    recurrenceId: o.recurrenceId,
    isRecurring: o.isRecurring,
    recurrenceCustom: o.recurrenceCustom,
    rule: o.recurrence,
    summary: o.summary,
    location: o.location ?? '',
    description: o.description ?? '',
    calendarId: o.calendarId,
    allDay: o.allDay,
    reminders: o.reminderMinutes === null ? [] : [relative(o.reminderMinutes)],
    // The other reminders come from `calendar.getEventReminders` once the form is open.
    remindersLoaded: false,
    repeat: (o.recurrence && FREQS.has(o.recurrence.freq) ? o.recurrence.freq : 'NONE') as Repeat,
    attendees: o.attendees.flatMap((a) => (a.email ? [{ email: a.email, name: a.name }] : [])),
    organizerIsMe: o.organizerIsMe || o.organizer === null,
  };
  if (o.allDay) {
    const { first, last } = allDaySpan(o);
    return { ...base, startDay: isoDay(first), endDay: isoDay(last) };
  }
  const start = wall(new Date(o.start), zone);
  const end = wall(new Date(o.end), zone);
  return {
    ...base,
    startDay: isoDay(start.day),
    startTime: timeText(start.minutes),
    endDay: isoDay(end.day),
    endTime: timeText(end.minutes),
  };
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

export type DraftProblem = 'dates' | 'order';

/** What stops the draft from being saved, if anything. A timed event may be empty-length, never negative. */
export function draftProblem(d: Draft, zone: string): DraftProblem | null {
  const range = draftRange(d, zone);
  if (!range) return 'dates';
  return range.endMs < range.startMs || (d.allDay && range.endMs <= range.startMs) ? 'order' : null;
}

export function sameGuests(a: Guest[], b: Guest[]): boolean {
  const key = (g: Guest) => g.email.toLowerCase();
  return a.length === b.length && a.every((g, i) => key(g) === (b[i] ? key(b[i]) : ''));
}

const MAIL = { lang: 'fr' } as const;

function guests(list: Guest[]) {
  return list.map((g) => ({ email: g.email, ...(g.name ? { name: g.name } : {}) }));
}

function ruleOf(d: Draft) {
  return d.repeat === 'NONE' ? null : { freq: d.repeat, interval: 1 };
}

export function createBody(d: Draft, zone: string): CreateBody | null {
  const range = draftRange(d, zone);
  if (!range) return null;
  return {
    ...MAIL,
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
  };
}

/**
 * A partial update: only what the user changed goes, so that saving a title does not rewrite the series'
 * dates, nor claim the attendee list from an organizer who did not touch it. One occurrence (`scope: this`)
 * always carries its own id and dates, and no rule.
 */
export function updateBody(d: Draft, initial: Draft, zone: string, scope: 'this' | 'all'): UpdateBody | null {
  const range = draftRange(d, zone);
  if (!range) return null;
  const body: UpdateBody = { ...MAIL, scope };
  if (d.summary.trim() !== initial.summary.trim()) body.summary = d.summary.trim();
  if (d.location.trim() !== initial.location.trim()) body.location = d.location.trim() || null;
  if (d.description.trim() !== initial.description.trim()) body.description = d.description.trim() || null;
  if (legacyMinutes(d.reminders) !== legacyMinutes(initial.reminders))
    body.reminderMinutes = legacyMinutes(d.reminders);
  if (d.calendarId !== initial.calendarId) body.calendarId = d.calendarId;
  const datesChanged =
    d.allDay !== initial.allDay ||
    d.startDay !== initial.startDay ||
    d.endDay !== initial.endDay ||
    (!d.allDay && (d.startTime !== initial.startTime || d.endTime !== initial.endTime));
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
  if (!d.recurrenceCustom && d.repeat !== initial.repeat) body.recurrence = ruleOf(d);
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
    ...MAIL,
    scope,
    allDay: false,
    start: start.toISOString(),
    end: end.toISOString(),
    timezone: zone,
  };
  if (scope === 'this' && o.recurrenceId) body.recurrenceId = o.recurrenceId;
  return body;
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
