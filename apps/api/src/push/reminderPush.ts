// The reminder pusher (specs/api/calendar.md#reminder-push): once a minute, the reminders of events that came due
// since the last look go out to their user: Web Push to the browsers, a push through the relay to the native apps
// that said they can show one (`features: ["calendar_reminder"]`), and a `calendar_reminder` WebSocket event to the
// open web pages (a desktop notification there). A reminder is a VALARM of the event or the user's default
// (`eventReminderMinutes`, 60 unless set; @plimail/calendar `remindersBetween`). A cancelled event, or one the user
// declined, rings for nothing. The service worker shows nothing while a window is visible and focused, and the
// page's notification carries the same tag, so a browser shows one notification per reminder.
// Once per user and reminder, across restarts and several API processes: a reminder is claimed in
// `calendar_reminder_pushes` (INSERT ... ON CONFLICT DO NOTHING) before it is sent, and only the process
// whose insert took it sends. A crash between the claim and the send loses that one reminder (at most once).
// The same appointment on two calendars (shared with two people, copied) rings once per user: next to its own key a
// reminder also claims `dedupeKeysOf` (the iCal UID, and the normalized title with the start), and is dropped when
// another event already holds one of them. Calendars and CalDAV accounts the user switched the reminders off for
// (`calendar_reminder_mutes`, `caldav_account_reminder_mutes`) are not read at all.
// After a restart only the reminders that came due in the last REMINDER_CATCH_UP_MS are sent; older ones are dropped.

import { createHash } from 'node:crypto';
import { eventLoopYielder, REMINDER_REACH_MS, remindersBetween, StepQuota } from '@plimail/calendar';
import type { WsServerEvent } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { type PushDeviceTarget, truncateGraphemes } from '@plimail/push';
import { sql } from 'kysely';
import { remindersOnSql } from '../calendar/reminderMutes.ts';
import { defaultReach, reminderSettingsOf } from '../calendar/reminderSettings.ts';
import { pushDisabled } from './guard.ts';

export const REMINDER_PUSH_TICK_MS = 60_000;
/** How long after a whole minute the minute tick runs: a little room for a clock a few ms behind the database's. */
const MINUTE_SLACK_MS = 500;
/** A reminder that came due longer ago than this is not sent (a restart, a long stall). */
export const REMINDER_CATCH_UP_MS = 10 * 60_000;
/** Claims older than this are deleted: far beyond the catch-up window, so a deleted claim never re-sends. */
const KEEP_CLAIMS_MS = 2 * 86_400_000;
const FIELD_BYTES = 200;
/** Reminders of one user going out at once: past it theirs wait, unclaimed, for the next look. */
export const MAX_USER_DELIVERIES = 20;
/** How long stop() waits for the reminders still going out. */
const DELIVERY_STOP_MS = 5_000;
/** The widest default (1440 min) plus the day of an all-day event: how far ahead an event without VALARM is read. */
const DEFAULT_REACH_MS = defaultReach(1440);
/** Steps (@plimail/calendar) the events of one user may take in one look, under a second of work. */
const USER_STEPS = 500_000;
/** The feature a native app install declares to get reminders (`push.registerDevice` `features`). */
export const REMINDER_FEATURE = 'calendar_reminder';
/** A reminder delivered later than this is of no use: the push services drop it (seconds). */
export const REMINDER_TTL_SECONDS = 30 * 60;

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

/**
 * What a native app gets (specs/api/push.md#calendar-reminder), encrypted as every push. `summary` and `location`
 * only for an install with previews on: without them the app shows the time alone.
 */
