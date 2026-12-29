// Input checks of the calendar routes that zod does not do (specs/api/calendar.md): the exact messages the
// front shows, and the event form's cross-field rules.
import type { EventInput } from '@plimail/calendar';
import type { Context } from 'hono';
import type { z } from 'zod';
import type { InputPart } from '../route.ts';
import { UUID_RE } from './store.ts';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const RID_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}Z?)?$/;
export const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const EMAIL_RE = /^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/;
export const MAX_WINDOW_MS = 400 * 86400000;
export const PARTSTATS = ['ACCEPTED', 'DECLINED', 'TENTATIVE'];

export const clampInterval = (v: unknown): number =>
  Math.max(5, Math.min(1440, Number.parseInt(String(v), 10) || 15));

/** An IANA zone by the name Intl gives it, or null for anything Intl does not know (a CRLF included). */
export function zoneName(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > 100) return null;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export const badZone = (body: { timezone?: string | null } | undefined): boolean =>
  body?.timezone != null && !zoneName(body.timezone);

/**
 * `onInvalid` for a route: the first failing field decides the message (`fields`), else `fallback`.
 * The status is 400 unless the field maps to `{ status }`.
 */
export function messages(
  fields: Record<string, string | { error: string; status: 400 | 404 }>,
  fallback: string,
) {
  return (c: Context, _part: InputPart, error: z.ZodError): Response => {
    const key = String(error.issues[0]?.path[0] ?? '');
    const hit = fields[key] ?? fallback;
    const { error: message, status } = typeof hit === 'string' ? { error: hit, status: 400 as const } : hit;
    return c.json({ error: message }, status);
  };
}

/**
 * `onInvalid` that answers the generic 404 of the old `router.param` for a malformed `:param` before any
 * body error (the old router rejected the id before it ran the handler), and `inner` otherwise.
 * `inner` defaults to the framework's `Invalid <part>: ...` line.
 */
export function idFirst(param: string, inner?: (c: Context, part: InputPart, error: z.ZodError) => Response) {
  return (c: Context, part: InputPart, error: z.ZodError): Response => {
    if (!UUID_RE.test(c.req.param(param) ?? '')) return c.json({ error: 'Not found' }, 404);
    if (inner) return inner(c, part, error);
    const issue = error.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    return c.json({ error: `Invalid ${part}: ${where}${issue?.message ?? ''}` }, 400);
  };
}

/**
 * Wraps an `onInvalid` of the event routes: an attendee that is not an object with a string `email` is the
 * old `Invalid attendee address` (code `bad_attendee`), not the generic `Invalid attendees`.
 */
export function attendeeFirst(inner: (c: Context, part: InputPart, error: z.ZodError) => Response) {
  return (c: Context, part: InputPart, error: z.ZodError): Response => {
    const path = error.issues[0]?.path ?? [];
    if (part === 'body' && path[0] === 'attendees' && typeof path[1] === 'number') {
      if (path.length === 2 || path[2] === 'email') {
        return c.json({ error: 'Invalid attendee address', code: 'bad_attendee' }, 400);
      }
    }
    return inner(c, part, error);
  };
}

export type EventForm = {
  summary?: string;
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
  attendees?: { email: string; name?: string | null }[];
  reminderMinutes?: number | null;
  color?: string | null;
};

export type InputError = { error: string; code?: string };

function dateValueError(input: { allDay: boolean; start: string; end: string }): string | null {
  const { allDay, start, end } = input;
  if (allDay) {
    if (
      !DATE_RE.test(start) ||
      !DATE_RE.test(end) ||
      !Number.isFinite(Date.parse(start)) ||
      !Number.isFinite(Date.parse(end))
    ) {
      return 'Invalid dates';
    }
    if (end <= start) return 'The end must be after the start';
  } else {
    const s = Date.parse(start);
    const e = Date.parse(end);
    if (!Number.isFinite(s) || !Number.isFinite(e)) return 'Invalid dates';
    if (e < s) return 'The end must be after the start';
  }
  return null;
}

/** The answer to a move to a calendar of another account: nothing is written. The apps make the event anew there on this code alone. */
export const otherAccount: InputError = {
  error: 'An event cannot move to a calendar on another account',
  code: 'other_account',
};

/** The answer to an event colour that is not one of `Calendar.eventColors` of its calendar. */
export const colorUnavailable: InputError = {
  error: 'This colour is not available for this calendar',
  code: 'color_unavailable',
};

/**
 * The colours an event of calendar `id` may wear (`Calendar.eventColors`): the palette minus the colours of
 * the user's other calendars, so an event never looks like it belongs to another one.
 */
export function eventColorsFor(
  calendars: readonly { id: string; color: string }[],
  id: string,
  palette: readonly string[],
): string[] {
  const taken = new Set(calendars.filter((o) => o.id !== id).map((o) => o.color.trim().toLowerCase()));
  return palette.filter((p) => !taken.has(p));
}

/** Turns the event form into what `buildEvent` and `applyEdit` take; the first problem is the answer. */
export function eventInput(
  b: EventForm,
  { requireDates }: { requireDates: boolean },
): {
  input?: EventInput;
  dates?: boolean;
  error?: InputError;
} {
  const input: EventInput = {};
  if (b.summary !== undefined) input.summary = b.summary.trim();
  for (const key of ['location', 'description'] as const) {
    if (b[key] !== undefined) input[key] = b[key];
  }
  if (b.start !== undefined || b.end !== undefined || requireDates) {
    if (typeof b.start !== 'string' || typeof b.end !== 'string')
      return { error: { error: 'Invalid dates' } };
    input.allDay = b.allDay === true;
    input.start = b.start;
    input.end = b.end;
    const err = dateValueError({ allDay: input.allDay, start: b.start, end: b.end });
    if (err) return { error: { error: err } };
  }
  if (b.timezone != null) {
    const zone = zoneName(b.timezone);
    if (!zone) return { error: { error: 'Invalid time zone' } };
    input.timezone = zone;
  }
  if (b.recurrence !== undefined) {
    if (b.recurrence === null) input.recurrence = null;
    else {
      const { freq, interval, until, count } = b.recurrence;
      if (until != null && !DATE_RE.test(until)) return { error: { error: 'Invalid recurrence' } };
      input.recurrence = { freq, interval: interval || 1, until: until || null, count: count || null };
    }
  }
  if (b.attendees !== undefined) {
    const seen = new Set<string>();
    input.attendees = [];
    for (const a of b.attendees) {
      const email = a.email.trim().toLowerCase();
      if (!EMAIL_RE.test(email) || email.length > 320) {
        return { error: { error: 'Invalid attendee address', code: 'bad_attendee' } };
      }
      if (a.name != null && a.name.length > 200) return { error: { error: 'Invalid attendees' } };
      if (seen.has(email)) continue;
      seen.add(email);
      input.attendees.push({ email, name: a.name?.trim().replace(/[\r\n]/g, ' ') || null });
    }
  }
  if (b.reminderMinutes !== undefined) input.reminderMinutes = b.reminderMinutes;
  if (b.color !== undefined) {
    if (b.color === null) input.color = null;
    else if (COLOR_RE.test(b.color.trim())) input.color = b.color.trim().toLowerCase();
    else return { error: colorUnavailable };
  }
  return { input };
}
