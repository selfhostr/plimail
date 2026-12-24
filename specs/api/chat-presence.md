# Team chat presence API

The status each member of an organisation shows to the others in the team chat ([chat.md](chat.md)): online,
away, do-not-disturb or offline. Server only here; the web and the apps draw it. New in the rewrite, no old route.
Contract: `packages/contract/src/api/chat-presence.ts`. Server: `apps/api/src/routes/chatPresence.ts` and
`apps/api/src/chat/presence.ts`. Storage: `chat_presence_settings` (migration `0076_chat_profile`, new table).

## Model

- **Chosen status.** A member may choose `online`, `away`, `dnd` (do-not-disturb) or `offline` (appear offline),
  or nothing (`null`, the default): automatic. The choice stays until they change it.
- **Calendar.** `calendarDnd` (on by default): while an event of the member's calendar is in progress, they show
  `dnd`, and their status goes back once it ends. An event counts when it has a start and end time (not all-day),
  is not cancelled, and is in a calendar the member shows (visible, not ignored); recurring events count on each
  occurrence. Nothing of the event (title, time, place) is ever shown to the others: only `source: "calendar"`.
- **Sockets.** A member with an open `/ws` socket on this process (any tab or app) is connected.
- **Effective status**, the first rule that holds:
  1. not connected: `offline`, source `auto`;
  2. chosen `offline`: `offline`, source `manual` for the member alone. Everyone else is told `auto`, as for a member who
     is not connected, so that nothing tells when someone who appears offline comes and goes;
  3. `calendarDnd` on and an event in progress: `dnd`, source `calendar`;
  4. a chosen status: that status, source `manual`;
  5. otherwise `online`, source `auto`.
- **When it is worked out.** On each read, from what the server holds in memory: the sockets, the chosen status
  of each connected member (read when their first socket opens and when they change it) and whether an event of
  theirs is in progress. A light job looks at the calendars of the connected members with `calendarDnd` on once a
  minute, so the switch to and from `dnd` comes within a minute of the event's start and end; it also reads the
  chosen statuses again, for a change made through another process.
- `ChatMember.online` ([chat.md](chat.md#shapes)) is true when the effective status is not `offline`: a member who
  appears offline is offline there too.

## Visibility and security

- Presence is shown to the members of the member's organisation only. A user in no organisation gets `404 {
  "error": "Not found", "code": "chat_not_found" }` from every route below and is sent no `presence` event.
- The settings are the caller's own: there is no route to read or change another member's.
- Personal API tokens reach none of these routes (none is in the allowlist, [api-tokens.md](api-tokens.md)).

## Shapes

- `ChatPresence`: `{ userId, status: "online" | "away" | "dnd" | "offline", source: "manual" | "auto" |
  "calendar" }`.
- `ChatPresenceSettings`: `{ status: "online" | "away" | "dnd" | "offline" | null, calendarDnd: boolean,
  effective: ChatPresence }`. `status` is the chosen one (`null`: automatic); `effective` is what the others see
  (but for the source of a chosen `offline`, above).

Every route below needs a session (`401` otherwise), and the write needs `X-Requested-With` like every write.

## chat.presence

`GET /api/chat/presence`. 200 `{ "presence": ChatPresence[] }`: one entry per member of the caller's
organisation, the caller included.

## chat.presenceSettings

`GET /api/chat/presence/settings`. 200 `ChatPresenceSettings`.

## chat.updatePresenceSettings

`PATCH /api/chat/presence/settings`. Body `{ "status"?: "online" | "away" | "dnd" | "offline" | null,
"calendarDnd"?: boolean }`, at least one of them (`400 { "error": "Invalid body: ..." }` otherwise). `status: null`
goes back to automatic. 200 `ChatPresenceSettings`, as now stored. When the effective status changes, every member
of the organisation gets a `presence` event.

## Push notifications

Chat pushes to the phones (when the team chat sends them) stay silent for a member in do-not-disturb, asked
through `isDoNotDisturb(userId)` (`apps/api/src/chat/presence.ts`). It reads the stored settings, not the sockets
(a member with open sockets may still get pushes, [chat.md#push-notifications](chat.md#push-notifications)): true when the member chose `dnd`, or
when `calendarDnd` is on and an event of their calendar is in progress (same rules as above). A chosen `offline`
is not do-not-disturb. A read that fails counts as not in do-not-disturb.

## WebSocket

`{ "type": "chat", "kind": "presence", "presence": ChatPresence }` ([ws.md](../ws.md#chat)), to every member of
the organisation (the member's own sockets too), each time what the others see of a member changes (never for one who
appears offline and opens or closes the app): their first socket opens or their last one closes, they change their settings, an event of their calendar starts or ends. The
status is chosen through REST, never on the socket. On a reconnect the web reads `chat.presence` again.

An [external person](chat.md#external-people) reads, and is told of, the people they know only.

Source: none in the old backend (new feature, asked by Noé, 2026-12-17).