export type MobileReminderPayload = {
  v: 1;
  type: 'calendar_reminder';
  key: string;
  eventId: string;
  recurrenceId: string | null;
  at: string;
  start: string;
  end: string;
  allDay: boolean;
  summary?: string;
  location?: string | null;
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

export type WsReminder = Extract<WsServerEvent, { type: 'calendar_reminder' }>;

export type ReminderPusherDeps = {
  db: Database;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** Web Push to every browser of the user (`scheduledPush`), resolving to how many it reached; absent without VAPID. Never throws. */
  push?: (userId: string, payload: ReminderPayload) => Promise<number>;
  /**
   * The native apps through the relay, resolving to how many installs it reached; absent without a relay or with
   * `REMINDER_PUSH_MOBILE=0`. Only the installs with the `calendar_reminder` feature. Never throws.
   */
  mobile?: (userId: string, due: DueForPush) => Promise<number>;
  /** The open web pages of the user (`hub.send`): true when one of them was open. */
  live?: (userId: string, event: WsReminder) => boolean;
  /** The user's own addresses (`calendar.invites.knownAddresses`), to tell an invitation they declined. */
  addresses?: (userId: string) => Promise<string[]>;
  env?: NodeJS.ProcessEnv;
  intervalMs?: number;
  now?: () => number;
};

export type ReminderTick = { sent: number; skipped: boolean };

/**
 * REMINDER_PUSH_MOBILE: send the reminders to the native apps that declare they show them. On unless set to 0,
 * false or off.
 */
export function reminderMobileOn(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.REMINDER_PUSH_MOBILE?.trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'off');
}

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

/** The agenda on the day of the occurrence, the event's details open (`open` is read by /calendar). */
function urlOf(due: DueForPush, zone: string | null): string {
  const day = due.allDay ? due.start.slice(0, 10) : dayIn(Date.parse(due.start), zone);
  return `/calendar?view=day&week=${day}&open=${encodeURIComponent(due.eventId)}`;
}

export function reminderPayload(due: DueForPush, nowMs: number, zone: string | null): ReminderPayload {
  const location = due.location ? truncateGraphemes(due.location, FIELD_BYTES) : null;
  return {
    kind: 'reminder',
    title: truncateGraphemes(due.summary || '(no title)', FIELD_BYTES),
    body: truncateGraphemes(bodyOf(due, nowMs, location), 2 * FIELD_BYTES),
    icon: '/icon-512.png',
    badge: '/badge-96.png',
    url: urlOf(due, zone),
    reminderKey: due.key,
    start: due.start,
    allDay: due.allDay,
    location,
  };
}

export function mobileReminderPayload(
  due: DueForPush,
  device: Pick<PushDeviceTarget, 'previews'>,
): MobileReminderPayload {
  const payload: MobileReminderPayload = {
    v: 1,
    type: 'calendar_reminder',
    key: due.key,
    eventId: due.eventId,
    recurrenceId: due.recurrenceId,
    at: due.at,
    start: due.start,
    end: due.end,
    allDay: due.allDay,
  };
  if (!device.previews) return payload;
  payload.summary = truncateGraphemes(due.summary, FIELD_BYTES);
  payload.location = due.location ? truncateGraphemes(due.location, FIELD_BYTES) : null;
  return payload;
}

export function wsReminder(due: DueForPush, zone: string | null): WsReminder {
  return {
    type: 'calendar_reminder',
    key: due.key,
    eventId: due.eventId,
    recurrenceId: due.recurrenceId,
    summary: truncateGraphemes(due.summary, 2 * FIELD_BYTES),
    location: due.location ? truncateGraphemes(due.location, 2 * FIELD_BYTES) : null,
    allDay: due.allDay,
    start: due.start,
    end: due.end,
    at: due.at,
    url: urlOf(due, zone),
  };
}

/** What makes two events one appointment: the title without case or extra spaces. Empty: never merged. */
export const normalizeTitle = (summary: string): string =>
  summary.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

const hash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);

/**
 * The keys that stand for "this appointment at this reminder time" whichever calendar holds it: the iCal UID and
 * occurrence (the same event copied or shared between calendars keeps its UID), and the normalized title with the
 * occurrence's start (the same appointment entered twice). Both end with the reminder's minute.
 */
export function dedupeKeysOf(
  uid: string | null,
  due: Pick<DueForPush, 'summary' | 'start' | 'recurrenceId' | 'at'>,
): string[] {
  const minute = Math.floor(Date.parse(due.at) / 60_000);
  const keys: string[] = [];
  if (uid) keys.push(`u|${hash(uid)}|${due.recurrenceId ?? ''}|${minute}`);
  const title = normalizeTitle(due.summary);
  if (title) keys.push(`t|${hash(title)}|${due.start}|${minute}`);
  return keys;
}

