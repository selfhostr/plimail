// chat.rooms ... chat.removeRoomParticipant and LiveKit's webhook (specs/api/chat-rooms.md): the voice rooms of the
// caller's organisation. As every chat route, each handler reads the caller's org from the database first; what the
// caller may not see answers the same 404 as what does not exist. LiveKit is only reached for a join, a mute, a
// removal and the background reading: the lists work without it.
import {
  BinaryBody,
  CodedErrorBody,
  chatRoomRoutes,
  ErrorBody,
  OkBody,
  type RouteContract,
} from '@plimail/contract';
import type { Context } from 'hono';
import { sql } from 'kysely';
import { clientIp, tooMany } from '../auth/http.ts';
import { rateLimitAddress } from '../auth/limits.ts';
import { LiveKitError, readWebhook, WEBHOOK_BODY_MAX } from '../chat/livekit.ts';
import { activeSessionIds } from '../chat/roomSessions.ts';
import {
  createRoomRow,
  createRooms,
  deleteRoomRow,
  externalsIn,
  listRoomRecords,
  mayEnter,
  mayManageRoom,
  RoomBusyError,
  RoomFullError,
  RoomLimitError,
  RoomNameTakenError,
  type RoomRecord,
  roomRecord,
  updateRoomRow,
  viewersOf,
} from '../chat/rooms.ts';
import { setRoomHidden } from '../chat/settings.ts';
import { AdminStaysError, ExternalRefusedError, knownIds, type OrgSeat, placeOf } from '../chat/store.ts';
import type { AppEnv } from '../env.ts';
import type { Api } from '../route.ts';
import { adminRequired, adminStays, notFound, tell, tellConversations } from './chat.ts';

export const ROOMS_UNAVAILABLE = 'chat_rooms_unavailable';
export const ROOM_MANAGER_REQUIRED = 'chat_room_manager_required';
export const ROOM_FORBIDDEN = 'chat_room_forbidden';
/** Wrong or forged webhooks one address may send per window before 429. */
/** Joins one person may ask per window before 429. */
export const JOIN_LIMIT = { max: 20, windowMs: 60 * 1000 };
/** Sound on/off changes one person may announce per window before 429. */
export const PRESENCE_LIMIT = { max: 30, windowMs: 10 * 1000 };
export const ROOMS_HOOK_FAILURE_LIMIT = { max: 60, windowMs: 60 * 1000 };

type Ctx = Context<AppEnv>;

const unavailable = (c: Ctx) => c.json({ error: 'Voice rooms are not set up', code: ROOMS_UNAVAILABLE }, 404);
const managerRequired = (c: Ctx) =>
  c.json({ error: 'Room creator or organisation admin required', code: ROOM_MANAGER_REQUIRED }, 403);
const forbidden = (c: Ctx) => c.json({ error: 'This room is for its members', code: ROOM_FORBIDDEN }, 403);
const unreachable = (c: Ctx) =>
  c.json({ error: 'The voice server does not answer', code: 'chat_rooms_unreachable' }, 502);

/** LiveKit's own webhook: outside the contract package (its format is LiveKit's), registered like any route. */
const webhookRoute = {
  id: 'chat.roomsLivekitWebhook',
  method: 'POST',
  path: '/api/chat/rooms/livekit-webhook',
  auth: 'none',
  body: BinaryBody,
  responses: { 200: OkBody, 401: ErrorBody, 404: CodedErrorBody, 413: ErrorBody, 429: ErrorBody },
  spec: 'specs/api/chat-rooms.md#livekit-webhook',
} as const satisfies RouteContract;

