// Team chat presence (specs/api/chat-presence.md): what each member of an organisation shows to the others. The
// effective status is worked out on each read from what this process holds in memory: the sockets (the hub), the
// chosen status of each connected member, and whether an event of their calendar is in progress. A light job
// looks again once a minute (calendars, and statuses changed through another process) and tells the members of
// the organisation when a status changes. Only connected members are held; nothing here touches the mail engine.

import { eventLoopYielder, expandResourceAsync, StepQuota } from '@plimail/calendar';
import type {
  ChatPresence,
  ChatPresenceSettings,
  ChatPresenceStatus,
  WsServerEvent,
} from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';
import { audiencesOf } from './people.ts';

export const PRESENCE_TICK_MS = 60_000;

/** What the tracker needs of the WebSocket hub. */
export type PresenceHub = {
  isOnline(userId: string): boolean;
  onlineUsers(): string[];
  onPresence(listener: (userId: string, online: boolean) => void): () => void;
  send(userId: string, event: WsServerEvent): void;
};

export type PresenceDeps = {
  db: () => Database;
  hub: PresenceHub;
  log: Pick<Logger, 'warn' | 'error'>;
  now?: () => number;
};

/** A connected member: their organisation and settings, and whether an event of theirs is in progress. */
type Held = {
  orgId: string;
  status: ChatPresenceStatus | null;
  calendarDnd: boolean;
  tz: string | null;
  busy: boolean;
};

type SettingsRow = {
  user_id: string;
  org_id: string;
  status: ChatPresenceStatus | null;
  calendar_dnd: boolean | null;
  tz: unknown;
};

/** Steps (@plimail/calendar) the events of one user may take in one look, under a second of work. */
const USER_STEPS = 500_000;

const key = (p: ChatPresence) => `${p.status}|${p.source}`;

/** The effective status (specs/api/chat-presence.md#model), the first rule that holds. */
export function effectivePresence(
  userId: string,
  connected: boolean,
  held: Pick<Held, 'status' | 'calendarDnd' | 'busy'> | null,
): ChatPresence {
  if (!connected) return { userId, status: 'offline', source: 'auto' };
  const status = held?.status ?? null;
  if (status === 'offline') return { userId, status: 'offline', source: 'manual' };
  if ((held?.calendarDnd ?? true) && held?.busy) return { userId, status: 'dnd', source: 'calendar' };
  if (status) return { userId, status, source: 'manual' };
  return { userId, status: 'online', source: 'auto' };
}

/**
 * What anyone but the person is told: a chosen offline looks like a closed app, or the source would say when they
 * open and close it.
 */
export const shownToOthers = (p: ChatPresence): ChatPresence =>
  p.status === 'offline' ? { ...p, source: 'auto' } : p;

/**
 * The users among `userIds` with a timed event of a visible calendar in progress at `nowMs` (not all-day, not
 * cancelled; a recurring event on each occurrence). `zones`: the calendar zone of each user, for floating times.
 */
export async function usersInEvent(
  db: Database,
  userIds: readonly string[],
  nowMs: number,
  zones: ReadonlyMap<string, string | null> = new Map(),
  log?: Pick<Logger, 'warn'>,
): Promise<Set<string>> {
  const busy = new Set<string>();
  if (userIds.length === 0) return busy;
  const now = new Date(nowMs);
  const { rows } = await sql<{ id: string; user_id: string; ical: string }>`
    SELECT e.id, e.user_id, e.ical
    FROM calendar_events e
    JOIN calendars c ON c.id = e.calendar_id
    WHERE e.user_id = ANY(${[...userIds]}::uuid[])
      AND c.visible AND NOT c.ignored
      AND e.range_start <= ${now}
      AND (e.range_end IS NULL OR e.range_end > ${now})
    ORDER BY e.user_id, e.id`.execute(db);
  const pause = eventLoopYielder();
  // One quota per user: the rows come user by user.
  let quota = new StepQuota(USER_STEPS);
  let quotaOf: string | null = null;
  for (const row of rows) {
    if (busy.has(row.user_id)) continue;
    if (row.user_id !== quotaOf) {
      quota = new StepQuota(USER_STEPS);
      quotaOf = row.user_id;
    }
    try {
      const occurrences = await expandResourceAsync(
        row.ical,
        nowMs,
        nowMs + 1,
        { floatingTz: zones.get(row.user_id) ?? null, steps: quota.take() },
        pause,
      );
      const inProgress = occurrences.some(
        (o) =>
          !o.allDay &&
          (o.status ?? '').toUpperCase() !== 'CANCELLED' &&
          Date.parse(o.start) <= nowMs &&
          Date.parse(o.end) > nowMs,
      );
      if (inProgress) busy.add(row.user_id);
    } catch (err) {
      log?.warn({ err, eventId: row.id }, 'chat presence: one event not read');
    }
  }
  return busy;
}

