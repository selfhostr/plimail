// The voice rooms of the team chat (specs/api/chat-rooms.md): the rooms in Postgres, who is in each one in memory,
// fed by LiveKit's webhooks and read again from LiveKit at start and every 30 seconds, the join tokens, and the
// removal of whoever loses access. LiveKit down never breaks the chat: a room then shows nobody, and only the
// routes that need LiveKit answer 502.

import { createHmac } from 'node:crypto';
import {
  CHAT_BOTS_PER_ORG,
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
import type { SessionEnd, WsHub } from '../ws/hub.ts';
import {
  BOT_ATTRIBUTE,
  isCamera,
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
  SESSION_ATTRIBUTE,
  type WebhookEvent,
} from './livekit.ts';
import { admit, holdMaker, holdOrg, holdPeople, orgAdminIds, withAdmins } from './people.ts';

export const ROOMS_RECONCILE_MS = 30_000;
/**
 * While someone is in a room LiveKit is read this often: it sends no webhook when a microphone is muted, so this is
 * the longest a `muted` flag lags. With every room empty only the slow reading above runs.
 */
export const ROOMS_BUSY_RECONCILE_MS = 3_000;
/** At most one `rooms` event per organisation in this time; the last change is always sent. */
export const ROOMS_EVENT_MS = 1_000;
/** A token is good for 60 seconds: the place it holds is kept that long. */
const PENDING_MS = 60_000;
/** A participant that left stays remembered this long, to ignore an event that arrives after its departure. */
const TOMBSTONE_MS = 2 * 60_000;
const TOMBSTONES_MAX = 5_000;
/** After a call to LiveKit failed, joins answer 502 at once for this long. */
const DOWN_MS = 5_000;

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
/** The LiveKit identity of a bot, and the bot id of such an identity. */
export const botIdentity = (botId: string): string => `bot:${botId.toLowerCase()}`;
const botIdOf = (identity: string): string => identity.slice(4).toLowerCase();
/** The bot id of an identity when it is a UUID (the only ones we issue), else null. */
const botUuid = (identity: string): string | null =>
  UUID.test(botIdOf(identity)) ? botIdOf(identity) : null;
/** A bot that is alone in its room (nobody else there) is taken out after this long. */
export const BOT_ALONE_MS = 5 * 60_000;
/** A bot that left (a dropped connection) may come back on its token for this long; later it needs a new command. */
export const BOT_RECONNECT_MS = 30_000;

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
  /** The caller is an external person (specs/api/chat.md#external-people): never told, decides what they may do. */
  external: boolean;
  /** The caller is one of the room's members. */
  isMember: boolean;
  /** The caller took it off their list (specs/api/chat.md#mute-and-hide). */
  hidden: boolean;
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
  external: boolean;
  is_member: boolean;
  is_hidden: boolean;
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
  external: r.external,
  isMember: r.is_member,
  hidden: r.is_hidden,
  memberIds: r.member_ids ?? [],
});

/**
 * SQL condition: the person `p` (of `chat_org_people`, with their row `m` of `chat_org_members` or none) sees the room
 * `r`: a member of the org the ones that are not hidden, an org admin them all, and anyone, an external person too,
 * those they were put in. An external person is never in a room open to the org.
 */
const seesRoom = sql`((m.user_id IS NOT NULL AND (m.role = 'admin' OR r.access <> 'hidden'))
  OR (r.access <> 'org' AND EXISTS (SELECT 1 FROM chat_room_members x WHERE x.room_id = r.id AND x.user_id = p.user_id)))`;
/** The same for entering it: a room open to the org is for its members, any other for those who are in it. */
const entersRoom = sql`((m.user_id IS NOT NULL AND r.access = 'org')
  OR (r.access <> 'org' AND EXISTS (SELECT 1 FROM chat_room_members x WHERE x.room_id = r.id AND x.user_id = p.user_id)))`;
const PERSON = sql`chat_org_people p LEFT JOIN chat_org_members m ON m.org_id = p.org_id AND m.user_id = p.user_id`;
const ROOM_COLUMNS = sql`r.id, r.org_id, r.name, r.access, r.max_participants, r.created_by,
  coalesce(m.role, 'member') AS role, (m.user_id IS NULL) AS external,
  EXISTS (SELECT 1 FROM chat_room_members x WHERE x.room_id = r.id AND x.user_id = p.user_id) AS is_member,
  EXISTS (SELECT 1 FROM chat_room_hidden h WHERE h.room_id = r.id AND h.user_id = p.user_id) AS is_hidden,
  (SELECT array_agg(x.user_id::text ORDER BY x.user_id) FROM chat_room_members x WHERE x.room_id = r.id) AS member_ids`;

/** The caller's rooms of their org (`seesRoom`). */
export async function listRoomRecords(db: Database, userId: string): Promise<RoomRecord[]> {
  const { rows } = await sql<Row>`
    SELECT ${ROOM_COLUMNS} FROM ${PERSON} JOIN chat_rooms r ON r.org_id = p.org_id
    WHERE p.user_id = ${userId}::uuid AND ${seesRoom}
    ORDER BY lower(r.name), r.id`.execute(db);
  return rows.map(record);
}

/** One room the caller may see (a hidden one is invisible to who is not in it, an org admin apart), or null. */
export async function roomRecord(db: Database, userId: string, roomId: string): Promise<RoomRecord | null> {
  const { rows } = await sql<Row>`
    SELECT ${ROOM_COLUMNS} FROM ${PERSON} JOIN chat_rooms r ON r.org_id = p.org_id
    WHERE p.user_id = ${userId}::uuid AND r.id = ${roomId}::uuid AND ${seesRoom}`.execute(db);
  const r = rows[0];
  return r ? record(r) : null;
}

/** The caller enters the room: the org's rooms are open to its members, the others to the room's members. */
export const mayEnter = (r: RoomRecord): boolean => (r.access === 'org' ? !r.external : r.isMember);
/** The caller manages the room: the org admins, and its creator while they may enter it. */
export const mayManageRoom = (r: RoomRecord, userId: string): boolean =>
  !r.external &&
  (r.role === 'admin' || (mayEnter(r) && (r.createdBy ?? '').toLowerCase() === userId.toLowerCase()));

/** Who sees the room now (`seesRoom`). */
export async function viewersOf(db: Database, roomId: string): Promise<string[]> {
  const { rows } = await sql<{ user_id: string }>`
    SELECT p.user_id FROM ${PERSON} JOIN chat_rooms r ON r.org_id = p.org_id
    WHERE r.id = ${roomId}::uuid AND ${seesRoom}`.execute(db);
  return rows.map((r) => r.user_id);
}