type Row = {
  id: string;
  user_id: string;
  uid: string | null;
  ical: string;
  preferences: unknown;
  has_web: boolean;
  has_app: boolean;
};

export class ReminderPusher {
  private readonly deps: ReminderPusherDeps;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<ReminderTick> | undefined;
  private stopping = false;
  /** user -> their reminders going out. */
  private readonly delivering = new Map<string, Set<Promise<void>>>();

  constructor(deps: ReminderPusherDeps) {
    this.deps = deps;
  }

  /**
   * Looks now, then every `intervalMs`. The default minute ticks are set just after each minute of the clock: a
   * reminder is due on a whole minute, so it goes out within a second of it rather than up to a minute later.
   */
  start(): void {
    if (this.timer || this.stopping) return;
    const run = () => {
      this.tick().catch((err: unknown) => this.deps.log.error({ err }, 'reminder push failed'));
    };
    const every = () => {
      if (this.stopping) return;
      this.timer = setInterval(run, this.deps.intervalMs ?? REMINDER_PUSH_TICK_MS);
      this.timer.unref();
    };
    if (this.deps.intervalMs === undefined) {
      const nowMs = (this.deps.now ?? Date.now)();
      this.timer = setTimeout(
        () => {
          run();
          every();
        },
        REMINDER_PUSH_TICK_MS - (nowMs % REMINDER_PUSH_TICK_MS) + MINUTE_SLACK_MS,
      );
      this.timer.unref();
    } else every();
    run();
  }

  /** Claims nothing more, waits for the look in progress and, DELIVERY_STOP_MS at most, for what is going out. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearTimeout(this.timer);
      clearInterval(this.timer);
    }
    this.timer = undefined;
    await this.running?.catch(() => {});
    let late: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all([...this.delivering.values()].flatMap((set) => [...set])),
      new Promise<void>((r) => {
        late = setTimeout(r, DELIVERY_STOP_MS);
      }),
    ]);
    clearTimeout(late);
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
    const { db, log } = this.deps;
    // Read at each look, as every push: nothing is claimed while it is off, so it goes out once it is back on
    // (within the catch-up window).
    if (pushDisabled(this.deps.env ?? process.env)) return { sent: 0, skipped: true };
    const nowMs = (this.deps.now ?? Date.now)();
    const fromMs = nowMs - REMINDER_CATCH_UP_MS;
    // Events with a VALARM within its reach, and every event that starts soon enough for a default reminder (those
    // of a user whose default is off are skipped below, before any parsing).
    const { rows } = await sql<Row>`
      SELECT e.id, e.user_id, e.uid, e.ical, u.preferences,
        EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = e.user_id) AS has_web,
        EXISTS (SELECT 1 FROM push_devices d JOIN push_device_features f ON f.device_id = d.id
                WHERE d.user_id = e.user_id AND f.feature = ${REMINDER_FEATURE}) AS has_app
      FROM calendar_events e
      JOIN calendars c ON c.id = e.calendar_id
      JOIN users u ON u.id = e.user_id
      WHERE c.visible AND NOT c.ignored
        AND ${remindersOnSql}
        AND (
          (e.ical ILIKE '%BEGIN:VALARM%'
            AND e.range_start < ${new Date(nowMs + REMINDER_REACH_MS)}
            AND (e.range_end IS NULL OR e.range_end > ${new Date(fromMs - REMINDER_REACH_MS)}))
          OR (e.range_start < ${new Date(nowMs + DEFAULT_REACH_MS)}
            AND (e.range_end IS NULL OR e.range_end > ${new Date(fromMs)}))
        )
      ORDER BY e.user_id, e.id`.execute(db);

    const addresses = new Map<string, string[]>();
    const addressesOf = async (userId: string) => {
      let list = addresses.get(userId);
      if (!list) {
        list = await this.knownAddresses(userId);
        addresses.set(userId, list);
      }
      return list;
    };

    const report: ReminderTick = { sent: 0, skipped: false };
    const pause = eventLoopYielder();
    // One quota per user (the rows come user by user): the events of one do not hold up everybody's reminders.
    let quota = new StepQuota(USER_STEPS);
    let quotaOf: string | null = null;
    for (const row of rows) {
      if (this.stopping) break;
      if (row.user_id !== quotaOf) {
        quota = new StepQuota(USER_STEPS);
        quotaOf = row.user_id;
      }
      const settings = reminderSettingsOf(row.preferences);
      if (settings.defaultMinutes === 0 && !/BEGIN:VALARM/i.test(row.ical)) continue;
      await pause();
      try {
        const opts = {
          floatingTz: settings.zone,
          defaultMinutes: settings.defaultMinutes,
          myEmails: await addressesOf(row.user_id),
          steps: quota.take(),
        };
        for (const d of await remindersBetween(row.ical, fromMs, nowMs, opts, pause)) {
          if (this.stopping) break;
          // Over by the time it came due (a short event and a long catch-up): nothing to remind of.
          if (!d.allDay && Date.parse(d.end) < nowMs) continue;
          if ((this.delivering.get(row.user_id)?.size ?? 0) >= MAX_USER_DELIVERIES) break;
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
          // The same appointment of another calendar may already have rung (or be ringing in another process).
          if (!(await this.claimAppointment(row, due))) continue;
          report.sent++;
          this.launch(row, due, nowMs, settings.zone);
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

  /** True when this event is the first to claim every `dedupeKeysOf` of the reminder. */
  private async claimAppointment(row: Row, due: DueForPush): Promise<boolean> {
    const keys = dedupeKeysOf(row.uid, due);
    if (keys.length === 0) return true;
    const claimed = await sql<{ key: string }>`
      INSERT INTO calendar_reminder_pushes (user_id, key, due_at)
      SELECT ${row.user_id}::uuid, k, ${new Date(due.at)}::timestamptz FROM unnest(${keys}::text[]) AS k
      ON CONFLICT DO NOTHING RETURNING key`.execute(this.deps.db);
    return claimed.rows.length === keys.length;
  }

