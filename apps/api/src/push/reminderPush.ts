// The reminder push (specs/api/calendar.md#reminder-push): once a minute, the reminders of events that came due
// since the last look are sent as Web Push to the browsers of their user, so they ring with the tab closed. The
// web page keeps its own toast (`calendar.dueReminders`); the service worker shows nothing while a window is
// visible and focused, so the two do not double up.
// Once per user and reminder, across restarts and several API processes: a reminder is claimed in
// `calendar_reminder_pushes` (INSERT ... ON CONFLICT DO NOTHING) before it is sent, and only the process
// whose insert took it sends. A crash between the claim and the send loses that one reminder (at most once).
// After a restart only the reminders that came due in the last CATCH_UP_MS are sent; older ones are dropped.
import { eventLoopYielder, REMINDER_REACH_MS, remindersBetween } from '@plimail/calendar';
import type { Database, Logger } from '@plimail/core';
import { truncateGraphemes } from '@plimail/push';
import { sql } from 'kysely';
import { envFlag } from '../config.ts';
import { pushDisabled } from './guard.ts';

export const REMINDER_PUSH_TICK_MS = 60_000;
/** A reminder that came due longer ago than this is not sent (a restart, a long stall). */
export const REMINDER_CATCH_UP_MS = 15 * 60_000;
/** Claims older than this are deleted: far beyond the catch-up window, so a deleted claim never re-sends. */
const KEEP_CLAIMS_MS = 2 * 86_400_000;
const FIELD_BYTES = 200;

/** What the service worker reads (`kind: 'reminder'`), on top of the fields of every push. */
export type ReminderPayload = {
  kind: 'reminder';
  title: string;
  body: string;
  icon: string;
  badge: string;
  url: string;
  /** Same key as `calendar.dueReminders`: the notification tag, so a re-sent reminder replaces itself. */
  reminderKey: string;
  start: string;
  allDay: boolean;
  location: string | null;
};

export type DueForPush = {
  key: string;
  eventId: string;
  recurrenceId: string | null;
  summary: string;
  location: string | null;
  allDay: boolean;
  start: string;
  end: string;
  at: string;
};

export type ReminderPusherDeps = {
  db: Database;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** Web Push to every browser of the user (`scheduledPush`); never throws. */
  push: (userId: string, payload: ReminderPayload) => Promise<void>;
  /**
   * The native apps, through the relay. Absent unless `REMINDER_PUSH_MOBILE` is on: the apps schedule their
   * own local notifications for reminders, so they get none from here by default.
   */
  mobile?: (userId: string, due: DueForPush) => Promise<unknown>;
  env?: NodeJS.ProcessEnv;
  intervalMs?: number;
  now?: () => number;
};

export type ReminderTick = { sent: number; skipped: boolean };

/** REMINDER_PUSH_MOBILE: send the reminders to the native apps too. Off unless set to 1 or true. */
export const reminderMobileOn = (env: NodeJS.ProcessEnv = process.env): boolean =>
  envFlag(env.REMINDER_PUSH_MOBILE);

const dayIn = (ms: number, zone: string | null): string => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone ?? 'UTC' }).format(ms);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(ms);
  }
};

/** English fallback of the body; the service worker rewrites it in the language of the browser from `start`. */
function bodyOf(due: DueForPush, nowMs: number, location: string | null): string {
  const minutes = Math.round((Date.parse(due.start) - nowMs) / 60_000);
  const when = due.allDay
    ? `On ${due.start.slice(0, 10)}`
    : minutes > 1
      ? `In ${minutes} min`
      : minutes >= -1
        ? 'Now'
        : `Started ${-minutes} min ago`;
  return location ? `${when} - ${location}` : when;
}

export function reminderPayload(due: DueForPush, nowMs: number, zone: string | null): ReminderPayload {
  const location = due.location ? truncateGraphemes(due.location, FIELD_BYTES) : null;
  const startMs = due.allDay ? Date.parse(`${due.start.slice(0, 10)}T00:00:00Z`) : Date.parse(due.start);
  // The agenda on the day of the occurrence, the event's details open (`open` is read by /calendar).
  const day = due.allDay ? due.start.slice(0, 10) : dayIn(startMs, zone);
  return {
    kind: 'reminder',
    title: truncateGraphemes(due.summary || '(no title)', FIELD_BYTES),
    body: truncateGraphemes(bodyOf(due, nowMs, location), 2 * FIELD_BYTES),
    icon: '/icon-512.png',
    badge: '/badge-96.png',
    url: `/calendar?view=day&week=${day}&open=${encodeURIComponent(due.eventId)}`,
    reminderKey: due.key,
    start: due.start,
    allDay: due.allDay,
    location,
  };
}