/** The external people an admin put in the room. */
export async function externalsIn(db: Database, roomId: string): Promise<string[]> {
  const { rows } = await sql<{ user_id: string }>`
    SELECT x.user_id FROM chat_room_members x JOIN chat_org_people p ON p.user_id = x.user_id AND p.external
    WHERE x.room_id = ${roomId}::uuid`.execute(db);
  return rows.map((r) => r.user_id);
}

export class RoomNameTakenError extends Error {}
export class RoomLimitError extends Error {}

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === '23505';

async function memberIdsOf(db: Database, roomId: string): Promise<string[]> {
  const { rows } = await sql<{ user_id: string }>`
    SELECT user_id FROM chat_room_members WHERE room_id = ${roomId}::uuid`.execute(db);
  return rows.map((r) => r.user_id);
}

async function setMembers(
  db: Database,
  orgId: string,
  roomId: string,
  memberIds: readonly string[],
  externals: boolean,
) {
  const ids = [...new Set(memberIds.map((i) => i.toLowerCase()))];
  // Who is taken out of the room loses what they chose for it (their list, `chat_room_hidden`).
  await sql`WITH gone AS (
      DELETE FROM chat_room_members WHERE room_id = ${roomId}::uuid AND NOT (user_id = ANY(${ids}::uuid[]))
      RETURNING user_id)
    DELETE FROM chat_room_hidden h USING gone
    WHERE h.room_id = ${roomId}::uuid AND h.user_id = gone.user_id`.execute(db);
  await addMembers(db, orgId, roomId, ids, externals);
}

/**
 * Whoever of `ids` is not in the org (a creator who left it) is passed over: the room cannot hold them. An external
 * person who is not in it yet needs `externals` (ExternalRefusedError otherwise).
 */
async function addMembers(
  db: Database,
  orgId: string,
  roomId: string,
  ids: readonly string[],
  externals: boolean,
) {
  const those = await admit(db, orgId, ids, externals, () => memberIdsOf(db, roomId));
  if (those.length === 0) return;
  await sql`INSERT INTO chat_room_members (org_id, room_id, user_id)
    SELECT ${orgId}::uuid, ${roomId}::uuid, u FROM unnest(${those}::uuid[]) AS u
    ON CONFLICT (room_id, user_id) DO NOTHING`.execute(db);
}