  /** Sends without holding the look: the user chooses the push service, and a slow one must delay nobody else. */
  private launch(row: Row, due: DueForPush, nowMs: number, zone: string | null): void {
    const mine = this.delivering.get(row.user_id) ?? new Set();
    this.delivering.set(row.user_id, mine);
    const sending: Promise<void> = this.deliver(row, due, nowMs, zone)
      .catch((err: unknown) =>
        this.deps.log.warn({ err, eventId: row.id }, 'reminder push: one event not handled'),
      )
      .finally(() => {
        mine.delete(sending);
        if (mine.size === 0 && this.delivering.get(row.user_id) === mine) this.delivering.delete(row.user_id);
      });
    mine.add(sending);
  }

  /** One claimed reminder to every way the user can get it; one log line per reminder, never its title or place. */
  private async deliver(row: Row, due: DueForPush, nowMs: number, zone: string | null): Promise<void> {
    const { push, mobile, live, log } = this.deps;
    let ws = false;
    try {
      ws = live?.(row.user_id, wsReminder(due, zone)) === true;
    } catch (err) {
      log.warn({ err, userId: row.user_id }, 'reminder push: WebSocket event failed');
    }
    const toWeb = !!push && row.has_web;
    const toApps = !!mobile && row.has_app;
    const [web, apps] = await Promise.all([
      toWeb && push ? push(row.user_id, reminderPayload(due, nowMs, zone)) : 0,
      toApps && mobile ? mobile(row.user_id, due) : 0,
    ]);
    const lateS = Math.round((nowMs - Date.parse(due.at)) / 1000);
    const fields = { userId: row.user_id, eventId: due.eventId, key: due.key, web, apps, ws, lateS };
    if ((toWeb && web === 0) || (toApps && apps === 0)) {
      log.warn(fields, 'reminder push: a browser or an app of the user did not get the reminder');
    } else {
      log.info(fields, 'reminder sent');
    }
  }

  private async knownAddresses(userId: string): Promise<string[]> {
    if (!this.deps.addresses) return [];
    try {
      return await this.deps.addresses(userId);
    } catch (err) {
      this.deps.log.warn({ err, userId }, 'reminder push: addresses not read, a declined event may ring');
      return [];
    }
  }
}

export function startReminderPusher(deps: ReminderPusherDeps): ReminderPusher {
  const p = new ReminderPusher(deps);
  p.start();
  return p;
}
