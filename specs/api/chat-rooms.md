# Team chat voice rooms API

Rooms of the team chat where members talk in a group and share screens. New in the rewrite. Contract:
`packages/contract/src/api/chat-rooms.ts`. Server: `apps/api/src/routes/chatRooms.ts`, `apps/api/src/chat/rooms.ts`
and `apps/api/src/chat/livekit.ts`. Storage: migration `0087_chat_rooms` (new tables only). A room is not a
`ChatConversation`: apps that do not know rooms never see one.

## Media server

Audio and screens go through a [LiveKit](https://github.com/livekit/livekit) server (Apache-2.0) run next to
Plimail; no media passes through the API. Environment, all four or none (a part of them is a boot config error):

- `LIVEKIT_URL`: the address the API calls (`http://livekit:7880`).
- `LIVEKIT_PUBLIC_URL`: the address the browsers connect to (`wss://rtc.example.com`).
- `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` (32 characters or more). The secret is never logged nor sent.

Without them `chat.me` says `features.rooms: false`, the web shows no room, and every route here answers
`404 { "error": "Voice rooms are not set up", "code": "chat_rooms_unavailable" }`.

`connect-src` of the Content-Security-Policy gains the public address when set, following its scheme: `wss://host`
gives `wss://host https://host`, `ws://host` (labs, local tests) gives `ws://host http://host`. Any other scheme is a boot
config error. A plain `ws://` address on a host that is not loopback or private is warned about at boot.
`Permissions-Policy` allows `microphone=(self)`, `camera=(self)` and `display-capture=(self)`. With LiveKit configured, `script-src` also carries
`'wasm-unsafe-eval'`: the noise reduction of the microphone is WebAssembly (no JavaScript eval is allowed).

## Access

- Every route reads the caller's organisation on each request and is bounded by it, as in
  [chat.md](chat.md#visibility-and-security). Outside an organisation: `404 chat_not_found`. Personal API tokens
  reach no route here.
- `access` is `org` (every member sees and enters), `members` (only its members enter; the others see its name with
  a lock, `canJoin: false`, without who is in it) or `hidden` (for anyone else the room does not exist: `404
  chat_not_found`, never a 403).
- Any member of the organisation creates a room. Its creator and the organisation admins manage it (`403
  chat_room_manager_required` otherwise). An [organisation admin](chat.md#organisation-admins) is a member of every
  `members` or `hidden` room, so sees, enters and manages them all. The creator of a `members` or `hidden` room is
  always a member of it, for as long as they are in the organisation; removed from it and added again, they are not its
  creator any more.
- An [external person](chat.md#external-people) sees and enters only the `members` and `hidden` rooms an organisation
  admin put them in, and creates none.
- Losing access (removed from the room or the organisation, access narrowed, account disabled or deleted) takes the
  person out of the room at once.
- One connection per user: entering a room leaves the room they were in, on any device.

## Join tokens

An access token of LiveKit (JWT, HS256) valid 60 seconds, for one LiveKit room (`<orgId>.<roomId>`), with the
user's id as identity and their display name, granting `roomJoin`, `canSubscribe`, `canPublish` limited to the
microphone, the camera, the screen and its sound, and no admin grant. LiveKit renews the token of a connected client by
itself, so a removed person could come back on a renewed one: the server checks the access again on every
`participant_joined` it is told of, and removes who has none. A manager's plain removal (access unchanged) does not
block a rejoin.

## Sessions and calls

A bot ([chat-bots.md](chat-bots.md#voice)) is a participant with the identity `bot:<id>`, `kind: bot`. Its token may publish
the microphone only and may not subscribe, carries no session attribute, and holds no place of the room's `limit`.

A call belongs to the session (cookie session or device token) that asked for the join, and ends with it. The token
carries, as a participant attribute `s`, an opaque reference of that session: a keyed hash (HMAC with the LiveKit
secret), never the session id, because the other participants can read attributes. The call ends, at once, when its
session logs out, locks, expires, is revoked (alone, with the others, by an admin, by a password change, set or reset),
or its device is revoked; every such path closes the session's sockets and the calls follow. Another session of the same
person keeps its own call when only one session ended. It does not depend on memory: on each `participant_joined` and at
each reading of LiveKit (every 3 seconds while a room has people, else 30) a member whose token names no open, unlocked
session of theirs is removed, so a token LiveKit renewed, a lost webhook or an API restart change nothing. A removal is
decided on one connection (its sid) and its own reference, never on the person alone: someone found on another
connection, or LiveKit not answering, means nothing is removed and the next reading decides. A webhook that shows no
attribute proves nothing (the event may precede it): only a reference naming no open session is refused at arrival, and
the reading of LiveKit, which carries the attributes, removes a member left without one. After a failed reading or a
failed removal (or closing of a room) the 3 second period is kept until one reading goes through clean. Two connections of one person are
ordered by LiveKit's date, then by sid; the older one goes. Lowering a room's limit sends nobody out. Each removal is logged at info with its reason.

## Shapes

`ChatRoom`, `ChatRoomParticipant` and `ChatRoomJoin`: see the contract. Rooms are sorted by name. Who is in a room is
kept in memory from the LiveKit webhooks, and read again from LiveKit at start, every 30 seconds, and every 3 seconds
while any room has people (LiveKit sends no webhook when a microphone is muted, so `muted` follows within about 5 seconds: LiveKit v1.14.1 stores a track mute at once (`onTrackUpdated`, then `StoreParticipant`), so the delay is ours, a reading of at most 3 seconds plus the event coalescing of at most 1 second, then the client's own refresh;
with every room empty there is no faster polling). A LiveKit room that has no room of ours (deleted while LiveKit did not
answer, or a bot still in it) is closed again at each reading until LiveKit has done it. Closing a room (`DeleteRoom`)
needs LiveKit's `roomCreate` grant, listing `roomList`, the other calls `roomAdmin` on the room.

## chat.rooms

`GET /api/chat/rooms`. 200 `{ "rooms": ChatRoom[] }`: the rooms the caller may see. A LiveKit server that does not
answer gives empty `participants`, never an error.

## chat.createRoom

`POST /api/chat/rooms`. Body `{ "name", "access", "memberIds"?, "limit"? }`. `memberIds` (ids of the organisation,
`404 chat_not_found` otherwise) is ignored for `org`. A name already taken by a room the caller can see or not,
case-insensitive: `409 chat_room_exists`. This tells a member that a hidden room of that name exists; it is kept on
purpose (names are unique per organisation, and a renamed duplicate would be worse). Over 100 rooms: `409 chat_room_limit`. 201 `{ "room" }`.

## chat.updateRoom

`PATCH /api/chat/rooms/:id`. Same fields, all optional; `memberIds` replaces the list; one that takes out an
[organisation admin](chat.md#organisation-admins) is `409 chat_admin_stays`. 200 `{ "room" }`.

## chat.setRoomSettings

`PATCH /api/chat/rooms/:id/settings`. Body `{ "hidden": boolean }`: takes the room off the caller's own list, or puts it
back ([chat.md#mute-and-hide](chat.md#mute-and-hide)); nothing to do with `access: "hidden"`, and nobody else is told.
200 `{ "settings": { "hidden" } }`. Any room the caller sees; another is `404 chat_not_found`. `ChatRoom.hidden` gives it
back in [chat.rooms](#chatrooms). Being taken out of the room, no longer seeing it or leaving the organisation clears it.
Sends the `chat` event `rooms` to the caller's own sockets.

## chat.deleteRoom

`DELETE /api/chat/rooms/:id`. Everyone in it is disconnected. 200 `{ "ok": true }`.

## chat.joinRoom

`POST /api/chat/rooms/:id/join`. 200 `{ "url", "token", "identity" }`, `Cache-Control: no-store`. `403
chat_room_forbidden` for a `members` room the caller sees but may not enter. `409 chat_room_full` when `limit` people
are in it (the caller coming back does not count). `429 rate_limited` past 20 joins a minute for one person, or when several joins of that room already wait for LiveKit
(`Retry-After`). `502 chat_rooms_unreachable` when LiveKit does not answer; after a failure the API answers 502 at once for
5 seconds instead of queueing behind it.

## chat.muteRoomParticipant

`POST /api/chat/rooms/:id/participants/:identity/mute`. A manager who may enter the room mutes someone's microphone;
they can open it again themselves. 200 `{ "ok": true }`. Not in the room: `404 chat_not_found`.

## chat.roomPresence

`POST /api/chat/rooms/:id/presence`, body `{ "deafened": boolean }`. The caller says that they turned their sound off
(`true`) or on again, in the room they are in. It is per session: only the connection that carries the caller's own session
counts, so a second device in the room does not move it. Not in that room with this session, or a room the caller does not see:
`404 chat_not_found`. `429 rate_limited` past 30 calls in 10 seconds for one person. 200 `{ "ok": true }`. Nothing is stored: the
state is in memory, ends with the connection, survives the periodic reading of LiveKit, and the client sends it again after a
reconnection. `ChatRoomParticipant.deafened` is `true` for someone with their sound off and absent otherwise (absent
means no, so older apps are unaffected); the person's `muted` is true as well. It is shown with the same `rooms` WebSocket event.

## chat.removeRoomParticipant

`DELETE /api/chat/rooms/:id/participants/:identity`. A manager takes someone out; to keep them out, change the access.
200 `{ "ok": true }`.

## LiveKit webhook

`POST /api/chat/rooms/livekit-webhook`, `auth: none`, outside the contract (LiveKit's own format,
`application/webhook+json`). Authenticated by its `Authorization` JWT: HS256 with the API secret, `iss` the API key,
not expired, and `sha256` equal to the hash of the raw body; `401` otherwise. Used for `participant_joined`,
`participant_left`, `participant_connection_aborted`, `track_published`, `track_unpublished` and `room_finished`; any other event is ignored.

## WebSocket

A `chat` event of kind `rooms` (no other field) tells people to read `chat.rooms` again: a room was created, changed or
deleted, or someone came, left, muted or shared. It goes only to those whose view changes: for who is in a room, those who
may enter it; for a room made, changed or deleted, those who see it now or saw it before, and the organisation admins.
The members of a hidden room are not told of what happens in another one. Coalesced: at most one per second and
organisation, the last change always sent. Who speaks is not sent here: livekit-client gives it inside a room.

## In the web

- The left column of the chat lists each room with who is in it, in the server's order (arrival). For the room the user
  is in, muted, sharing and speaking come from the call itself. None of them moves a row.
- A call has one panel (room, microphone, sound, screen, leave) at the foot of the left column on every screen, a
  narrow one when the column is folded, and at the foot of the column of the settings. It says when the call is
  joining, reconnecting or failed, and why. It is hidden while the room itself is open, whose own bar has the same
  controls.
- A person in a room has a menu: their volume on this device, a message, and for who may manage the room their microphone
  and their place in it. There is none on oneself. A room has one too: enter or leave, and for who may manage it change
  or delete.