export class ChatPresenceTracker {
  private readonly deps: PresenceDeps;
  /** Connected members (of an organisation) this process knows the settings of. */
  private readonly held = new Map<string, Held>();
  /** Connected users in no organisation: nothing to show, nobody to tell. */
  private readonly outside = new Set<string>();
  /** The last status told to the organisation, per member. */
  private readonly told = new Map<string, string>();
  private readonly unsubscribe: () => void;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stopped = false;

  constructor(deps: PresenceDeps) {
    this.deps = deps;
    this.unsubscribe = deps.hub.onPresence((userId, online) => {
      const work = online ? this.connected(userId) : this.disconnected(userId);
      work.catch((err: unknown) => deps.log.error({ err }, 'chat presence update failed'));
    });
  }

  private get db(): Database {
    return this.deps.db();
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** Looks again every `intervalMs` (calendars, settings changed elsewhere). */
  start(intervalMs = PRESENCE_TICK_MS): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => {
      this.tick().catch((err: unknown) => this.deps.log.error({ err }, 'chat presence tick failed'));
    }, intervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.unsubscribe();
    await this.running?.catch(() => {});
  }

  /** What `userId` shows now (sync: from memory). A member not loaded yet counts with the defaults. */
  effective(userId: string): ChatPresence {
    return effectivePresence(userId, this.deps.hub.isOnline(userId), this.held.get(userId) ?? null);
  }

  /**
   * Whether chat pushes should stay silent for `userId` (the `isDoNotDisturb` of chat/push.ts, specs/api/
   * chat-presence.md#push-notifications): they chose `dnd`, or `calendarDnd` is on and an event of their
   * calendar is in progress. Read from the database, not from the sockets: a push only goes to a member with no
   * socket, whose effective status is `offline`. Never throws: a read that fails is not do-not-disturb.
   */
  async isDoNotDisturb(userId: string): Promise<boolean> {
    try {
      return (await this.doNotDisturbAmong([userId])).has(userId);
    } catch (err) {
      this.deps.log.warn({ err }, 'chat presence: do-not-disturb not read');
      return false;
    }
  }

  /**
   * Those of `userIds` whose pushes should stay silent, in two queries. Throws when one fails: it says nothing of
   * anybody then, and the caller asks for each alone (`isDoNotDisturb`).
   */
  async doNotDisturbAmong(userIds: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    const { rows } = await sql<{
      id: string;
      status: ChatPresenceStatus | null;
      calendar_dnd: boolean | null;
      tz: unknown;
    }>`
        SELECT u.id, s.status, s.calendar_dnd, u.preferences->'calendarTimezone' AS tz
        FROM users u LEFT JOIN chat_presence_settings s ON s.user_id = u.id
        WHERE u.id = ANY(${[...userIds]}::uuid[])`.execute(this.db);
    const zones = new Map<string, string | null>();
    for (const r of rows) {
      if (r.status === 'dnd') out.add(r.id);
      else if (r.status !== 'offline' && r.calendar_dnd !== false)
        zones.set(r.id, typeof r.tz === 'string' && r.tz.length < 100 ? r.tz : null);
    }
    for (const id of await usersInEvent(this.db, [...zones.keys()], this.now(), zones, this.deps.log))
      out.add(id);
    return out;
  }

  /** `ChatMember.online`: connected and not appearing offline. */
  visible(userId: string): boolean {
    return this.effective(userId).status !== 'offline';
  }

  /**
   * The presence of `userIds` as `viewer` is told it (shownToOthers), loading first the connected ones this process
   * does not hold yet.
   */
  async presenceOf(userIds: readonly string[], viewer?: string): Promise<ChatPresence[]> {
    const missing = userIds.filter(
      (id) => this.deps.hub.isOnline(id) && !this.held.has(id) && !this.outside.has(id),
    );
    if (missing.length > 0) await this.load(missing);
    return userIds.map((id) => (id === viewer ? this.effective(id) : shownToOthers(this.effective(id))));
  }

  /** The caller's settings (stored, or the defaults) and what they show. */
  async settingsOf(userId: string): Promise<ChatPresenceSettings> {
    const { rows } = await sql<{ status: ChatPresenceStatus | null; calendar_dnd: boolean }>`
      SELECT status, calendar_dnd FROM chat_presence_settings WHERE user_id = ${userId}::uuid`.execute(
      this.db,
    );
    const r = rows[0];
    const [effective] = await this.presenceOf([userId], userId);
    return {
      status: r?.status ?? null,
      calendarDnd: r?.calendar_dnd ?? true,
      effective: effective ?? this.effective(userId),
    };
  }

  /** Stores the caller's settings, then tells the organisation when what they show changed. */
  async update(
    userId: string,
    change: { status?: ChatPresenceStatus | null; calendarDnd?: boolean },
  ): Promise<ChatPresenceSettings> {
    const status = change.status === undefined ? null : change.status;
    const dnd = change.calendarDnd ?? true;
    await sql`
      INSERT INTO chat_presence_settings (user_id, status, calendar_dnd)
      VALUES (${userId}::uuid, ${status}, ${dnd})
      ON CONFLICT (user_id) DO UPDATE SET
        status = ${change.status === undefined ? sql`chat_presence_settings.status` : sql`EXCLUDED.status`},
        calendar_dnd = ${
          change.calendarDnd === undefined
            ? sql`chat_presence_settings.calendar_dnd`
            : sql`EXCLUDED.calendar_dnd`
        },
        updated_at = NOW()`.execute(this.db);
    if (this.deps.hub.isOnline(userId)) await this.load([userId]);
    await this.announce([userId]);
    return this.settingsOf(userId);
  }

