# Team chat bots API

Bots of the team chat: programs run by the organisation (the music bot djsnake is the first) that take commands in
one channel made for them and may play sound in a [voice room](chat-rooms.md). Contract:
`packages/contract/src/api/chat-bots.ts`. Server: `apps/api/src/routes/chatBots.ts`, `apps/api/src/routes/botApi.ts`
and `apps/api/src/chat/bots.ts`. Storage: migration `0088_chat_bots` (new tables only).

## The bot channel

- An organisation has one bot channel at most: a team (`ChatConversation.bots: true`), created as `bots` (or `bots-2`...
  when the name is taken) with the first bot, with every member in it. Members who join the organisation later are added
  to it. It is then managed like any team: its creator and the organisation admins choose who is in it, rename it, or
  delete it (the next created bot, or a bot reading its channel, makes it again). It is never a posts channel.
- Every bot of the organisation reads and writes this channel, and no other: a bot never sees a message of a discussion
  channel or of a direct message.
- The channel is quiet: its messages send no push and no desktop notification, count in no `unread`, `mentioned` nor
  `unreadTotal`, except a message that mentions the reader by name.
- The web lists the channel under its bots, among the people of the chat and after all of them, never among the teams: each bot, with its
  `Bot` tag, opens it. It says so to a person who types a known command elsewhere, before sending; the server does
  nothing special.
- Quiet means, on every path: no push and no Web Push (the push rules answer `silent` to anyone the message does not
  mention, before any other rule), no `unread` and no `unreadTotal` count, no `mentioned`. The messages still reach the
  members' sockets as ordinary `message` events. It cannot be made a posts channel (`400 chat_bot_channel_posts`).
  Nobody can delete a bot's message (it has no author).

## Bots and tokens

- Organisation admins create, change and delete bots (`403 chat_admin_required`), in the web under Settings >
  Administration > Bots. Every member sees them.
- A token is `plb_` and 32 random bytes in base64url. Only its SHA-256 is stored; it is shown once, and looked up by that
  hash (compared in constant time) and never logged. It opens the `/api/bot/*` routes and nothing else; no session, API
  token or device token opens these, and a cookie sent with them is ignored. They need no `X-Requested-With` and answer no
  CORS. A wrong token is `401 bot_token_invalid`; only wrong tokens count: 30 of them from one address in 15 minutes
  add `Retry-After` to the refusal. A good token is looked up first and never throttled by that count (many bots may
  share an address).
- Disabling, deleting or renewing the token of a bot ends its long poll and takes it out of its voice room at once.
- Limits per bot: 60 messages and 120 edits or statuses per minute, 10 room entries per minute, 2 long polls at once
  (`429 rate_limited`, `Retry-After`), 10 command lists per minute, and 120 per minute of `me`, `voice` and polls with
  `wait=0` together. A command list identical to the stored one changes nothing and sends no event.

## Voice

A bot enters only the room where the person who called it is: `messageId` names a message of the bot channel, written by a
person at most 5 minutes ago, starting with the bot's prefix followed by a letter, digit, `_` or `-` (a name; `! play` and
`!!` are no command), whose author is in a room now (a `members` or `hidden` room too). The token has the
identity `bot:<id>`, may publish its sound (source microphone), and may NOT subscribe: a bot hears nobody and sees no
screen. It takes no place of the room's `limit` (LiveKit's own cap of the room leaves room for the bots). It does not depend on a
session: the session check of the rooms never removes it. It is taken out, at once and wherever LiveKit has it, when the
bot is disabled, deleted or given a new token, and a connection of a bot that is gone, disabled or of another org is refused
on arrival. The LiveKit token carries a keyed hash of the bot's current API token (attribute `b`): a connection holding the
hash of a token that was renewed is refused on arrival and taken out at the next reading, even if LiveKit refreshed its
own token or was down at the renewal.

A command gives the bot a grant for that room, and a bot may be in a room only on a grant: it is taken back by any removal
(a manager's, an eject, the end of the token) and by an absence longer than 30 seconds (a dropped connection may come back
within that). A connection without a grant is refused on arrival and removed at the next reading; after an API restart,
bots already in a room at the first reading are kept. A bot is in one room at a time, also after a lost webhook; a command
from another room moves it only when no person is left in its room (`409 bot_busy` otherwise). It is taken out when nobody
has been in the room for 5 minutes. A room manager removes it like anyone. A bot whose process restarts waits for a new
command.