export class ReminderPusher {
  private readonly deps: ReminderPusherDeps;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<ReminderTick> | undefined;
  private stopping = false;

  constructor(deps: ReminderPusherDeps) {
    this.deps = deps;
  }

  /** Looks now, then every `intervalMs`. */
  start(): void {
    if (this.timer || this.stopping) return;
    const run = () => {
      this.tick().catch((err: unknown) => this.deps.log.error({ err }, 'reminder push failed'));
    };
    this.timer = setInterval(run, this.deps.intervalMs ?? REMINDER_PUSH_TICK_MS);
    this.timer.unref();
    run();
  }

  /** Claims nothing more and waits for the look in progress. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.running?.catch(() => {});
  }

  /** One look. A look already running is not doubled: the caller gets that one. */
  tick(): Promise<ReminderTick> {
    if (this.stopping) return Promise.resolve({ sent: 0, skipped: true });
    if (!this.running) {
      this.running = this.sweep().finally(() => {
        this.running = undefined;
      });
    }
    return this.running;
  }

  private async sweep(): Promise<ReminderTick> {
    const { db, log, push, mobile } = this.deps;
    // Read at each look, as every push: nothing is claimed while it is off, so it goes out once it is back on
    // (within the catch-up window).
    if (pushDisabled(this.deps.env ?? process.env)) return { sent: 0, skipped: true };
    const nowMs = (this.deps.now ?? Date.now)();
    const fromMs = nowMs - REMINDER_CATCH_UP_MS;
    const devices = mobile
      ? sql<boolean>` OR EXISTS (SELECT 1 FROM push_devices d WHERE d.user_id = e.user_id)`
      : sql``;
    const { rows } = await sql<{ id: string; user_id: string; ical: string }>`
      SELECT e.id, e.user_id, e.ical
      FROM calendar_events e
      JOIN calendars c ON c.id = e.calendar_id
      WHERE c.visible AND NOT c.ignored
        AND e.ical ILIKE '%BEGIN:VALARM%'
        AND e.range_start < ${new Date(nowMs + REMINDER_REACH_MS)}
        AND (e.range_end IS NULL OR e.range_end > ${new Date(fromMs - REMINDER_REACH_MS)})
        AND (EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = e.user_id)${devices})
      ORDER BY e.user_id, e.id`.execute(db);

    const zones = new Map<string, string | null>();
    const zoneOf = async (userId: string) => {
      if (!zones.has(userId)) {
        const r = await sql<{
          tz: unknown;
        }>`SELECT preferences->'calendarTimezone' AS tz FROM users WHERE id = ${userId}`.execute(db);
        const tz = r.rows[0]?.tz;
        zones.set(userId, typeof tz === 'string' && tz.length < 100 ? tz : null);
      }
      return zones.get(userId) ?? null;
    };

    const report: ReminderTick = { sent: 0, skipped: false };
    const pause = eventLoopYielder();
    for (const row of rows) {
      if (this.stopping) break;
      await pause();
      try {
        const zone = await zoneOf(row.user_id);
        for (const d of await remindersBetween(row.ical, fromMs, nowMs, { floatingTz: zone }, pause)) {
          if (this.stopping) break;
          // Over by the time it came due (a short event and a long catch-up): nothing to remind of.
          if (!d.allDay && Date.parse(d.end) < nowMs) continue;
          const due: DueForPush = {
            key: `${row.id}|${d.recurrenceId ?? ''}|${Math.floor(Date.parse(d.at) / 60_000)}`,
            eventId: row.id,
            ...d,
          };
          const claimed = await sql`
            INSERT INTO calendar_reminder_pushes (user_id, key, due_at)
            VALUES (${row.user_id}, ${due.key}, ${new Date(d.at)})
            ON CONFLICT DO NOTHING RETURNING key`.execute(db);
          if (claimed.rows.length === 0) continue;
          report.sent++;
          await push(row.user_id, reminderPayload(due, nowMs, zone));
          if (mobile) await mobile(row.user_id, due);
        }
      } catch (err) {
        log.warn({ err, eventId: row.id }, 'reminder push: one event not handled');
      }
    }
    await sql`DELETE FROM calendar_reminder_pushes WHERE due_at < ${new Date(nowMs - KEEP_CLAIMS_MS)}`
      .execute(db)
      .catch((err: unknown) => log.warn({ err }, 'reminder push: old claims not pruned'));
    return report;
  }
}

export function startReminderPusher(deps: ReminderPusherDeps): ReminderPusher {
  const p = new ReminderPusher(deps);
  p.start();
  return p;
}