  /** One look at every connected member: settings, calendars, then the changes told. */
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (!this.running) {
      this.running = (async () => {
        const online = this.deps.hub.onlineUsers();
        for (const id of [...this.held.keys()]) if (!online.includes(id)) this.held.delete(id);
        for (const id of [...this.outside]) if (!online.includes(id)) this.outside.delete(id);
        await this.load(online);
        await this.announce([...new Set([...online, ...this.told.keys()])]);
      })().finally(() => {
        this.running = undefined;
      });
    }
    return this.running;
  }

  private async connected(userId: string): Promise<void> {
    await this.load([userId]);
    await this.announce([userId]);
  }

  private async disconnected(userId: string): Promise<void> {
    if (this.deps.hub.isOnline(userId)) return;
    const orgId = this.held.get(userId)?.orgId;
    this.held.delete(userId);
    this.outside.delete(userId);
    if (orgId) await this.announce([userId], new Map([[userId, orgId]]));
    else this.told.delete(userId);
  }

  /** Reads the organisation, settings and calendar of each of `userIds` (the connected ones). */
  private async load(userIds: readonly string[]): Promise<void> {
    const ids = userIds.filter((id) => this.deps.hub.isOnline(id));
    if (ids.length === 0) return;
    const { rows } = await sql<SettingsRow>`
      SELECT m.user_id, m.org_id, s.status, s.calendar_dnd, u.preferences->'calendarTimezone' AS tz
      FROM chat_org_people m
      JOIN users u ON u.id = m.user_id
      LEFT JOIN chat_presence_settings s ON s.user_id = m.user_id
      WHERE m.user_id = ANY(${ids}::uuid[])`.execute(this.db);
    const found = new Map(rows.map((r) => [r.user_id, r]));
    const zones = new Map<string, string | null>();
    for (const r of rows) zones.set(r.user_id, typeof r.tz === 'string' && r.tz.length < 100 ? r.tz : null);
    const watched = rows.filter((r) => r.calendar_dnd ?? true).map((r) => r.user_id);
    const busy = await usersInEvent(this.db, watched, this.now(), zones, this.deps.log);
    for (const id of ids) {
      const r = found.get(id);
      if (!r) {
        this.held.delete(id);
        this.outside.add(id);
        continue;
      }
      this.outside.delete(id);
      this.held.set(id, {
        orgId: r.org_id,
        status: r.status,
        calendarDnd: r.calendar_dnd ?? true,
        tz: zones.get(id) ?? null,
        busy: busy.has(id),
      });
    }
  }

  /**
   * Tells whoever may know of each user in their organisation (chat/people.ts) what the user shows, when it differs
   * from what was told last. `orgs`: the organisation of users this process no longer holds (they just left).
   */
  private async announce(userIds: readonly string[], orgs = new Map<string, string>()): Promise<void> {
    const byOrg = new Map<string, ChatPresence[]>();
    for (const id of userIds) {
      const orgId = this.held.get(id)?.orgId ?? orgs.get(id);
      if (!orgId) {
        // in no organisation (any more): nothing to tell, and a later return starts from offline
        if (!this.deps.hub.isOnline(id) || this.outside.has(id)) this.told.delete(id);
        continue;
      }
      const now = this.effective(id);
      // Compared as the others see it: someone who appears offline comes and goes without a word.
      const shown = key(shownToOthers(now));
      const before = this.told.get(id) ?? 'offline|auto';
      if (shown === before) continue;
      if (shown === 'offline|auto') this.told.delete(id);
      else this.told.set(id, shown);
      byOrg.set(orgId, [...(byOrg.get(orgId) ?? []), now]);
    }
    for (const [orgId, changes] of byOrg) {
      const audiences = await audiencesOf(
        this.db,
        orgId,
        changes.map((p) => p.userId),
      );
      for (const presence of changes) {
        for (const userId of audiences.get(presence.userId.toLowerCase()) ?? []) {
          const own = userId.toLowerCase() === presence.userId.toLowerCase();
          try {
            this.deps.hub.send(userId, {
              type: 'chat',
              kind: 'presence',
              presence: own ? presence : shownToOthers(presence),
            });
          } catch (err) {
            this.deps.log.warn({ err }, 'chat presence event not sent');
          }
        }
      }
    }
  }
}

const trackers = new WeakMap<object, ChatPresenceTracker>();

/** The tracker of one hub (one per process; tests make one per app). */
export function presenceTracker(deps: PresenceDeps): ChatPresenceTracker {
  let t = trackers.get(deps.hub);
  if (!t) {
    t = new ChatPresenceTracker(deps);
    trackers.set(deps.hub, t);
  }
  return t;
}
