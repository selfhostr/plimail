// Team chat voice rooms: talk in a group and share screens, like a voice channel. The media goes through a LiveKit
// server; this API decides who sees and enters a room and hands out short-lived join tokens. Behaviour:
// specs/api/chat-rooms.md.
import { z } from 'zod';
import { CodedErrorBody, ErrorBody, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/chat-rooms.md';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

export const CHAT_ROOM_NAME_MAX = 80;
/** Most people a room may be set to hold. */
export const CHAT_ROOM_LIMIT_MAX = 50;
/** Most voice rooms of one organisation. */
export const CHAT_ROOMS_PER_ORG = 100;

/**
 * Who gets in. `org`: every member of the organisation sees the room and enters it. `members`: only its members
 * enter; the others see it with a lock. `hidden`: only its members enter, and nobody else knows it exists.
 */
export const ChatRoomAccess = z.enum(['org', 'members', 'hidden']);
export type ChatRoomAccess = z.infer<typeof ChatRoomAccess>;

/** Someone in a room now. */
export const ChatRoomParticipant = z.object({
  /** The LiveKit identity: the user's id for a member, `bot:<id>` for a bot. */
  identity: z.string(),
  kind: z.enum(['member', 'bot']),
  /** Null for a bot. */
  userId: z.string().nullable(),
  name: z.string(),
  joinedAt: z.string(),
  /** No open microphone. */
  muted: z.boolean(),
  /** The person turned their sound off: they hear nothing (and their microphone is closed). Absent: no. Since v2.6. */
  deafened: z.boolean().optional(),
  sharingScreen: z.boolean(),
  /** The camera is on. */
  camera: z.boolean(),
  /** What a bot says it does (specs/api/chat-bots.md#voice); null or absent: nothing. Since v2.5. */
  status: z.object({ text: z.string(), url: z.string().nullable() }).nullable().optional(),
});
export type ChatRoomParticipant = z.infer<typeof ChatRoomParticipant>;

export const ChatRoom = z.object({
  id: z.string(),
  name: z.string(),
  access: ChatRoomAccess,
  /** Most people at once; null: CHAT_ROOM_LIMIT_MAX. */
  limit: z.number().int().positive().nullable(),
  createdBy: z.string().nullable(),
  /** The caller may enter. */
  canJoin: z.boolean(),
  /** The caller may rename, configure and delete the room, and remove or mute people. */
  canManage: z.boolean(),
  /** The members of a `members` or `hidden` room; empty for `org`, and for a caller who may not enter. */
  memberIds: z.array(z.string()),
  /** Who is in it now, by arrival. Empty for a caller who may not enter. */
  participants: z.array(ChatRoomParticipant),
  /** The caller took it off their list (specs/api/chat.md#mute-and-hide); unrelated to `access`. Since v2.6. */
  hidden: z.boolean().optional(),
});
export type ChatRoom = z.infer<typeof ChatRoom>;

/** What livekit-client needs to connect. `token` is a secret of the caller, good for one minute. */
export const ChatRoomJoin = z.object({ url: z.string(), token: z.string(), identity: z.string() });
export type ChatRoomJoin = z.infer<typeof ChatRoomJoin>;

const RoomName = z.string().trim().min(1).max(CHAT_ROOM_NAME_MAX);
const Limit = z.number().int().min(2).max(CHAT_ROOM_LIMIT_MAX).nullable();
const MemberIds = z.array(uuid).max(500);
const RoomParams = z.object({ id: uuid });
const ParticipantParams = z.object({ id: uuid, identity: z.string().min(1).max(80) });
const NotFound = CodedErrorBody;

export const chatRoomRoutes = defineRoutes([
  {
    id: 'chat.rooms',
    method: 'GET',
    path: '/api/chat/rooms',
    auth: 'session',
    responses: { 200: z.object({ rooms: z.array(ChatRoom) }), 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#chatrooms`,
  },
  {
    id: 'chat.createRoom',
    method: 'POST',
    path: '/api/chat/rooms',
    auth: 'session',
    body: z.object({
      name: RoomName,
      access: ChatRoomAccess,
      memberIds: MemberIds.optional(),
      limit: Limit.optional(),
    }),
    responses: {
      201: z.object({ room: ChatRoom }),
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      409: CodedErrorBody,
    },
    spec: `${SPEC}#chatcreateroom`,
  },
  {
    id: 'chat.updateRoom',
    method: 'PATCH',
    path: '/api/chat/rooms/:id',
    auth: 'session',
    params: RoomParams,
    body: z.object({
      name: RoomName.optional(),
      access: ChatRoomAccess.optional(),
      memberIds: MemberIds.optional(),
      limit: Limit.optional(),
    }),
    responses: {
      200: z.object({ room: ChatRoom }),
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      409: CodedErrorBody,
    },
    spec: `${SPEC}#chatupdateroom`,
  },
  {
    id: 'chat.setRoomSettings',
    method: 'PATCH',
    path: '/api/chat/rooms/:id/settings',
    auth: 'session',
    params: RoomParams,
    body: z.object({ hidden: z.boolean() }),
    responses: {
      200: z.object({ settings: z.object({ hidden: z.boolean() }) }),
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#chatsetroomsettings`,
  },
  {
    id: 'chat.deleteRoom',
    method: 'DELETE',
    path: '/api/chat/rooms/:id',
    auth: 'session',
    params: RoomParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: CodedErrorBody, 404: NotFound },
    spec: `${SPEC}#chatdeleteroom`,
  },
  {
    id: 'chat.joinRoom',
    method: 'POST',
    path: '/api/chat/rooms/:id/join',
    auth: 'session',
    params: RoomParams,
    responses: {
      200: ChatRoomJoin,
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      409: CodedErrorBody,
      429: CodedErrorBody,
      502: CodedErrorBody,
    },
    spec: `${SPEC}#chatjoinroom`,
  },
  {
    id: 'chat.muteRoomParticipant',
    method: 'POST',
    path: '/api/chat/rooms/:id/participants/:identity/mute',
    auth: 'session',
    params: ParticipantParams,
    responses: {
      200: OkBody,
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      502: CodedErrorBody,
    },
    spec: `${SPEC}#chatmuteroomparticipant`,
  },
  {
    id: 'chat.roomPresence',
    method: 'POST',
    path: '/api/chat/rooms/:id/presence',
    auth: 'session',
    params: RoomParams,
    body: z.object({ deafened: z.boolean() }),
    responses: {
      200: OkBody,
      400: ErrorBody,
      401: ErrorBody,
      404: NotFound,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#chatroompresence`,
  },
  {
    id: 'chat.removeRoomParticipant',
    method: 'DELETE',
    path: '/api/chat/rooms/:id/participants/:identity',
    auth: 'session',
    params: ParticipantParams,
    responses: {
      200: OkBody,
      400: ErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: NotFound,
      502: CodedErrorBody,
    },
    spec: `${SPEC}#chatremoveroomparticipant`,
  },
]);
