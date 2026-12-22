// The voice rooms of the team chat (specs/api/chat-rooms.md): the rooms in Postgres, who is in each one in memory,
// fed by LiveKit's webhooks and read again from LiveKit at start and every 30 seconds, the join tokens, and the
// removal of whoever loses access. LiveKit down never breaks the chat: a room then shows nobody, and only the
// routes that need LiveKit answer 502.
import {
  CHAT_ROOM_LIMIT_MAX,
  CHAT_ROOMS_PER_ORG,
  type ChatRole,
  type ChatRoom,
  type ChatRoomAccess,
  type ChatRoomJoin,
  type ChatRoomParticipant,
} from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';
import type { WsHub } from '../ws/hub.ts';
import {
  isMicrophone,
  isScreen,
  joinToken,
  LiveKitApi,
  type LiveKitConfig,
  LiveKitError,
  type LiveKitParticipant,
  type LiveKitTrack,
  livekitRoomName,
  parseLivekitRoomName,
  type WebhookEvent,
} from './livekit.ts';
import { orgMemberUserIds } from './store.ts';

export const ROOMS_RECONCILE_MS = 30_000;
/**
 * While someone is in a room LiveKit is read this often: it sends no webhook when a microphone is muted, so this is
 * the longest a `muted` flag lags. With every room empty only the slow reading above runs.
 */
export const ROOMS_BUSY_RECONCILE_MS = 5_000;
/** At most one `rooms` event per organisation in this time; the last change is always sent. */
export const ROOMS_EVENT_MS = 1_000;
/** A token is good for 60 seconds: the place it holds is kept that long. */
const PENDING_MS = 60_000;
/** A participant that left stays remembered this long, to ignore an event that arrives after its departure. */
const TOMBSTONE_MS = 2 * 60_000;
const TOMBSTONES_MAX = 5_000;