export function registerChatRoomRoutes(api: Api): void {
  const { deps } = api;
  const { db, log } = deps;
  const rooms =
    deps.rooms ??
    createRooms({
      db,
      hub: deps.hub,
      log,
      config: deps.config.livekit ?? null,
      sessionIds: activeSessionIds(
        deps.sessions,
        () => deps.db,
        () => deps.config.deviceLifetimes,
      ),
    });
  deps.rooms = rooms;
  const byId = Object.fromEntries(chatRoomRoutes.map((r) => [r.id, r])) as {
    [R in (typeof chatRoomRoutes)[number] as R['id']]: R;
  };

  /** The caller's org and the room if they may see it; the answer to send otherwise. */
  async function seen(c: Ctx, id: string): Promise<{ room: RoomRecord; seat: OrgSeat } | Response> {
    if (!rooms.enabled) return unavailable(c);
    const seat = await placeOf(db, c.get('userId'));
    if (!seat) return notFound(c);
    const room = await roomRecord(db, c.get('userId'), id);
    return room ? { room, seat } : notFound(c);
  }

  /** Who was in the room loses it if the change closed it to them; never fails the request. */
  async function enforce(): Promise<void> {
    try {
      await rooms.recheck();
    } catch (err) {
      log.warn({ err }, 'room access not enforced');
    }
  }

  const allKnown = async (seat: OrgSeat, ids: readonly string[]) =>
    (await knownIds(db, seat, ids)).size === new Set(ids.map((i) => i.toLowerCase())).size;

  /** The external people a change put in a room or took out of it: what they see of the chat is no longer the same. */
  function tellExternals(before: readonly string[], after: readonly string[]): void {
    const moved = [...before.filter((i) => !after.includes(i)), ...after.filter((i) => !before.includes(i))];
    if (moved.length > 0) tellConversations(deps, moved);
  }

  const roomExists = (c: Ctx) =>
    c.json({ error: 'A room with this name already exists', code: 'chat_room_exists' }, 409);

  api.route(byId['chat.rooms'], async (c) => {
    if (!rooms.enabled) return unavailable(c);
    const userId = c.get('userId');
    if (!(await placeOf(db, userId))) return notFound(c);
    const list = await listRoomRecords(db, userId);
    return c.json({ rooms: list.map((r) => rooms.present(r, userId)) }, 200);
  });

  api.route(byId['chat.createRoom'], async (c, { body }) => {
    if (!rooms.enabled) return unavailable(c);
    const userId = c.get('userId');
    const seat = await placeOf(db, userId);
    if (!seat || seat.external) return notFound(c);
    const ids = body.access === 'org' ? [] : (body.memberIds ?? []).map((i) => i.toLowerCase());
    if (!(await allKnown(seat, ids))) return notFound(c);
    let id: string;
    try {
      id = await createRoomRow(
        db,
        seat.orgId,
        userId,
        { name: body.name, access: body.access, memberIds: ids, limit: body.limit ?? null },
        seat.role === 'admin',
      );
    } catch (err) {
      if (err instanceof RoomNameTakenError) return roomExists(c);
      if (err instanceof ExternalRefusedError) return adminRequired(c);
      if (err instanceof RoomLimitError) {
        return c.json({ error: 'Too many voice rooms', code: 'chat_room_limit' }, 409);
      }
      throw err;
    }
    const room = await roomRecord(db, userId, id);
    if (!room) return notFound(c);
    rooms.changed(seat.orgId, { see: id });
    tellExternals([], await externalsIn(db, id));
    return c.json({ room: rooms.present(room, userId) }, 201);
  });

  api.route(byId['chat.updateRoom'], async (c, { params, body }) => {
    const found = await seen(c, params.id);
    if (found instanceof Response) return found;
    const userId = c.get('userId');
    const { room } = found;
    if (!mayManageRoom(room, userId)) return managerRequired(c);
    const ids = body.memberIds?.map((i) => i.toLowerCase());
    if (ids && !(await allKnown(found.seat, ids))) return notFound(c);
    const before = await viewersOf(db, room.id);
    const externals = await externalsIn(db, room.id);
    try {
      await updateRoomRow(
        db,
        room,
        { name: body.name, access: body.access, memberIds: ids, limit: body.limit },
        found.seat.role === 'admin',
      );
    } catch (err) {
      if (err instanceof RoomNameTakenError) return roomExists(c);
      if (err instanceof ExternalRefusedError) return adminRequired(c);
      if (err instanceof AdminStaysError) return adminStays(c);
      throw err;
    }
    // Whoever the change shuts out is disconnected before the answer.
    await enforce();
    rooms.changed(room.orgId, { see: room.id, users: before });
    tellExternals(externals, await externalsIn(db, room.id));
    const after = await roomRecord(db, userId, room.id);
    // A creator who made their own room hidden stays in it; an admin always sees it.
    return after ? c.json({ room: rooms.present(after, userId) }, 200) : notFound(c);
  });

  api.route(byId['chat.setRoomSettings'], async (c, { params, body }) => {
    const found = await seen(c, params.id);
    if (found instanceof Response) return found;
    const userId = c.get('userId');
    await setRoomHidden(db, found.room.id, userId, body.hidden);
    tell(deps, [userId], { type: 'chat', kind: 'rooms' });
    return c.json({ settings: { hidden: body.hidden } }, 200);
  });

  api.route(byId['chat.deleteRoom'], async (c, { params }) => {
    const found = await seen(c, params.id);
    if (found instanceof Response) return found;
    const { room } = found;
    if (!mayManageRoom(room, c.get('userId'))) return managerRequired(c);
    const before = await viewersOf(db, room.id);
    const externals = await externalsIn(db, room.id);
    if (!(await deleteRoomRow(db, room.orgId, room.id))) return notFound(c);
    await rooms.closeRoom(room.orgId, room.id, before);
    tellExternals(externals, []);
    return c.json({ ok: true as const }, 200);
  });

  api.route(byId['chat.joinRoom'], async (c, { params }) => {
    const found = await seen(c, params.id);
    if (found instanceof Response) return found;
    const { room } = found;
    if (!mayEnter(room)) return forbidden(c);
    const userId = c.get('userId');
    const sessionId = c.get('session').id;
    if (!sessionId) return c.json({ error: 'Not authenticated' }, 401);
    // Each join asks LiveKit: a person may not queue them (the limit is per person, not per address).
    const attempt = deps.auth.limiter.consume(
      `chat-room-join:${userId}`,
      JOIN_LIMIT.max,
      JOIN_LIMIT.windowMs,
    );
    if (attempt.limited)
      return tooMany(c, attempt.resetMs, { error: 'Too many requests', code: 'rate_limited' });
    const { rows } = await sql<{ name: string }>`
      SELECT coalesce(nullif(display_name, ''), username) AS name FROM users WHERE id = ${userId}::uuid`.execute(
      db,
    );
    try {
      const join = await rooms.join(room, { id: userId, name: rows[0]?.name ?? userId }, sessionId);
      c.header('Cache-Control', 'no-store');
      return c.json(join, 200);
    } catch (err) {
      if (err instanceof RoomBusyError) {
        return tooMany(c, 5_000, { error: 'This room is busy, try again', code: 'rate_limited' });
      }
      if (err instanceof RoomFullError) {
        return c.json({ error: 'This room is full', code: 'chat_room_full' }, 409);
      }
      if (err instanceof LiveKitError) {
        log.warn({ err, roomId: room.id }, 'join refused: LiveKit does not answer');
        return unreachable(c);
      }
      throw err;
    }
  });

  api.route(byId['chat.muteRoomParticipant'], async (c, { params }) => {
    const found = await seen(c, params.id);
    if (found instanceof Response) return found;
    const { room } = found;
    if (!mayManageRoom(room, c.get('userId'))) return managerRequired(c);
    if (!mayEnter(room)) return forbidden(c);
    try {
      return (await rooms.mute(room.orgId, room.id, params.identity))
        ? c.json({ ok: true as const }, 200)
        : notFound(c);
    } catch (err) {
      if (err instanceof LiveKitError) return unreachable(c);
      throw err;
    }
  });

  api.route(byId['chat.roomPresence'], async (c, { params, body }) => {
    const found = await seen(c, params.id);
    if (found instanceof Response) return found;
    const userId = c.get('userId');
    const sessionId = c.get('session').id;
    if (!sessionId) return c.json({ error: 'Not authenticated' }, 401);
    const attempt = deps.auth.limiter.consume(
      `chat-room-presence:${userId}`,
      PRESENCE_LIMIT.max,
      PRESENCE_LIMIT.windowMs,
    );
    if (attempt.limited)
      return tooMany(c, attempt.resetMs, { error: 'Too many requests', code: 'rate_limited' });
    // Only the call of this very session, in this room: anything else answers as a room that does not exist.
    return rooms.setDeafened(found.room.id, userId, sessionId, body.deafened)
      ? c.json({ ok: true as const }, 200)
      : notFound(c);
  });

  api.route(byId['chat.removeRoomParticipant'], async (c, { params }) => {
    const found = await seen(c, params.id);
    if (found instanceof Response) return found;
    const { room } = found;
    if (!mayManageRoom(room, c.get('userId'))) return managerRequired(c);
    try {
      return (await rooms.kick(room.orgId, room.id, params.identity))
        ? c.json({ ok: true as const }, 200)
        : notFound(c);
    } catch (err) {
      if (err instanceof LiveKitError) return unreachable(c);
      throw err;
    }
  });

  // The webhook: no session; its token, bound to the exact bytes of the body, is the credential. Nothing of the
  // token or the body is logged. A wrong one costs the sender's address a failure.
  const limiter = deps.auth.limiter;
  api.route(
    webhookRoute,
    async (c) => {
      const cfg = deps.config.livekit;
      if (!cfg || !rooms.enabled) return unavailable(c);
      const failures = `chat-rooms-hook-fail:${rateLimitAddress(clientIp(c))}`;
      const attempt = limiter.consume(
        failures,
        ROOMS_HOOK_FAILURE_LIMIT.max,
        ROOMS_HOOK_FAILURE_LIMIT.windowMs,
      );
      if (attempt.limited) return tooMany(c, attempt.resetMs, { error: 'Too many requests' });
      const raw = new Uint8Array(await c.req.arrayBuffer());
      if (raw.byteLength > WEBHOOK_BODY_MAX) return c.json({ error: 'Request too large' }, 413);
      const event = readWebhook(cfg, c.req.header('authorization'), raw, Math.floor(deps.auth.now() / 1000));
      if (!event) {
        log.warn({ ip: clientIp(c) }, 'LiveKit webhook refused');
        return c.json({ error: 'Unauthorized' }, 401);
      }
      limiter.release(failures);
      try {
        await rooms.handleEvent(event);
      } catch (err) {
        // Answered 200 all the same: the reading of LiveKit every 30 seconds settles what this event missed.
        log.warn({ err, event: event.event }, 'LiveKit webhook not applied');
      }
      return c.json({ ok: true as const }, 200);
    },
    { rawBody: true },
  );
}
