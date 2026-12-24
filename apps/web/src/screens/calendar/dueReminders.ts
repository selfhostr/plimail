// Which reminders are due now, from the events around now and the server's list; and what the user did with them
// (closed, put off), kept on this device.
import type { CallResult, RouteById } from '@plimail/client';
import { adoptOldReminders, remindersKey } from '../../app/storedKeys.ts';
import { dueAt, type Reminder } from './reminders.ts';

type DueReminderT = CallResult<RouteById<'calendar.dueReminders'>>['reminders'][number];

export type Due = {
  /** One reminder of one occurrence at one instant: what closing and putting off are keyed on. */
  key: string;
  eventId: string;
  recurrenceId: string | null;
  summary: string;
  location: string | null;
  allDay: boolean;
  start: Date;
  end: Date;
  at: Date;
};

type EventLike = {
  eventId: string;
  recurrenceId: string | null;
  summary: string;
  location: string | null;
  allDay: boolean;
  start: string;
  end: string;
  reminderMinutes: number | null;
};

/** An all-day event starts at midnight of the viewer's day, not of UTC. */
function instantOf(value: string, allDay: boolean): Date {
  return allDay ? new Date(`${value}T00:00:00`) : new Date(value);
}

const keyOf = (eventId: string, recurrenceId: string | null, at: Date) =>
  `${eventId}|${recurrenceId ?? ''}|${Math.floor(at.getTime() / 60_000)}`;

/** Every reminder known for the occurrences around now, one per occurrence and instant. */
export function collectDue(events: EventLike[], server: DueReminderT[]): Due[] {
  const out = new Map<string, Due>();
  for (const e of events) {
    if (e.reminderMinutes === null) continue;
    const start = instantOf(e.start, e.allDay);
    const reminder: Reminder = { kind: 'relative', minutes: e.reminderMinutes };
    const at = dueAt(reminder, start);
    if (!at) continue;
    const key = keyOf(e.eventId, e.recurrenceId, at);
    out.set(key, {
      key,
      eventId: e.eventId,
      recurrenceId: e.recurrenceId,
      summary: e.summary,
      location: e.location,
      allDay: e.allDay,
      start,
      end: instantOf(e.end, e.allDay),
      at,
    });
  }
  for (const r of server) {
    const at = new Date(r.at);
    if (Number.isNaN(at.getTime())) continue;
    const key = keyOf(r.eventId, r.recurrenceId, at);
    out.set(key, {
      key,
      eventId: r.eventId,
      recurrenceId: r.recurrenceId,
      summary: r.summary,
      location: r.location,
      allDay: r.allDay,
      start: instantOf(r.start, r.allDay),
      end: instantOf(r.end, r.allDay),
      at,
    });
  }
  return [...out.values()];
}

export type Seen = { closed: Record<string, string>; snoozed: Record<string, string> };

/** How long after its due time a reminder is still shown, and how long after the end of the event. */
export const LATE_MS = 2 * 3_600_000;
const AFTER_END_MS = 30 * 60_000;

/** The reminders to show now, the soonest event first. */
export function visibleNow(all: Due[], seen: Seen, now: Date): Due[] {
  return all
    .filter((d) => {
      if (d.at.getTime() > now.getTime()) return false;
      if (now.getTime() - d.at.getTime() > LATE_MS) return false;
      if (d.end.getTime() + AFTER_END_MS < now.getTime()) return false;
      if (seen.closed[d.key]) return false;
      const until = seen.snoozed[d.key];
      return !until || new Date(until).getTime() <= now.getTime();
    })
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/**
 * Kept per user, and past a sign-out, or the reminders already dealt with would all come back (app/storedKeys.ts). Only
 * ids and times: nothing of what an event says. Three days, then forgotten.
 */
export function loadSeen(user: string | undefined, now: Date): Seen {
  if (!user) return { closed: {}, snoozed: {} };
  adoptOldReminders(user);
  try {
    const raw = JSON.parse(localStorage.getItem(remindersKey(user)) ?? '{}') as Partial<Seen>;
    const keep = (m: Record<string, string> | undefined) =>
      Object.fromEntries(
        Object.entries(m ?? {}).filter(([, v]) => now.getTime() - new Date(v).getTime() < 3 * 86_400_000),
      );
    return { closed: keep(raw.closed), snoozed: keep(raw.snoozed) };
  } catch {
    return { closed: {}, snoozed: {} };
  }
}

export function saveSeen(user: string | undefined, seen: Seen) {
  if (!user) return;
  try {
    localStorage.setItem(remindersKey(user), JSON.stringify(seen));
  } catch {
    // storage blocked: the choice holds until the page is reloaded
  }
}