/** The webhook events the chat reads; the others are ignored. */
const EVENTS = new Set([
  'participant_joined',
  'participant_left',
  'participant_connection_aborted',
  'track_published',
  'track_unpublished',
  'room_finished',
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isMemberIdentity = (identity: string): boolean => UUID.test(identity.toLowerCase());
export const isBotIdentity = (identity: string): boolean => /^bot:[A-Za-z0-9_-]{1,64}$/.test(identity);

// -- Storage ---------------------------------------------------------------------------------------------

export type RoomRecord = {
  id: string;
  orgId: string;
  name: string;
  access: ChatRoomAccess;
  limit: number | null;
  createdBy: string | null;
  /** The caller's role in the room's org. */
  role: ChatRole;
  /** The caller is one of the room's members. */
  isMember: boolean;
  memberIds: string[];
};

type Row = {
  id: string;
  org_id: string;
  name: string;
  access: ChatRoomAccess;
  max_participants: number | null;
  created_by: string | null;
  role: ChatRole;
  is_member: boolean;
  member_ids: string[] | null;
};

const record = (r: Row): RoomRecord => ({
  id: r.id,
  orgId: r.org_id,
  name: r.name,
  access: r.access,
  limit: r.max_participants,
  createdBy: r.created_by,
  role: r.role,
  isMember: r.is_member,
  memberIds: r.member_ids ?? [],
});

/** The caller's rooms of their org: every one for an org admin, else those that are not hidden or that they are in. */
export async function listRoomRecords(db: Database, userId: string): Promise<RoomRecord[]> {
  const { rows } = await sql<Row>`
    SELECT r.id, r.org_id, r.name, r.access, r.max_participants, r.created_by, m.role,
      EXISTS (SELECT 1 FROM chat_room_members x WHERE x.room_id = r.id AND x.user_id = m.user_id) AS is_member,
      (SELECT array_agg(x.user_id::text ORDER BY x.user_id) FROM chat_room_members x WHERE x.room_id = r.id) AS member_ids
    FROM chat_org_members m JOIN chat_rooms r ON r.org_id = m.org_id
    WHERE m.user_id = ${userId}::uuid
      AND (m.role = 'admin' OR r.access <> 'hidden'
           OR EXISTS (SELECT 1 FROM chat_room_members x WHERE x.room_id = r.id AND x.user_id = m.user_id))
    ORDER BY lower(r.name), r.id`.execute(db);
  return rows.map(record);
}

/** One room the caller may see (a hidden one is invisible to who is not in it, an org admin apart), or null. */
export async function roomRecord(db: Database, userId: string, roomId: string): Promise<RoomRecord | null> {
  const { rows } = await sql<Row>`
    SELECT r.id, r.org_id, r.name, r.access, r.max_participants, r.created_by, m.role,
      EXISTS (SELECT 1 FROM chat_room_members x WHERE x.room_id = r.id AND x.user_id = m.user_id) AS is_member,
      (SELECT array_agg(x.user_id::text ORDER BY x.user_id) FROM chat_room_members x WHERE x.room_id = r.id) AS member_ids
    FROM chat_org_members m JOIN chat_rooms r ON r.org_id = m.org_id
    WHERE m.user_id = ${userId}::uuid AND r.id = ${roomId}::uuid
      AND (m.role = 'admin' OR r.access <> 'hidden'
           OR EXISTS (SELECT 1 FROM chat_room_members x WHERE x.room_id = r.id AND x.user_id = m.user_id))`.execute(
    db,
  );
  const r = rows[0];
  return r ? record(r) : null;
}

/** The caller enters the room: the org's rooms are open to its members, the others to the room's members. */
export const mayEnter = (r: RoomRecord): boolean => r.access === 'org' || r.isMember;
/** The caller manages the room: its creator and the org admins. */
export const mayManageRoom = (r: RoomRecord, userId: string): boolean =>
  r.role === 'admin' || (r.createdBy ?? '').toLowerCase() === userId.toLowerCase();

export class RoomNameTakenError extends Error {}
export class RoomLimitError extends Error {}

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === '23505';

async function setMembers(db: Database, orgId: string, roomId: string, memberIds: readonly string[]) {
  const ids = [...new Set(memberIds.map((i) => i.toLowerCase()))];
  await sql`DELETE FROM chat_room_members WHERE room_id = ${roomId}::uuid AND NOT (user_id = ANY(${ids}::uuid[]))`.execute(
    db,
  );
  if (ids.length === 0) return;
  await sql`INSERT INTO chat_room_members (org_id, room_id, user_id)
    SELECT ${orgId}::uuid, ${roomId}::uuid, u FROM unnest(${ids}::uuid[]) AS u
    ON CONFLICT (room_id, user_id) DO NOTHING`.execute(db);
}

export async function createRoomRow(
  db: Database,
  orgId: string,
  createdBy: string,
  input: { name: string; access: ChatRoomAccess; memberIds: readonly string[]; limit: number | null },
): Promise<string> {
  try {
    return await db.transaction().execute(async (trx) => {
      // One creation at a time per org: the count below is then the true one.
      await sql`SELECT 1 FROM chat_orgs WHERE id = ${orgId}::uuid FOR UPDATE`.execute(trx);
      const { rows: n } = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM chat_rooms WHERE org_id = ${orgId}::uuid`.execute(trx);
      if ((n[0]?.n ?? 0) >= CHAT_ROOMS_PER_ORG) throw new RoomLimitError();
      const { rows } = await sql<{ id: string }>`
        INSERT INTO chat_rooms (org_id, name, access, max_participants, created_by)
        VALUES (${orgId}::uuid, ${input.name}, ${input.access}, ${input.limit}, ${createdBy}::uuid)
        RETURNING id`.execute(trx);
      const id = (rows[0] as { id: string }).id;
      if (input.access !== 'org') await setMembers(trx, orgId, id, [...input.memberIds, createdBy]);
      return id;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new RoomNameTakenError();
    throw err;
  }
}

export async function updateRoomRow(
  db: Database,
  room: RoomRecord,
  change: { name?: string; access?: ChatRoomAccess; memberIds?: readonly string[]; limit?: number | null },
): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      const access = change.access ?? room.access;
      await sql`UPDATE chat_rooms SET
          name = ${change.name ?? room.name},
          access = ${access},
          max_participants = ${change.limit === undefined ? room.limit : change.limit}
        WHERE id = ${room.id}::uuid AND org_id = ${room.orgId}::uuid`.execute(trx);
      if (access === 'org') {
        await sql`DELETE FROM chat_room_members WHERE room_id = ${room.id}::uuid`.execute(trx);
      } else if (change.memberIds || change.access) {
        // The creator stays in the room they made.
        const next = [...(change.memberIds ?? room.memberIds), ...(room.createdBy ? [room.createdBy] : [])];
        await setMembers(trx, room.orgId, room.id, next);
      }
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new RoomNameTakenError();
    throw err;
  }
}

export async function deleteRoomRow(db: Database, orgId: string, roomId: string): Promise<boolean> {
  const { rows } = await sql`DELETE FROM chat_rooms
    WHERE id = ${roomId}::uuid AND org_id = ${orgId}::uuid RETURNING id`.execute(db);
  return rows.length > 0;
}

export type Entry = { orgId: string; roomId: string; userId: string };

/**
 * Which of these people have no access to their room now: the person or the room is gone, the person left the
 * org, or the room is closed to them. The one source of "may be in this room", used on every check.
 */
export async function withoutAccess(db: Database, entries: readonly Entry[]): Promise<Set<string>> {
  if (entries.length === 0) return new Set();
  const { rows } = await sql<{ room_id: string; user_id: string }>`
    SELECT p.room_id, p.user_id
    FROM unnest(${entries.map((e) => e.roomId)}::uuid[], ${entries.map((e) => e.userId)}::uuid[],
                ${entries.map((e) => e.orgId)}::uuid[]) AS p(room_id, user_id, org_id)
    WHERE NOT EXISTS (
      SELECT 1 FROM chat_rooms r
      JOIN chat_org_members m ON m.org_id = r.org_id AND m.user_id = p.user_id
      WHERE r.id = p.room_id AND r.org_id = p.org_id
        AND (r.access = 'org' OR EXISTS (
          SELECT 1 FROM chat_room_members x WHERE x.room_id = r.id AND x.user_id = p.user_id)))`.execute(db);
  return new Set(rows.map((r) => `${r.room_id}:${r.user_id}`));
}

const accessKey = (e: { roomId: string; userId: string }) => `${e.roomId}:${e.userId}`;

/** The limit of a room, `undefined` when it does not exist. */
async function limitOf(db: Database, orgId: string, roomId: string): Promise<number | null | undefined> {
  const { rows } = await sql<{ max_participants: number | null }>`
    SELECT max_participants FROM chat_rooms WHERE id = ${roomId}::uuid AND org_id = ${orgId}::uuid`.execute(
    db,
  );
  return rows[0] ? rows[0].max_participants : undefined;
}

// -- In memory -------------------------------------------------------------------------------------------

type Live = {
  identity: string;
  sid: string;
  kind: 'member' | 'bot';
  userId: string | null;
  name: string;
  joinedAtMs: number;
  tracks: Map<string, { microphone: boolean; screen: boolean; muted: boolean }>;
  /** Tracks reported gone: a late `track_published` of one is ignored. */
  deadTracks: Set<string>;
};

type LiveRoom = { orgId: string; people: Map<string, Live> };

const live = (p: LiveKitParticipant, nowMs: number): Live => {
  const identity = p.identity;
  const member = isMemberIdentity(identity);
  const entry: Live = {
    identity,
    sid: p.sid,
    kind: member ? 'member' : 'bot',
    userId: member ? identity.toLowerCase() : null,
    name: p.name || identity,
    joinedAtMs: p.joinedAt > 0 ? p.joinedAt * 1000 : nowMs,
    tracks: new Map(),
    deadTracks: new Set(),
  };
  for (const t of p.tracks) setTrack(entry, t);
  return entry;
};

function setTrack(entry: Live, t: LiveKitTrack): void {
  if (entry.deadTracks.has(t.sid)) return;
  entry.tracks.set(t.sid, { microphone: isMicrophone(t.source), screen: isScreen(t.source), muted: t.muted });
}

const isMuted = (e: Live): boolean => ![...e.tracks.values()].some((t) => t.microphone && !t.muted);
const isSharing = (e: Live): boolean => [...e.tracks.values()].some((t) => t.screen && !t.muted);

const shown = (e: Live): ChatRoomParticipant => ({
  identity: e.identity,
  kind: e.kind,
  userId: e.userId,
  name: e.name,
  joinedAt: new Date(e.joinedAtMs).toISOString(),
  muted: isMuted(e),
  sharingScreen: isSharing(e),
});

/** What a room shows of its people, to tell whether a reading changed anything. */
const signature = (room: LiveRoom | undefined): string =>
  room
    ? [...room.people.values()]
        .map((e) => `${e.identity}|${e.sid}|${isMuted(e)}|${isSharing(e)}`)
        .sort()
        .join(';')
    : '';

export class RoomFullError extends Error {}

export type RoomsDeps = {
  db: Database;
  hub: Pick<WsHub, 'send'>;
  log: Logger;
  config: LiveKitConfig | null;
  /** The calls to LiveKit; made from `config` when absent. */
  api?: LiveKitApi;
  now?: () => number;
  reconcileMs?: number;
  /** Reading period while a room has people in it. */
  busyMs?: number;
  eventMs?: number;
};

export type Rooms = ReturnType<typeof createRooms>;

export function createRooms(deps: RoomsDeps) {
  const { db, log, config } = deps;
  const now = deps.now ?? Date.now;
  const eventMs = deps.eventMs ?? ROOMS_EVENT_MS;
  const api = deps.api ?? (config ? new LiveKitApi(config, { now }) : null);
  const rooms = new Map<string, LiveRoom>();
  /** Rooms a webhook changed since a reading of LiveKit began: that reading does not replace them. */
  const touched = new Map<string, number>();
  /** Who holds a token not used yet, by room: counted against the limit. */
  const pending = new Map<string, Map<string, number>>();
  const tombstones = new Map<string, number>();
  const events = new Map<string, { last: number; timer: ReturnType<typeof setTimeout> | null }>();
  const chains = new Map<string, Promise<unknown>>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let reading: Promise<void> | null = null;
  let stopped = false;
  let reachable = true;

  const enabled = config !== null && api !== null;
  const requireApi = (): LiveKitApi => {
    if (!api) throw new LiveKitError('LiveKit is not set up');
    return api;
  };

  /** Runs `fn` after what was queued on `key`, so two joins of one room never count the same free place. */
  function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (chains.get(key) ?? Promise.resolve()).then(fn);
    const tail = run.catch(() => undefined);
    chains.set(key, tail);
    void tail.then(() => {
      if (chains.get(key) === tail) chains.delete(key);
    });
    return run;
  }

  // -- Events to the web ---------------------------------------------------------------------------------

  async function sendRooms(orgId: string): Promise<void> {
    try {
      for (const id of await orgMemberUserIds(db, orgId)) {
        try {
          deps.hub.send(id, { type: 'chat', kind: 'rooms' });
        } catch (err) {
          log.warn({ err }, 'rooms event not sent');
        }
      }
    } catch (err) {
      log.warn({ err, orgId }, 'rooms event not sent');
    }
  }

  /** Tells the org's members to read the rooms again: at most one event a second, the last change always sent. */
  function changed(orgId: string): void {
    if (stopped) return;
    const state = events.get(orgId) ?? { last: 0, timer: null };
    events.set(orgId, state);
    if (state.timer) return; // the pending event will carry this change too
    const wait = state.last + eventMs - now();
    if (wait <= 0) {
      state.last = now();
      void sendRooms(orgId);
      return;
    }
    state.timer = setTimeout(() => {
      state.timer = null;
      state.last = now();
      void sendRooms(orgId);
    }, wait);
    state.timer.unref?.();
  }

  // -- Memory --------------------------------------------------------------------------------------------

  const roomOf = (roomId: string): LiveRoom | undefined => rooms.get(roomId.toLowerCase());
  const touch = (roomId: string) => touched.set(roomId.toLowerCase(), now());

  function bury(sid: string): void {
    if (!sid) return;
    const t = now();
    tombstones.set(sid, t + TOMBSTONE_MS);
    if (tombstones.size > TOMBSTONES_MAX)
      for (const [k, until] of tombstones) if (until < t) tombstones.delete(k);
  }
  const buried = (sid: string): boolean => {
    const until = tombstones.get(sid);
    return until !== undefined && until >= now();
  };

  function remember(orgId: string, roomId: string, entry: Live): void {
    const key = roomId.toLowerCase();
    const room = rooms.get(key) ?? { orgId, people: new Map() };
    room.people.set(entry.identity.toLowerCase(), entry);
    rooms.set(key, room);
  }

  function forget(roomId: string, identity: string): Live | undefined {
    const room = roomOf(roomId);
    const entry = room?.people.get(identity.toLowerCase());
    if (!room || !entry) return undefined;
    room.people.delete(identity.toLowerCase());
    if (room.people.size === 0) rooms.delete(roomId.toLowerCase());
    return entry;
  }

  /** Disconnects someone and forgets them. LiveKit not answering is logged, not thrown. */
  async function eject(orgId: string, roomId: string, identity: string, why: string): Promise<void> {
    const entry = forget(roomId, identity);
    if (entry) bury(entry.sid);
    touch(roomId);
    try {
      await requireApi().removeParticipant(livekitRoomName(orgId, roomId), identity);
    } catch (err) {
      log.warn({ err, roomId, why }, 'participant not removed from LiveKit');
    }
    changed(orgId);
  }

  /** Whoever is in the room and no longer may be, out. */
  async function recheck(): Promise<void> {
    if (!enabled) return;
    const people: Array<Entry & { identity: string }> = [];
    for (const [roomId, room] of rooms) {
      for (const e of room.people.values()) {
        if (e.userId) people.push({ orgId: room.orgId, roomId, userId: e.userId, identity: e.identity });
      }
    }
    const lost = await withoutAccess(db, people);
    const gone = people.filter((p) => lost.has(accessKey(p)));
    const emptied = new Set<string>();
    await Promise.all(
      gone.map(async (p) => {
        await eject(p.orgId, p.roomId, p.identity, 'access lost');
        emptied.add(`${p.orgId}:${p.roomId}`);
      }),
    );
    // A room that is gone altogether is closed in LiveKit as well (a bot or a late arrival may still be in it).
    for (const key of emptied) {
      const [orgId, roomId] = key.split(':') as [string, string];
      if ((await limitOf(db, orgId, roomId)) === undefined) {
        await requireApi()
          .deleteRoom(livekitRoomName(orgId, roomId))
          .catch((err) => log.warn({ err, roomId }, 'room not closed in LiveKit'));
      }
    }
  }

  /** Someone's account lost every access (sessions ended): out of every room they are in. */
  async function evictUser(userId: string): Promise<void> {
    if (!enabled) return;
    const id = userId.toLowerCase();
    const where: Array<[string, string]> = [];
    for (const [roomId, room] of rooms) if (room.people.has(id)) where.push([room.orgId, roomId]);
    await Promise.all(where.map(([orgId, roomId]) => eject(orgId, roomId, id, 'sessions ended')));
  }

  /** The room is deleted: its people are disconnected and it is closed in LiveKit. */
  async function closeRoom(orgId: string, roomId: string): Promise<void> {
    if (!enabled) return;
    rooms.delete(roomId.toLowerCase());
    pending.delete(roomId.toLowerCase());
    touch(roomId);
    try {
      await requireApi().deleteRoom(livekitRoomName(orgId, roomId));
    } catch (err) {
      log.warn({ err, roomId }, 'room not closed in LiveKit');
    }
    changed(orgId);
  }

  // -- Webhook -------------------------------------------------------------------------------------------

  /** A member (or a bot) the webhook says is in a room: kept, or sent out when they should not be there. */
  async function arrived(orgId: string, roomId: string, p: LiveKitParticipant): Promise<Live | null> {
    if (buried(p.sid)) return null;
    const bot = isBotIdentity(p.identity);
    if (!bot && !isMemberIdentity(p.identity)) {
      await eject(orgId, roomId, p.identity, 'unknown identity');
      return null;
    }
    const limit = await limitOf(db, orgId, roomId);
    if (limit === undefined) {
      await eject(orgId, roomId, p.identity, 'room gone');
      return null;
    }
    if (!bot) {
      // The token of someone removed is renewed by LiveKit itself: the access is read again on every arrival.
      const lost = await withoutAccess(db, [{ orgId, roomId, userId: p.identity.toLowerCase() }]);
      if (lost.size > 0) {
        await eject(orgId, roomId, p.identity, 'no access');
        return null;
      }
    }
    if (buried(p.sid)) return null; // it left while the access was being read
    const entry = live(p, now());
    // The same sid is the same connection: its arrival time and tracks are kept.
    const known = roomOf(roomId)?.people.get(p.identity.toLowerCase());
    if (known && known.sid === p.sid) return known;
    remember(orgId, roomId, entry);
    const count = roomOf(roomId)?.people.size ?? 0;
    if (count > (limit ?? CHAT_ROOM_LIMIT_MAX)) {
      await eject(orgId, roomId, p.identity, 'room full');
      return null;
    }
    // One room at a time: the newest wins.
    for (const [otherId, other] of [...rooms]) {
      if (otherId === roomId.toLowerCase() || !other.people.has(p.identity.toLowerCase())) continue;
      await eject(other.orgId, otherId, p.identity, 'joined another room');
    }
    return entry;
  }

  /** One verified webhook event. Never throws: the caller answers 200 and LiveKit does not retry. */
  async function handleEvent(ev: WebhookEvent): Promise<void> {
    if (!enabled || !EVENTS.has(ev.event)) return;
    const name = parseLivekitRoomName(ev.room);
    if (!name) return;
    const { orgId, roomId } = name;
    touch(roomId);
    const p = ev.participant;
    switch (ev.event) {
      case 'participant_joined': {
        if (!p) return;
        if (await arrived(orgId, roomId, p)) changed(orgId);
        return;
      }
      case 'participant_left':
      case 'participant_connection_aborted': {
        if (!p) return;
        bury(p.sid);
        const known = roomOf(roomId)?.people.get(p.identity.toLowerCase());
        // A departure of an older connection of the same identity (another device) leaves the new one in place.
        if (known && (known.sid === p.sid || p.sid === '')) {
          forget(roomId, p.identity);
          changed(orgId);
        }
        return;
      }
      case 'track_published':
      case 'track_unpublished': {
        if (!p) return;
        let entry = roomOf(roomId)?.people.get(p.identity.toLowerCase());
        if (!entry) {
          // Its arrival was lost or has not come yet: it is checked like an arrival.
          entry = (await arrived(orgId, roomId, p)) ?? undefined;
          if (!entry) return;
        }
        if (entry.sid !== p.sid && p.sid !== '') return; // another connection of the identity
        const t = ev.track;
        if (!t) return;
        if (ev.event === 'track_published') setTrack(entry, t);
        else {
          entry.tracks.delete(t.sid);
          entry.deadTracks.add(t.sid);
        }
        changed(orgId);
        return;
      }
      case 'room_finished': {
        if (rooms.delete(roomId.toLowerCase())) changed(orgId);
        return;
      }
    }
  }

  // -- Reading LiveKit -----------------------------------------------------------------------------------

  /**
   * Reads every LiveKit room of ours and replaces what is in memory: a missed webhook is made good, and whoever has
   * no access, or is in two rooms, is sent out. A room a webhook changed during the reading keeps its memory (the
   * next reading settles it). LiveKit not answering empties the memory: nobody is shown.
   */
  async function readAll(): Promise<void> {
    if (!enabled) return;
    const started = now();
    const mine = requireApi();
    const next = new Map<string, LiveRoom>();
    try {
      const names = (await mine.listRooms()).flatMap((r) => {
        const n = parseLivekitRoomName(r.name);
        return n && r.numParticipants > 0 ? [n] : [];
      });
      for (const n of names) {
        const people = await mine.listParticipants(livekitRoomName(n.orgId, n.roomId));
        const room: LiveRoom = { orgId: n.orgId, people: new Map() };
        for (const p of people) {
          if (!isMemberIdentity(p.identity) && !isBotIdentity(p.identity)) continue;
          const entry = live(p, now());
          const kept = roomOf(n.roomId)?.people.get(p.identity.toLowerCase());
          if (kept && kept.sid === p.sid) entry.joinedAtMs = kept.joinedAtMs;
          room.people.set(p.identity.toLowerCase(), entry);
        }
        if (room.people.size > 0) next.set(n.roomId.toLowerCase(), room);
      }
    } catch (err) {
      if (reachable) log.warn({ err }, 'LiveKit does not answer: voice rooms show nobody');
      reachable = false;
      const orgs = new Set([...rooms.values()].map((r) => r.orgId));
      rooms.clear();
      for (const orgId of orgs) changed(orgId);
      return;
    }
    if (!reachable) log.info('LiveKit answers again');
    reachable = true;
    const before = new Map([...rooms].map(([id, room]) => [id, signature(room)]));
    for (const [id, room] of next) {
      if ((touched.get(id) ?? 0) > started) continue; // a webhook came meanwhile
      rooms.set(id, room);
    }
    for (const id of [...rooms.keys()]) {
      if (!next.has(id) && (touched.get(id) ?? 0) <= started) rooms.delete(id);
    }
    for (const [id, at] of touched) if (at <= started) touched.delete(id);
    // Access, and one room at a time, of what was read.
    await recheck();
    await oneRoomEach();
    const orgs = new Set<string>();
    for (const id of new Set([...before.keys(), ...rooms.keys()])) {
      const room = roomOf(id);
      if ((before.get(id) ?? '') !== signature(room)) {
        const orgId = room?.orgId ?? next.get(id)?.orgId;
        if (orgId) orgs.add(orgId);
      }
    }
    for (const orgId of orgs) changed(orgId);
  }

  /** Someone found in two rooms stays in the one they entered last. */
  async function oneRoomEach(): Promise<void> {
    const seen = new Map<string, Array<{ roomId: string; orgId: string; at: number }>>();
    for (const [roomId, room] of rooms) {
      for (const e of room.people.values()) {
        if (!e.userId) continue;
        const list = seen.get(e.userId) ?? [];
        list.push({ roomId, orgId: room.orgId, at: e.joinedAtMs });
        seen.set(e.userId, list);
      }
    }
    for (const [userId, list] of seen) {
      if (list.length < 2) continue;
      list.sort((a, b) => b.at - a.at);
      for (const old of list.slice(1)) await eject(old.orgId, old.roomId, userId, 'in two rooms');
    }
  }

  function reconcile(): Promise<void> {
    if (!reading) {
      reading = readAll()
        .catch((err) => log.error({ err }, 'voice rooms not read from LiveKit'))
        .finally(() => {
          reading = null;
        });
    }
    return reading;
  }

  function participants(roomId: string): ChatRoomParticipant[] {
    const room = roomOf(roomId);
    if (!room) return [];
    return [...room.people.values()].sort((a, b) => a.joinedAtMs - b.joinedAtMs).map(shown);
  }

  return {
    /** LiveKit is set up (`features.rooms`). */
    enabled,
    /** Reads LiveKit now, then every 30 seconds. */
    start(): void {
      if (!enabled || timer) return;
      stopped = false;
      void reconcile();
      const slow = deps.reconcileMs ?? ROOMS_RECONCILE_MS;
      const busy = Math.min(deps.busyMs ?? ROOMS_BUSY_RECONCILE_MS, slow);
      const every = Math.max(1, Math.round(slow / busy));
      let ticks = 0;
      timer = setInterval(() => {
        // Cheap: with every room empty (nothing in memory) LiveKit is read only at the slow period.
        ticks += 1;
        if (ticks < every && rooms.size === 0) return;
        if (ticks >= every) ticks = 0;
        void reconcile();
      }, busy);
      timer.unref?.();
    },
    async stop(): Promise<void> {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      for (const s of events.values()) if (s.timer) clearTimeout(s.timer);
      events.clear();
      await reading;
    },
    reconcile,
    recheck,
    evictUser,
    closeRoom,
    handleEvent,
    /** Tells the org's members that the rooms changed (a room made, changed or deleted). */
    changed,

    /** Who is in the room now, by arrival; nobody when LiveKit does not answer. */
    participants,

    /** The `ChatRoom` the caller sees. */
    present(r: RoomRecord, userId: string): ChatRoom {
      const canJoin = mayEnter(r);
      const canManage = mayManageRoom(r, userId);
      return {
        id: r.id,
        name: r.name,
        access: r.access,
        limit: r.limit,
        createdBy: r.createdBy,
        canJoin,
        canManage,
        // A manager sees the members to change them; a caller who may not enter sees no one.
        memberIds: r.access !== 'org' && (canJoin || canManage) ? r.memberIds : [],
        participants: canJoin ? participants(r.id) : [],
      };
    },

    /**
     * A join token. LiveKit is asked who is in the room (the answer is the count against the limit, and a
     * LiveKit that does not answer is a `LiveKitError`), the person leaves the room they were in, and the place is
     * held for the minute the token lives. Two joins of one room never take the same last place.
     */
    join(room: RoomRecord, user: { id: string; name: string }): Promise<ChatRoomJoin> {
      return serial(`join:${room.id}`, async () => {
        const mine = requireApi();
        const cfg = config as LiveKitConfig;
        const lk = livekitRoomName(room.orgId, room.id);
        const identity = user.id.toLowerCase();
        const inside = (await mine.listParticipants(lk)).map((p) => p.identity.toLowerCase());
        const held = pending.get(room.id.toLowerCase()) ?? new Map<string, number>();
        const t = now();
        for (const [who, until] of held) if (until < t) held.delete(who);
        const taken = new Set([...inside, ...held.keys()]);
        taken.delete(identity);
        if (taken.size >= (room.limit ?? CHAT_ROOM_LIMIT_MAX)) throw new RoomFullError();
        // Best effort: LiveKit makes a room on the first join anyway; this only gives it the hard cap.
        await mine
          .createRoom(lk, CHAT_ROOM_LIMIT_MAX)
          .catch((err) => log.warn({ err }, 'LiveKit room not made'));
        for (const [otherId, other] of [...rooms]) {
          if (otherId === room.id.toLowerCase() || !other.people.has(identity)) continue;
          await eject(other.orgId, otherId, identity, 'joined another room');
        }
        for (const [otherId, other] of pending) if (otherId !== room.id.toLowerCase()) other.delete(identity);
        held.set(identity, t + PENDING_MS);
        pending.set(room.id.toLowerCase(), held);
        const token = joinToken(cfg, { identity, name: user.name }, lk, Math.floor(t / 1000));
        return { url: cfg.publicUrl, token, identity };
      });
    },

    /** Mutes the microphone of someone in the room; false when they are not in it. */
    async mute(orgId: string, roomId: string, identity: string): Promise<boolean> {
      const mine = requireApi();
      const lk = livekitRoomName(orgId, roomId);
      const p = (await mine.listParticipants(lk)).find(
        (x) => x.identity.toLowerCase() === identity.toLowerCase(),
      );
      if (!p) return false;
      for (const t of p.tracks) {
        if (isMicrophone(t.source) && !t.muted) await mine.mutePublishedTrack(lk, p.identity, t.sid);
      }
      const entry = roomOf(roomId)?.people.get(p.identity.toLowerCase());
      if (entry) {
        for (const t of entry.tracks.values()) if (t.microphone) t.muted = true;
        changed(orgId);
      }
      return true;
    },

    /** Takes someone out of the room; false when they are not in it. */
    async kick(orgId: string, roomId: string, identity: string): Promise<boolean> {
      const mine = requireApi();
      const was = forget(roomId, identity);
      if (was) bury(was.sid);
      touch(roomId);
      const removed = await mine.removeParticipant(livekitRoomName(orgId, roomId), identity);
      changed(orgId);
      return removed || was !== undefined;
    },
  };
}