A bot repeats what it reads in a channel everyone sees, so it is told the name of a room only when the room is open to the
whole organisation (`access: org`). For any other room `roomName` is `null` (`joinVoice`, `voice`) and `bot_busy` says
only "Already in another room".

`ChatRoomParticipant.status` (v2.5) is what the bot shows on its tile.

## Shapes

`ChatBot`, `ChatBotCommand`, `ChatBotStatus`: see the contract. A message of a bot has `authorId: null`, the bot's name
as `authorName`, `webhook: false` and `botId` (v2.5). A bot's message may carry a `card`: a title of at
most 200 characters and 20 fields, as an incoming webhook's. A request of a bot is at most 128 KB (`413`).

## chat.bots

`GET /api/chat/bots`. 200 `{ "bots", "channelId" }`, by name. An [external person](chat.md#external-people) who is not in
the bot channel gets `{ "bots": [], "channelId": null }`.

## chat.createBot

`POST /api/chat/bots`. 201 `{ "bot", "token", "channelId" }`, `Cache-Control: no-store`. Name taken: `409 chat_bot_exists`.
Prefix taken by another bot of the organisation: `409 chat_bot_prefix_taken`. More than 20: `409 chat_bot_limit`.

## chat.updateBot

`PATCH /api/chat/bots/:id`. 200 `{ "bot" }`. Same 409s.

## chat.renewBotToken

`POST /api/chat/bots/:id/token`. 200 `{ "token" }`, `no-store`. The former token stops at once.

## chat.deleteBot

`DELETE /api/chat/bots/:id`. Its messages stay, with its name. 200 `{ "ok": true }`.

## botApi.me

`GET /api/bot/me`. Who the bot is, its channel, and `lastSeq`.

After a [restore](admin.md#backup-team-chat) a bot has to start again from `lastSeq` of this answer and forget the number it
had: restored from a backup without secrets the messages of the channel have new numbers, so an old one gives it its past
commands again (that restore turns it off anyway, until it is given a new token), and on another server its old number may be
above every message there, so that it hears nothing.

## botApi.setCommands

`PUT /api/bot/commands`. Replaces the list shown in the help and in the completion of the bot channel.

## botApi.messages

`GET /api/bot/messages?after=<seq>&wait=<0 to 25>`. The messages people wrote in the bot channel after `after`, oldest
first, at most 100; never those of a bot or a webhook. Without any, the answer waits up to `wait` seconds for one.
`lastSeq` is what to send next (`after` itself when nothing came). Nothing is stored per bot: a bot that was away
decides itself what is too old. `wait` above 25 is read as 25. A new message of a person wakes the poll at once (the
server does not poll its database); the poll ends with `401 bot_token_invalid` when its token is renewed or the bot is
disabled or deleted, and with an empty answer when the server stops.

## botApi.sendMessage

`POST /api/bot/messages`. 201 `{ "message" }`. Mentions work as for a person.

## botApi.editMessage

`PATCH /api/bot/messages/:id`. One of its own messages, to keep a "now playing" message up to date. 200 `{ "message" }`.
An edit notifies nobody (no push; the members' sockets get the ordinary `edit` event) and does not mark the message as
edited (`editedAt` stays null). A `card` left out is kept, `null` removes it; mentions are read again from the new text.

## botApi.joinVoice

`POST /api/bot/voice/join`. 200 `{ "url", "token", "identity", "roomId", "roomName" }` (`roomName` null for a room that is not open to the
organisation), `no-store`. `404 chat_not_found`:
no such message in the bot channel. `409 bot_command_stale`: older than 5 minutes. `409 bot_caller_not_in_room`: its
author is in no room. `409 bot_busy`. `403 chat_room_forbidden`: not a command of this bot. `404
chat_rooms_unavailable`, `502 chat_rooms_unreachable`: as in [chat-rooms.md](chat-rooms.md).

## botApi.voice

`GET /api/bot/voice`. The room the bot is in and the people in it.

## botApi.setVoiceStatus

`PUT /api/bot/voice/status`. What its tile says; null clears it. Cleared when it leaves.

## WebSocket

A `chat` event of kind `bots` (no other field): the bots or their commands changed, read `chat.bots` again. A new or
edited bot message is an ordinary `message` or `edit` event to the members of the channel.