export async function createRoomRow(
  db: Database,
  orgId: string,
  createdBy: string,
  input: { name: string; access: ChatRoomAccess; memberIds: readonly string[]; limit: number | null },
  /** The caller may put external people in it (organisation admins). */
  externals = false,
): Promise<string> {
  try {
    return await db.transaction().execute(async (trx) => {
      // One creation at a time per org: the count below is then the true one.
      await sql`SELECT 1 FROM chat_orgs WHERE id = ${orgId}::uuid FOR UPDATE`.execute(trx);
      await holdMaker(trx, orgId, createdBy);
      const { rows: n } = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM chat_rooms WHERE org_id = ${orgId}::uuid`.execute(trx);
      if ((n[0]?.n ?? 0) >= CHAT_ROOMS_PER_ORG) throw new RoomLimitError();
      const { rows } = await sql<{ id: string }>`
        INSERT INTO chat_rooms (org_id, name, access, max_participants, created_by)
        VALUES (${orgId}::uuid, ${input.name}, ${input.access}, ${input.limit}, ${createdBy}::uuid)
        RETURNING id`.execute(trx);
      const id = (rows[0] as { id: string }).id;
      if (input.access !== 'org') {
        const admins = await orgAdminIds(trx, orgId);
        await setMembers(trx, orgId, id, withAdmins([...input.memberIds, createdBy], admins, []), externals);
      }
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
  externals = false,
): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      await holdOrg(trx, room.orgId);
      // The people before the room, as everywhere (holdOrg).
      const creators = room.createdBy ? [room.createdBy] : [];
      const admins = await orgAdminIds(trx, room.orgId);
      await holdPeople(trx, room.orgId, [...(change.memberIds ?? []), ...creators, ...admins]);
      // What the change leaves out stays as it is now, not as the request read it: a rename sent while someone
      // else closes the room must not open it again. So for its creator: they may have become external meanwhile.
      const { rows } = await sql<Pick<Row, 'name' | 'access' | 'max_participants' | 'created_by'>>`
        SELECT name, access, max_participants, created_by FROM chat_rooms
        WHERE id = ${room.id}::uuid AND org_id = ${room.orgId}::uuid FOR UPDATE`.execute(trx);
      const current = rows[0];
      if (!current) return;
      const access = change.access ?? current.access;
      await sql`UPDATE chat_rooms SET
          name = ${change.name ?? current.name},
          access = ${access},
          max_participants = ${change.limit === undefined ? current.max_participants : change.limit}
        WHERE id = ${room.id}::uuid AND org_id = ${room.orgId}::uuid`.execute(trx);
      if (access === 'org') {
        await sql`DELETE FROM chat_room_members WHERE room_id = ${room.id}::uuid`.execute(trx);
      } else {
        // The creator stays in the room they made; one who is out of it (they had left the org) is not put back.
        const inside = await memberIdsOf(trx, room.id);
        const creator =
          current.created_by && (current.access === 'org' || inside.includes(current.created_by))
            ? [current.created_by]
            : [];
        if (change.memberIds) {
          const ids = withAdmins([...change.memberIds, ...creator], admins, inside);
          await setMembers(trx, room.orgId, room.id, ids, externals);
        } else if (change.access) {
          await addMembers(trx, room.orgId, room.id, [...new Set([...creator, ...admins])], false);
        }
      }
      // A room that is no longer there for someone keeps nothing of them.
      await sql`DELETE FROM chat_room_hidden h WHERE h.room_id = ${room.id}::uuid AND NOT EXISTS (
        SELECT 1 FROM ${PERSON} JOIN chat_rooms r ON r.org_id = p.org_id
        WHERE r.id = h.room_id AND p.user_id = h.user_id AND ${seesRoom})`.execute(trx);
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
      LEFT JOIN chat_org_members m ON m.org_id = r.org_id AND m.user_id = p.user_id
      WHERE r.id = p.room_id AND r.org_id = p.org_id AND ${entersRoom})`.execute(db);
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
  /** The opaque reference of the session this call belongs to (the token's attribute); null when it has none. */
  sref: string | null;
  /** A bot's reference of the token it holds (the token's attribute `b`); null when it has none. */
  bref: string | null;
  joinedAtMs: number;
  /** When this API first heard of the connection: orders two connections that LiveKit dates in the same second. */
  seenMs: number | null;
  /** Read from LiveKit itself (a reading), not only from a webhook: its session reference is then final. */
  confirmed: boolean;
  tracks: Map<string, { microphone: boolean; screen: boolean; camera: boolean; muted: boolean }>;
  /** The person turned their sound off (told by their own session, `setDeafened`); lives with this connection. */
  deafened: boolean;
  /** Tracks reported gone: a late `track_published` of one is ignored. */
  deadTracks: Set<string>;
};

/** `a` is a newer connection than `b`: dated later by LiveKit, or in the same second and heard of later.
 * Dated the same second and heard of at the same time (or only read), the sid breaks the tie, so the order is always the same. */
const newer = (a: Live, b: Live): boolean =>
  a.joinedAtMs > b.joinedAtMs ||
  (a.joinedAtMs === b.joinedAtMs &&
    (a.seenMs !== null && b.seenMs !== null && a.seenMs !== b.seenMs ? a.seenMs > b.seenMs : a.sid > b.sid));

type LiveRoom = { orgId: string; people: Map<string, Live> };

const live = (p: LiveKitParticipant, nowMs: number, confirmed = false): Live => {
  const identity = p.identity;
  const member = isMemberIdentity(identity);
  const entry: Live = {
    identity,
    sid: p.sid,
    kind: member ? 'member' : 'bot',
    userId: member ? identity.toLowerCase() : null,
    name: p.name || identity,
    sref: p.attributes[SESSION_ATTRIBUTE] ?? null,
    bref: p.attributes[BOT_ATTRIBUTE] ?? null,
    joinedAtMs: p.joinedAt > 0 ? p.joinedAt * 1000 : nowMs,
    seenMs: nowMs,
    confirmed,
    tracks: new Map(),
    deafened: false,
    deadTracks: new Set(),
  };
  for (const t of p.tracks) setTrack(entry, t);
  return entry;
};

function setTrack(entry: Live, t: LiveKitTrack): void {
  if (entry.deadTracks.has(t.sid)) return;
  entry.tracks.set(t.sid, {
    microphone: isMicrophone(t.source),
    screen: isScreen(t.source),
    camera: isCamera(t.source),
    muted: t.muted,
  });
}

const isMuted = (e: Live): boolean => ![...e.tracks.values()].some((t) => t.microphone && !t.muted);
const isSharing = (e: Live): boolean => [...e.tracks.values()].some((t) => t.screen && !t.muted);
const isFilmed = (e: Live): boolean => [...e.tracks.values()].some((t) => t.camera && !t.muted);

const shown = (e: Live): ChatRoomParticipant => ({
  identity: e.identity,
  kind: e.kind,
  userId: e.userId,
  name: e.name,
  joinedAt: new Date(e.joinedAtMs).toISOString(),
  muted: isMuted(e),
  sharingScreen: isSharing(e),
  camera: isFilmed(e),
  // Absent means no: apps that do not know the field read the same as before.
  ...(e.deafened ? { deafened: true } : {}),
});

/** What a room shows of its people, to tell whether a reading changed anything. */
const signature = (room: LiveRoom | undefined): string =>
  room
    ? [...room.people.values()]
        .map((e) => `${e.identity}|${e.sid}|${isMuted(e)}|${isSharing(e)}|${isFilmed(e)}|${e.deafened}`)
        .sort()
        .join(';')
    : '';

export class RoomFullError extends Error {}
/** Too many joins of one room wait for LiveKit. */
export class RoomBusyError extends Error {}
/** Joins of one room that may wait for LiveKit, running one included. */
const JOIN_QUEUE_MAX = 4;

export type RoomsDeps = {
  db: Database;
  hub: Pick<WsHub, 'send'> & Partial<Pick<WsHub, 'onSessionEnd'>>;
  log: Logger;
  config: LiveKitConfig | null;
  /** The calls to LiveKit; made from `config` when absent. */
  api?: LiveKitApi;
  now?: () => number;
  reconcileMs?: number;
  /** Reading period while a room has people in it. */
  busyMs?: number;
  eventMs?: number;
  /**
   * The ids of the sessions (cookie sessions and device tokens) of these users that are open and not locked now, by
   * user. A call belongs to one of them; without this, calls are not tied to sessions (tests of other things).
   */
  sessionIds?: (userIds: readonly string[]) => Promise<ReadonlyMap<string, readonly string[]>>;
  /** Joins a person may make per minute, and the joins of one room that may wait for LiveKit. */
  joinsPerMinute?: number;
  joinQueue?: number;
};

/** The opaque reference of a session, put in the token: a keyed hash, so a participant who reads it learns nothing. */
export const sessionRef = (secret: string, sessionId: string): string =>
  createHmac('sha256', secret).update(`plimail-room-session\0${sessionId}`).digest('base64url').slice(0, 22);

/** The opaque reference of a bot's current token (keyed hash of its stored hash): renewing the token changes it. */
export const botTokenRef = (secret: string, tokenHash: string): string =>
  createHmac('sha256', secret).update(`plimail-bot-token\0${tokenHash}`).digest('base64url').slice(0, 22);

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
  /** What each bot says on its tile (`botApi.setVoiceStatus`), by identity; a bot is in one room at a time. */
  const statuses = new Map<string, { text: string; url: string | null; at: number }>();
  /**
   * What lets a bot be in a room: given by a command that was followed (`botApi.joinVoice`), taken away by any
   * removal, and lost when the bot left for longer than BOT_RECONNECT_MS. Never given by a connection alone.
   */
  const grants = new Map<string, { roomId: string; until: number }>();
  /** The first reading of LiveKit is done: before it, a bot already in a room (an API restart) is accepted. */
  let initialRead = false;
  /** Since when a room holds no person but bots, by room id. */
  const aloneSince = new Map<string, number>();
  const chains = new Map<string, Promise<unknown>>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let reading: Promise<void> | null = null;
  let stopped = false;
  let reachable = true;
  /** LiveKit failed at this time: joins answer at once until it has passed (no queue behind a hung LiveKit). */
  let downUntil = 0;
  /** A removal or a reading failed: LiveKit is read at the short period until one reading goes through clean. */
  let owed = false;
  /** What the next reading must also remove: the calls of sessions that ended. */
  const wanted: Array<(e: Live) => boolean> = [];
  /** Joins waiting or running, by room. */
  const queued = new Map<string, number>();
  const refOf = (sessionId: string) => sessionRef((config as LiveKitConfig).apiSecret, sessionId);
  const botRefOf = (tokenHash: string) => botTokenRef((config as LiveKitConfig).apiSecret, tokenHash);
  let unhook: (() => void) | null = null;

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

  type Waiting = {
    last: number;
    timer: ReturnType<typeof setTimeout> | null;
    enter: Set<string>;
    see: Set<string>;
    users: Set<string>;
    all: boolean;
  };
  const events = new Map<string, Waiting>();

  /** The people a `rooms` event goes to: who may enter the rooms that changed who is in them, who sees the others. */
  async function recipients(orgId: string, w: Waiting): Promise<string[]> {
    const enter = [...w.enter];
    const see = [...w.see];
    const users = [...w.users];
    const { rows } = await sql<{ user_id: string }>`
      SELECT DISTINCT p.user_id FROM ${PERSON}
      WHERE p.org_id = ${orgId}::uuid AND (
        p.user_id = ANY(${users}::uuid[])
        OR (${w.all}::boolean AND m.user_id IS NOT NULL)
        OR EXISTS (SELECT 1 FROM chat_rooms r WHERE r.org_id = p.org_id
          AND (${w.all}::boolean OR r.id = ANY(${enter}::uuid[])) AND ${entersRoom})
        OR EXISTS (SELECT 1 FROM chat_rooms r WHERE r.org_id = p.org_id AND r.id = ANY(${see}::uuid[])
          AND ${seesRoom}))`.execute(db);
    return rows.map((r) => r.user_id);
  }

  async function sendRooms(orgId: string, w: Waiting): Promise<void> {
    try {
      for (const id of await recipients(orgId, w)) {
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

  /**
   * Tells the people whose view changed to read the rooms again: at most one event a second per org, the last change
   * always sent. `enter`: a room whose people changed (those who may enter it); `see`: a room made, changed or
   * deleted (those who see it now, org admins included); `users`: who saw it before the change. No audience: the org.
   */
  function changed(
    orgId: string,
    audience?: { enter?: string; see?: string; users?: readonly string[] },
  ): void {
    if (stopped) return;
    const state: Waiting = events.get(orgId) ?? {
      last: 0,
      timer: null,
      enter: new Set(),
      see: new Set(),
      users: new Set(),
      all: false,
    };
    events.set(orgId, state);
    if (!audience) state.all = true;
    if (audience?.enter) state.enter.add(audience.enter.toLowerCase());
    if (audience?.see) state.see.add(audience.see.toLowerCase());
    for (const u of audience?.users ?? []) state.users.add(u.toLowerCase());
    if (state.timer) return; // the pending event will carry this change too
    const fire = () => {
      state.timer = null;
      state.last = now();
      const snapshot: Waiting = {
        ...state,
        enter: new Set(state.enter),
        see: new Set(state.see),
        users: new Set(state.users),
      };
      state.enter.clear();
      state.see.clear();
      state.users.clear();
      state.all = false;
      void sendRooms(orgId, snapshot);
    };
    const wait = state.last + eventMs - now();
    if (wait <= 0) {
      fire();
      return;
    }
    state.timer = setTimeout(fire, wait);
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
    if (isBotIdentity(entry.identity)) {
      statuses.delete(entry.identity.toLowerCase());
      // It left: a short while to come back, on the same grant.
      const g = grants.get(entry.identity.toLowerCase());
      if (g) g.until = Math.min(g.until, now() + BOT_RECONNECT_MS);
    }
    if (room.people.size === 0) rooms.delete(roomId.toLowerCase());
    return entry;
  }

  /**
   * Disconnects someone and forgets them. With `sid` the decision is about that one connection: if the person is
   * now in the room on another one (they came back, on another session), that one is left alone, and when LiveKit
   * cannot be asked nothing is removed (the next reading decides). Without it, it is the person (a manager's removal).
   * Each removal is logged with its reason, never with a token or a session reference.
   */
  async function eject(
    orgId: string,
    roomId: string,
    identity: string,
    why: string,
    sid?: string,
  ): Promise<void> {
    const key = identity.toLowerCase();
    const lk = livekitRoomName(orgId, roomId);
    if (sid) {
      let there: LiveKitParticipant | undefined;
      try {
        there = (await requireApi().listParticipants(lk)).find((x) => x.identity.toLowerCase() === key);
      } catch (err) {
        log.warn({ err, roomId, why }, 'voice room participant not removed: LiveKit not asked');
        owed = true;
        return;
      }
      const mem = roomOf(roomId)?.people.get(key);
      if (mem && mem.sid === sid) forget(roomId, identity);
      bury(sid);
      touch(roomId);
      if (!there || there.sid !== sid) {
        if (there)
          log.info({ roomId, userId: identity, why }, 'voice room participant kept: another connection');
        changed(orgId, { enter: roomId });
        return;
      }
    } else {
      const entry = forget(roomId, identity);
      if (entry) bury(entry.sid);
      touch(roomId);
    }
    log.info({ roomId, userId: identity, why }, 'voice room participant removed');
    // Any removal ends a bot's grant for that room: it needs a new command to come back. Its grant for another room
    // (it was called there while LiveKit still had it here) stays.
    if (isBotIdentity(identity) && grants.get(key)?.roomId === roomId.toLowerCase()) grants.delete(key);
    try {
      await requireApi().removeParticipant(lk, identity);
    } catch (err) {
      log.warn({ err, roomId, why }, 'participant not removed from LiveKit');
      owed = true;
    }
    changed(orgId, { enter: roomId });
  }

  /** Which `userId:ref` pairs belong to no open, unlocked session of their user now. */
  async function withoutSession(
    list: ReadonlyArray<{ userId: string; sref: string | null }>,
  ): Promise<Set<string>> {
    const lost = new Set<string>();
    if (!deps.sessionIds || list.length === 0) return lost;
    const open = await deps.sessionIds([...new Set(list.map((p) => p.userId))]);
    for (const { userId, sref } of list) {
      if (!sref || !(open.get(userId) ?? []).some((id) => refOf(id) === sref)) {
        lost.add(`${userId}:${sref ?? ''}`);
      }
    }
    return lost;
  }

  /** Whoever is in a room and no longer may be (access lost, or the session their call belongs to ended), out. */
  async function recheck(): Promise<void> {
    if (!enabled) return;
    const people: Array<Entry & { identity: string; sref: string | null; sid: string; unsure: boolean }> = [];
    for (const [roomId, room] of rooms) {
      for (const e of room.people.values()) {
        if (e.userId) {
          people.push({
            orgId: room.orgId,
            roomId,
            userId: e.userId,
            identity: e.identity,
            sref: e.sref,
            sid: e.sid,
            // a webhook may come before the attributes are final: the reading says whether there is a reference
            unsure: e.sref === null && !e.confirmed,
          });
        }
      }
    }
    const lost = await withoutAccess(db, people);
    const noSession = await withoutSession(people.filter((p) => !p.unsure));
    const gone = people.filter(
      (p) => lost.has(accessKey(p)) || (!p.unsure && noSession.has(`${p.userId}:${p.sref ?? ''}`)),
    );
    const emptied = new Set<string>();
    // A bot has no session and no room membership: it goes when it is disabled or deleted, or when it is alone.
    await recheckBots();
    await Promise.all(
      gone.map(async (p) => {
        await eject(p.orgId, p.roomId, p.identity, 'access or session lost', p.sid);
        emptied.add(`${p.orgId}:${p.roomId}`);
      }),
    );
    // A room that is gone altogether is closed in LiveKit as well (a bot or a late arrival may still be in it).
    for (const key of emptied) {
      const [orgId, roomId] = key.split(':') as [string, string];
      if ((await limitOf(db, orgId, roomId)) === undefined) {
        await requireApi()
          .deleteRoom(livekitRoomName(orgId, roomId))
          .catch((err) => {
            log.warn({ err, roomId }, 'room not closed in LiveKit');
            owed = true;
          });
      }
    }
  }

  /**
   * The bots in a room that must not be: gone, disabled or of another org, holding a token that is not the current
   * one (renewed), without a grant (it was never called, or left for good), and those left alone in a room too long.
   */
  async function recheckBots(): Promise<void> {
    const bots: Array<{ orgId: string; roomId: string; identity: string; sid: string; e: Live }> = [];
    const seenRooms = new Set<string>();
    const present = new Set<string>();
    for (const [roomId, room] of rooms) {
      let person = false;
      let hasBot = false;
      for (const e of room.people.values()) {
        if (e.kind === 'bot') {
          hasBot = true;
          present.add(e.identity.toLowerCase());
          bots.push({ orgId: room.orgId, roomId, identity: e.identity, sid: e.sid, e });
        } else person = true;
      }
      if (hasBot) seenRooms.add(roomId);
      // The clock of a room that has a person (or no bot) stops.
      if (person || !hasBot) aloneSince.delete(roomId);
      else if (!aloneSince.has(roomId)) aloneSince.set(roomId, now());
    }
    for (const id of [...aloneSince.keys()]) if (!seenRooms.has(id)) aloneSince.delete(id);
    // A grant of a bot that is no longer in a room runs out shortly (when LiveKit answers: memory is then true).
    const t = now();
    for (const [id, g] of grants) {
      if (reachable && !present.has(id) && g.until === Number.POSITIVE_INFINITY) {
        g.until = t + BOT_RECONNECT_MS;
      }
      if (g.until < t) grants.delete(id);
    }
    if (bots.length === 0) return;
    const ids = bots.flatMap((b) => botUuid(b.identity) ?? []);
    const { rows } = await sql<{ id: string; org_id: string; token_hash: string }>`
      SELECT id, org_id, token_hash FROM chat_bots WHERE enabled AND id = ANY(${ids}::uuid[])`.execute(db);
    const valid = new Map(rows.map((r) => [`${r.org_id}:${r.id}`, r.token_hash]));
    await Promise.all(
      bots.map(async (b) => {
        const hash = valid.get(`${b.orgId}:${botIdOf(b.identity)}`);
        if (hash === undefined) {
          await eject(b.orgId, b.roomId, b.identity, 'bot disabled or gone', b.sid);
          return;
        }
        // A token that is not the bot's current one (it was renewed): out, however LiveKit refreshed its own.
        const unsure = b.e.bref === null && !b.e.confirmed;
        if (!unsure && b.e.bref !== botRefOf(hash)) {
          await eject(b.orgId, b.roomId, b.identity, 'bot token replaced', b.sid);
          return;
        }
        const key = b.identity.toLowerCase();
        const grant = grants.get(key);
        if (grant && grant.roomId === b.roomId.toLowerCase() && grant.until >= t) {
          grant.until = Number.POSITIVE_INFINITY;
        } else if (!grant && !initialRead) {
          // The API restarted: a bot already in a room stays (its command was followed before).
          grants.set(key, { roomId: b.roomId.toLowerCase(), until: Number.POSITIVE_INFINITY });
        } else {
          await eject(b.orgId, b.roomId, b.identity, 'bot has no grant', b.sid);
          return;
        }
        const since = aloneSince.get(b.roomId);
        if (since !== undefined && t - since >= BOT_ALONE_MS) {
          await eject(b.orgId, b.roomId, b.identity, 'alone', b.sid);
        }
      }),
    );
  }

  /** A bot's token was renewed, or it was disabled or deleted: it leaves its room now, wherever LiveKit has it. */
  async function botEnded(botId: string): Promise<void> {
    if (!enabled) return;
    const identity = botIdentity(botId);
    const where: Array<[string, string]> = [];
    for (const [roomId, room] of rooms) if (room.people.has(identity)) where.push([room.orgId, roomId]);
    for (const held of pending.values()) held.delete(identity);
    statuses.delete(identity);
    grants.delete(identity);
    await Promise.all(where.map(([orgId, roomId]) => eject(orgId, roomId, identity, 'bot ended')));
    // Memory may have missed it (a lost webhook, a restart): LiveKit itself is read and the bot removed.
    await reconcile((e) => e.identity.toLowerCase() === identity);
  }

  /**
   * A session ended or was locked: the calls that belong to it end, found in memory and, as memory may have missed
   * someone (a lost webhook, a restart), in LiveKit itself.
   */
  async function sessionEnded(end: SessionEnd): Promise<void> {
    if (!enabled) return;
    const keep = 'exceptSessionId' in end && end.exceptSessionId ? refOf(end.exceptSessionId) : null;
    const hit = (e: Live): boolean =>
      'sessionId' in end
        ? e.sref === refOf(end.sessionId)
        : e.userId === end.userId.toLowerCase() && e.sref !== keep;
    const where: Array<[string, string, string, string]> = [];
    for (const [roomId, room] of rooms) {
      for (const e of room.people.values()) if (hit(e)) where.push([room.orgId, roomId, e.identity, e.sid]);
    }
    await Promise.all(
      where.map(([orgId, roomId, who, sid]) => eject(orgId, roomId, who, 'session ended', sid)),
    );
    // What is left is decided by the reading itself, connection by connection, from the session store: a call
    // that began after the session ended carries another reference and is not touched.
    await reconcile();
  }

  /** Someone's account lost every access (sessions ended): out of every room they are in. */
  async function evictUser(userId: string): Promise<void> {
    if (!enabled) return;
    const id = userId.toLowerCase();
    const where: Array<[string, string, string]> = [];
    for (const [roomId, room] of rooms) {
      const e = room.people.get(id);
      if (e) where.push([room.orgId, roomId, e.sid]);
    }
    await Promise.all(where.map(([orgId, roomId, sid]) => eject(orgId, roomId, id, 'sessions ended', sid)));
  }

  /** The room is deleted: its people are disconnected and it is closed in LiveKit. */
  async function closeRoom(orgId: string, roomId: string, before: readonly string[] = []): Promise<void> {
    if (!enabled) return;
    rooms.delete(roomId.toLowerCase());
    pending.delete(roomId.toLowerCase());
    touch(roomId);
    try {
      await requireApi().deleteRoom(livekitRoomName(orgId, roomId));
    } catch (err) {
      // Not forgotten: the next reading finds the room in LiveKit with no room of ours and closes it again. With
      // nobody left in memory that would be at the long period, and people would go on talking in it until then.
      log.warn({ err, roomId }, 'room not closed in LiveKit');
      owed = true;
    }
    changed(orgId, { see: roomId, users: before });
  }

  // -- Webhook -------------------------------------------------------------------------------------------

  /** A member (or a bot) the webhook says is in a room: kept, or sent out when they should not be there. */
  async function arrived(orgId: string, roomId: string, p: LiveKitParticipant): Promise<Live | null> {
    if (buried(p.sid)) return null;
    const bot = isBotIdentity(p.identity);
    if (!bot && !isMemberIdentity(p.identity)) {
      await eject(orgId, roomId, p.identity, 'unknown identity', p.sid);
      return null;
    }
    const limit = await limitOf(db, orgId, roomId);
    if (limit === undefined) {
      await eject(orgId, roomId, p.identity, 'room gone', p.sid);
      return null;
    }
    if (bot) {
      // The token of a disabled, deleted or renewed bot is refreshed by LiveKit itself: the bot, its current token
      // and its grant are read again on every arrival.
      const id = botUuid(p.identity);
      const { rows } = id
        ? await sql<{ token_hash: string }>`SELECT token_hash FROM chat_bots
            WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid AND enabled`.execute(db)
        : { rows: [] };
      const hash = rows[0]?.token_hash;
      if (hash === undefined) {
        await eject(orgId, roomId, p.identity, 'bot disabled or gone', p.sid);
        return null;
      }
      const ref = p.attributes[BOT_ATTRIBUTE] ?? null;
      if (ref !== null && ref !== botRefOf(hash)) {
        await eject(orgId, roomId, p.identity, 'bot token replaced', p.sid);
        return null;
      }
      const key = p.identity.toLowerCase();
      const grant = grants.get(key);
      if (!grant || grant.roomId !== roomId.toLowerCase() || grant.until < now()) {
        await eject(orgId, roomId, p.identity, 'bot has no grant', p.sid);
        return null;
      }
      grant.until = Number.POSITIVE_INFINITY;
    }
    if (!bot) {
      // The token of someone removed is renewed by LiveKit itself: the access is read again on every arrival.
      const lost = await withoutAccess(db, [{ orgId, roomId, userId: p.identity.toLowerCase() }]);
      if (lost.size > 0) {
        await eject(orgId, roomId, p.identity, 'no access', p.sid);
        return null;
      }
    }
    const sref = p.attributes[SESSION_ATTRIBUTE] ?? null;
    // No reference in a webhook is not proof of none (the reading of LiveKit says): only a reference that names no
    // open session is refused here.
    if (!bot && sref !== null) {
      // A call belongs to the session that asked for it: a token LiveKit renewed after that session ended is refused.
      const gone = await withoutSession([{ userId: p.identity.toLowerCase(), sref }]);
      if (gone.size > 0) {
        await eject(orgId, roomId, p.identity, 'no session', p.sid);
        return null;
      }
    }
    if (buried(p.sid)) return null; // it left while the access was being read
    const entry = live(p, now());
    // The same sid is the same connection: its arrival time and tracks are kept.
    const known = roomOf(roomId)?.people.get(p.identity.toLowerCase());
    if (known && known.sid === p.sid) return known;
    remember(orgId, roomId, entry);
    pending.get(roomId.toLowerCase())?.delete(p.identity.toLowerCase());
    // A bot takes no place of the room's limit.
    const count = [...(roomOf(roomId)?.people.values() ?? [])].filter((e) => e.kind === 'member').length;
    if (!bot && count > (limit ?? CHAT_ROOM_LIMIT_MAX)) {
      await eject(orgId, roomId, p.identity, 'room full', p.sid);
      return null;
    }
    // One room at a time: the newest wins.
    for (const [otherId, other] of [...rooms]) {
      const old = other.people.get(p.identity.toLowerCase());
      // Only a connection this one is newer than: a late event of an older call never removes the current one.
      if (otherId === roomId.toLowerCase() || !old || !newer(entry, old)) continue;
      await eject(other.orgId, otherId, p.identity, 'joined another room', old.sid);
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
        if (await arrived(orgId, roomId, p)) changed(orgId, { enter: roomId });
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
          changed(orgId, { enter: roomId });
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
        changed(orgId, { enter: roomId });
        return;
      }
      case 'room_finished': {
        // May be the end of an earlier life of this room, told late: what is in it now is read, not guessed.
        void reconcile();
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
    const preds = wanted.splice(0);
    owed = false; // a failure from here on sets it again
    const next = new Map<string, LiveRoom>();
    try {
      const names = (await mine.listRooms()).flatMap((r) => {
        const n = parseLivekitRoomName(r.name);
        // Every room is read, whatever its participant count: LiveKit reports the count late (0 for a room that has
        // people), and a skipped room would hide them, or let someone stay who must be out.
        return n ? [n] : [];
      });
      // A LiveKit room with no room of ours (it was deleted and LiveKit did not hear, or a bot is still in it) is
      // closed here, again at each reading until LiveKit has really done it.
      const known = await existingRooms(names);
      for (const n of names) {
        const name = livekitRoomName(n.orgId, n.roomId);
        if (!known.has(`${n.orgId}:${n.roomId}`)) {
          await mine.deleteRoom(name).catch((err) => {
            log.warn({ err, roomId: n.roomId }, 'room not closed in LiveKit');
            owed = true;
          });
          continue;
        }
        const people = await mine.listParticipants(name);
        const room: LiveRoom = { orgId: n.orgId, people: new Map() };
        for (const p of people) {
          if (!isMemberIdentity(p.identity) && !isBotIdentity(p.identity)) {
            await mine.removeParticipant(name, p.identity).catch(() => {
              owed = true;
            });
            continue;
          }
          const entry = live(p, now(), true);
          entry.seenMs = null; // when it was first heard of is not known from a reading
          if (preds.some((hit) => hit(entry))) {
            await mine
              .removeParticipant(name, p.identity)
              .catch((err) => log.warn({ err }, 'participant not removed'));
            continue;
          }
          const kept = roomOf(n.roomId)?.people.get(p.identity.toLowerCase());
          if (kept && kept.sid === p.sid) {
            entry.joinedAtMs = kept.joinedAtMs;
            entry.seenMs = kept.seenMs;
            entry.deafened = kept.deafened;
          }
          room.people.set(p.identity.toLowerCase(), entry);
        }
        if (room.people.size > 0) next.set(n.roomId.toLowerCase(), room);
      }
    } catch (err) {
      if (reachable) log.warn({ err }, 'LiveKit does not answer: voice rooms show nobody');
      reachable = false;
      downUntil = now() + DOWN_MS;
      owed = true;
      const gone = [...rooms].map(([id, r]) => [r.orgId, id] as const);
      rooms.clear();
      for (const [orgId, id] of gone) changed(orgId, { enter: id });
      return;
    }
    if (!reachable) log.info('LiveKit answers again');
    reachable = true;
    downUntil = 0;
    const before = new Map([...rooms].map(([id, room]) => [id, { sig: signature(room), orgId: room.orgId }]));
    for (const [id, room] of next) {
      if ((touched.get(id) ?? 0) > started) {
        // A webhook came meanwhile: who is in the room stays as the webhooks say, but what is muted is only read here.
        const mine = rooms.get(id);
        for (const [who, fresh] of room.people) {
          const kept = mine?.people.get(who);
          if (!kept) {
            // Someone no webhook told of (yet): added, so that the checks below see them.
            if (!buried(fresh.sid)) remember(room.orgId, id, fresh);
            continue;
          }
          if (kept.sid !== fresh.sid) continue;
          for (const [tid, t] of fresh.tracks) {
            const k = kept.tracks.get(tid);
            if (k) k.muted = t.muted;
          }
          kept.confirmed = true;
          kept.sref ??= fresh.sref;
          kept.bref ??= fresh.bref;
        }
        continue;
      }
      rooms.set(id, room);
    }
    for (const id of [...rooms.keys()]) {
      if (!next.has(id) && (touched.get(id) ?? 0) <= started) rooms.delete(id);
    }
    for (const [id, at] of touched) if (at <= started) touched.delete(id);
    // A status whose bot is in no room (it left, or never came) is dropped once its token has expired.
    const present = new Set([...rooms.values()].flatMap((r) => [...r.people.keys()]));
    for (const [identity, st] of statuses) {
      if (!present.has(identity) && now() - st.at > PENDING_MS) statuses.delete(identity);
    }
    // Access, session, and one room at a time, of what was read.
    await recheck();
    initialRead = true;
    await oneRoomEach();
    for (const id of new Set([...before.keys(), ...rooms.keys()])) {
      const room = roomOf(id);
      const was = before.get(id);
      if ((was?.sig ?? '') !== signature(room)) {
        const orgId = room?.orgId ?? was?.orgId ?? next.get(id)?.orgId;
        if (orgId) changed(orgId, { enter: id });
      }
    }
  }

  /** Which of these `orgId:roomId` still exist as rooms of ours. */
  async function existingRooms(
    names: ReadonlyArray<{ orgId: string; roomId: string }>,
  ): Promise<Set<string>> {
    if (names.length === 0) return new Set();
    const { rows } = await sql<{ org_id: string; id: string }>`
      SELECT org_id, id FROM chat_rooms WHERE id = ANY(${names.map((n) => n.roomId)}::uuid[])`.execute(db);
    return new Set(rows.map((r) => `${r.org_id}:${r.id}`));
  }

  /** Someone found in two rooms stays in the one they entered last; connections that cannot be ordered are left. */
  async function oneRoomEach(): Promise<void> {
    const seen = new Map<string, Array<{ roomId: string; orgId: string; e: Live }>>();
    for (const [roomId, room] of rooms) {
      for (const e of room.people.values()) {
        // Bots too: after a lost webhook one is found in two rooms, and stays in the one it entered last.
        const who = e.userId ?? (e.kind === 'bot' ? e.identity.toLowerCase() : null);
        if (!who) continue;
        const list = seen.get(who) ?? [];
        list.push({ roomId, orgId: room.orgId, e });
        seen.set(who, list);
      }
    }
    for (const [userId, list] of seen) {
      if (list.length < 2) continue;
      for (const old of list) {
        if (list.some((x) => x !== old && newer(x.e, old.e))) {
          await eject(old.orgId, old.roomId, userId, 'in two rooms', old.e.sid);
        }
      }
    }
  }

  /** Reads LiveKit; with `hit`, a reading that starts now and also removes every call it matches. */
  function reconcile(hit?: (e: Live) => boolean): Promise<void> {
    if (hit) wanted.push(hit);
    if (!reading) {
      reading = readAll()
        .catch((err) => log.error({ err }, 'voice rooms not read from LiveKit'))
        .finally(() => {
          reading = null;
        });
      return reading;
    }
    // One already running began before `hit`: another follows it.
    return hit ? reading.then(() => reconcile()) : reading;
  }

  function participants(roomId: string): ChatRoomParticipant[] {
    const room = roomOf(roomId);
    if (!room) return [];
    return [...room.people.values()]
      .sort((a, b) => a.joinedAtMs - b.joinedAtMs)
      .map((e) => {
        const out = shown(e);
        if (e.kind !== 'bot') return out;
        const status = statuses.get(e.identity.toLowerCase());
        return { ...out, status: status ? { text: status.text, url: status.url } : null };
      });
  }

  async function joinNow(
    room: RoomRecord,
    user: { id: string; name: string },
    sessionId: string,
  ): Promise<ChatRoomJoin> {
    const mine = requireApi();
    const cfg = config as LiveKitConfig;
    const lk = livekitRoomName(room.orgId, room.id);
    const identity = user.id.toLowerCase();
    // A bot takes no place of the limit.
    const inside = (await mine.listParticipants(lk))
      .map((p) => p.identity.toLowerCase())
      .filter((i) => !isBotIdentity(i));
    const held = pending.get(room.id.toLowerCase()) ?? new Map<string, number>();
    const t = now();
    for (const [who, until] of held) if (until < t) held.delete(who);
    const taken = new Set([...inside, ...held.keys()]);
    taken.delete(identity);
    if (taken.size >= (room.limit ?? CHAT_ROOM_LIMIT_MAX)) throw new RoomFullError();
    // Best effort: LiveKit makes a room on the first join anyway; this only gives it a hard cap (the room's
    // people and the bots that may come, which the room's own limit does not count). A room with people in it exists
    // already, and LiveKit would leave it as it is.
    if (inside.length === 0) {
      await mine
        .createRoom(lk, CHAT_ROOM_LIMIT_MAX + CHAT_BOTS_PER_ORG)
        .catch((err) => log.warn({ err }, 'LiveKit room not made'));
    }
    for (const [otherId, other] of [...rooms]) {
      const old = other.people.get(identity);
      if (otherId === room.id.toLowerCase() || !old) continue;
      await eject(other.orgId, otherId, identity, 'joined another room', old.sid);
    }
    for (const [otherId, other] of pending) if (otherId !== room.id.toLowerCase()) other.delete(identity);
    held.set(identity, t + PENDING_MS);
    pending.set(room.id.toLowerCase(), held);
    const token = joinToken(
      cfg,
      { identity, name: user.name, sessionRef: refOf(sessionId) },
      lk,
      Math.floor(t / 1000),
    );
    return { url: cfg.publicUrl, token, identity };
  }

  /** A bot's token: it publishes its sound, subscribes to nothing, and holds no place of the limit. */
  async function joinBotNow(
    room: { id: string; orgId: string },
    bot: { id: string; name: string; tokenHash: string },
  ) {
    const mine = requireApi();
    const cfg = config as LiveKitConfig;
    const lk = livekitRoomName(room.orgId, room.id);
    const identity = botIdentity(bot.id);
    // LiveKit must answer: a token for a server that is down helps nobody (the caller answers 502).
    await mine.listParticipants(lk);
    await mine
      .createRoom(lk, CHAT_ROOM_LIMIT_MAX + CHAT_BOTS_PER_ORG)
      .catch((err) => log.warn({ err }, 'LiveKit room not made'));
    // One room at a time, as for a person.
    for (const [otherId, other] of [...rooms]) {
      const old = other.people.get(identity);
      if (otherId === room.id.toLowerCase() || !old) continue;
      await eject(other.orgId, otherId, identity, 'joined another room', old.sid);
    }
    // The grant: this room, for the minute the token lives, then for as long as the bot stays connected.
    grants.set(identity, { roomId: room.id.toLowerCase(), until: now() + PENDING_MS });
    const token = joinToken(
      cfg,
      { identity, name: bot.name, bot: true, botRef: botRefOf(bot.tokenHash) },
      lk,
      Math.floor(now() / 1000),
    );
    return { url: cfg.publicUrl, token, identity } satisfies ChatRoomJoin;
  }

  /** One join at a time per room, a few waiting at most, and none while LiveKit is known to be down. */
  function gatedJoin<T>(roomId: string, run: () => Promise<T>): Promise<T> {
    const key = roomId.toLowerCase();
    if (now() < downUntil) return Promise.reject(new LiveKitError('LiveKit does not answer'));
    if ((queued.get(key) ?? 0) >= (deps.joinQueue ?? JOIN_QUEUE_MAX))
      return Promise.reject(new RoomBusyError());
    queued.set(key, (queued.get(key) ?? 0) + 1);
    return serial(`join:${roomId}`, async () => {
      try {
        if (now() < downUntil) throw new LiveKitError('LiveKit does not answer');
        return await run();
      } catch (err) {
        if (err instanceof LiveKitError) downUntil = now() + DOWN_MS;
        throw err;
      }
    }).finally(() => {
      const left = (queued.get(key) ?? 1) - 1;
      if (left <= 0) queued.delete(key);
      else queued.set(key, left);
    });
  }

  // Every path that ends or locks a session tells the hub (it closes the session's sockets); the calls follow.
  if (enabled) {
    unhook =
      deps.hub.onSessionEnd?.(
        (end) => void sessionEnded(end).catch((err) => log.warn({ err }, 'call not ended')),
      ) ?? null;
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
        if (ticks < every && rooms.size === 0 && !owed) return;
        if (ticks >= every) ticks = 0;
        void reconcile();
      }, busy);
      timer.unref?.();
    },
    async stop(): Promise<void> {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      unhook?.();
      unhook = null;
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
        // An external person is not told the id of a creator who is not in the room with them.
        createdBy: r.external && !r.memberIds.includes(r.createdBy ?? '') ? null : r.createdBy,
        canJoin,
        canManage,
        // A manager sees the members to change them; a caller who may not enter sees no one.
        memberIds: r.access !== 'org' && (canJoin || canManage) ? r.memberIds : [],
        participants: canJoin ? participants(r.id) : [],
        hidden: r.hidden,
      };
    },

    /**
     * A join token. LiveKit is asked who is in the room (the answer is the count against the limit, and a
     * LiveKit that does not answer is a `LiveKitError`), the person leaves the room they were in, and the place is
     * held for the minute the token lives. Two joins of one room never take the same last place.
     */
    join(room: RoomRecord, user: { id: string; name: string }, sessionId: string): Promise<ChatRoomJoin> {
      return gatedJoin(room.id, () => joinNow(room, user, sessionId));
    },

    /**
     * A join token for a bot (specs/api/chat-bots.md#voice): the caller checked that a person who is in a room
     * asked for it. The bot leaves the room it was in; no limit applies to it.
     */
    joinBot(
      room: { id: string; orgId: string },
      bot: { id: string; name: string; tokenHash: string },
    ): Promise<ChatRoomJoin> {
      return gatedJoin(room.id, () => joinBotNow(room, bot));
    },

    /** The room a bot is in now (from the webhooks and the readings), with how many people are in it. */
    botPlace(botId: string): { orgId: string; roomId: string; people: number } | null {
      const identity = botIdentity(botId);
      for (const [roomId, room] of rooms) {
        if (!room.people.has(identity)) continue;
        const people = [...room.people.values()].filter((e) => e.kind === 'member').length;
        return { orgId: room.orgId, roomId, people };
      }
      return null;
    },

    /** The room a person is in now, hidden rooms included; null when they are in none. */
    roomOfUser(userId: string): { orgId: string; roomId: string } | null {
      const id = userId.toLowerCase();
      for (const [roomId, room] of rooms) if (room.people.has(id)) return { orgId: room.orgId, roomId };
      return null;
    },

    /** The people in a room (never the bots). */
    peopleIn(roomId: string): Array<{ userId: string; name: string }> {
      return [...(roomOf(roomId)?.people.values() ?? [])].flatMap((e) =>
        e.kind === 'member' && e.userId ? [{ userId: e.userId, name: e.name }] : [],
      );
    },

    /** What a bot's tile says (null clears it); nothing when the bot is in no room and holds no token. */
    setBotStatus(botId: string, status: { text: string; url: string | null } | null): void {
      const identity = botIdentity(botId);
      if (status) statuses.set(identity, { ...status, at: now() });
      else statuses.delete(identity);
      for (const [roomId, room] of rooms) {
        if (room.people.has(identity)) changed(room.orgId, { enter: roomId });
      }
    },

    /** The bot was disabled, deleted or its token renewed: out of its room now. */
    botEnded,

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
        changed(orgId, { enter: roomId });
      }
      return true;
    },

    /**
     * The person says they turned their sound off or on again. Only their own call counts: the connection in the room
     * must belong to this session (another device of theirs does not move it). False when it is not so.
     */
    setDeafened(roomId: string, userId: string, sessionId: string, deafened: boolean): boolean {
      const room = roomOf(roomId);
      const entry = room?.people.get(userId.toLowerCase());
      if (!room || !entry || entry.kind !== 'member' || entry.sref !== refOf(sessionId)) return false;
      if (entry.deafened !== deafened) {
        entry.deafened = deafened;
        changed(room.orgId, { enter: roomId });
      }
      return true;
    },

    /** Takes someone out of the room; false when they are not in it. */
    async kick(orgId: string, roomId: string, identity: string): Promise<boolean> {
      const mine = requireApi();
      const was = forget(roomId, identity);
      if (was) bury(was.sid);
      if (isBotIdentity(identity)) grants.delete(identity.toLowerCase());
      touch(roomId);
      const removed = await mine.removeParticipant(livekitRoomName(orgId, roomId), identity).catch((err) => {
        owed = true; // still in it: the next reading, soon, shows them again
        throw err;
      });
      changed(orgId, { enter: roomId });
      return removed || was !== undefined;
    },
  };
}
