# Team chat API

A simple team chat for the people of one organisation (v1, server and web; the mobile apps come later).
New in the rewrite, no old route. Contract: `packages/contract/src/api/chat.ts`. Server:
`apps/api/src/routes/chat.ts`, `apps/api/src/routes/chatAdmin.ts` and `apps/api/src/chat/`. Storage:
migration `0074_chat` (new tables only).

## Model

- **Organisation.** Created by hand by an instance admin ([chatAdmin.createOrg](#chatadmincreateorg)), who adds
  existing Plimail users to it, each as `admin` or `member`. A user belongs to one organisation at most (v1).
  All members of an organisation see each other. There are no invitations, no links between organisations and
  nobody from outside.
- **Team.** A named group (`support`, `général`, ...) of members of the organisation, created and edited by an
  organisation admin, who picks its members. One group conversation per team; a team is that conversation.
- **Direct message.** A one-to-one conversation between two members of the same organisation, opened by either
  of them ([chat.openDirect](#chatopendirect)). Opening it again returns the same conversation.
- **Message.** Plain text (1 to 4000 characters once trimmed of surrounding blank lines), the author's name, and
  for a webhook message a card (title, status, key/value rows). No files, no reactions, no editing and no
  deletion in v1. `seq` (a decimal string) orders the messages of the instance; the history is read by pages
  before a `seq`.
- **Unread.** Each member of a conversation keeps the last `seq` they read. `unread` counts the messages after
  it that someone else wrote (a webhook counts as someone else); `mentioned` is true when one of them mentions
  the member.
- **Mentions.** `@username` (case-insensitive, the whole username: the character before the `@` and the one after
  the name are not letters, digits, `_`, `@`, `.`, `+` or `-`, except a `.` followed by a space or the end of the
  text) names a member of the conversation; the server stores the ids it found in `mentions`. A name that is not
  a member of the conversation stays plain text.
- **Webhook.** An incoming URL of a team ([Incoming webhooks](#incoming-webhooks)).

## Visibility and security

- Chat exists only for users in an organisation. [chat.me](#chatme) says `org: null` to the others; the web
  then shows nothing of the chat. Every other `chat.*` route answers them
  `404 { "error": "Not found", "code": "chat_not_found" }`.
- Every chat table carries `org_id`, and composite foreign keys keep a conversation member, a message and a
  webhook in the organisation of their conversation, and a conversation member a member of that organisation.
- Every route reads the caller's organisation from `chat_org_members` on each request (never from the session),
  and every query is bounded by it. A conversation the caller is not a member of answers the same `404
  chat_not_found` as one that does not exist, whatever its organisation. A user id of another organisation
  (team members, direct message) is `404 chat_not_found` too.
- Team management needs the `admin` role in the organisation: `403 { "error": "Organisation admin required",
  "code": "chat_admin_required" }` otherwise. The instance admin routes (`/api/admin/chat/*`) need `is_admin`.
- Personal API tokens reach no chat route (none is in the allowlist, specs/api/api-tokens.md), except
  [chat.webhookIngress](#chatwebhookingress), which a token does not authenticate: its URL does.
- Chat is a module of its own (`apps/api/src/chat/`): it never calls the mail engine, and the engine never calls
  it. A chat error answers the chat request and goes no further.
- Removing a user from an organisation removes them from its conversations (their messages stay, with their
  name). Deleting the user keeps their messages with `authorId: null`. Deleting an organisation deletes
  everything of it.

## Shapes

- `ChatOrg`: `{ id, name }`.
- `ChatMember`: `{ id, username, displayName: string | null, role: "admin" | "member", online: boolean }`.
  `online`: the user holds an open `/ws` socket on this process and does not appear offline
  ([chat-presence.md](chat-presence.md)).
- `ChatConversation`: `{ id, kind: "team" | "direct", name, peer: ChatMember | null, unread, mentioned,
  lastMessageAt: ISO | null, lastReadSeq }`. `name` is the team's name, or for a direct message the other
  member's display name (else username); `peer` is that member (null for a team).
- `ChatMessage`: `{ id, seq, conversationId, authorId: uuid | null, authorName, webhookId: uuid | null,
  webhook: boolean, text, card: ChatCard | null, mentions: uuid[], createdAt }`.
- `ChatCard`: `{ title: string | null, status: "ok" | "warn" | "bad" | null, fields: { label, value }[] }`.
- `ChatTeam`: `{ id, name, memberIds: uuid[] }`.
- `ChatWebhook`: `{ id, name, createdAt, lastUsedAt: ISO | null, createdBy: string | null }` (the creator's
  display name or username).

Every route below needs a session (`401` otherwise) unless it says `auth: none`, and the writes need
`X-Requested-With` like every write.

## chat.me

`GET /api/chat/me`. 200 `{ "org": ChatOrg | null, "role": "admin" | "member" | null, "userId" }`. Never a 404:
this is how the web decides whether to show the chat.

## chat.members

`GET /api/chat/members`. 200 `{ "members": ChatMember[] }`: every member of the caller's organisation, the
caller included, sorted by display name then username.

## chat.conversations

`GET /api/chat/conversations`. 200 `{ "conversations": ChatConversation[] }`: the conversations the caller is a
member of. Teams first, by name; then direct messages, the most recent first.

## chat.teams

`GET /api/chat/teams`. Organisation admin. 200 `{ "teams": ChatTeam[] }`: every team of the organisation with
its members, by name, whether the admin is in it or not. No message is ever read here.

## chat.createTeam

`POST /api/chat/teams`. Organisation admin. Body `{ "name": string (1 to 80 characters, trimmed, a leading `#`
dropped), "memberIds": uuid[] (0 to 500) }`. Every id must be a member of the organisation (`404
chat_not_found` otherwise). A team with the same name (case-insensitive) answers `409 { "error": "A team with
this name already exists", "code": "chat_team_exists" }`.

201 `{ "team": ChatTeam }`. Each member is sent a `chat` event `conversations`.

## chat.updateTeam

`PATCH /api/chat/teams/:id`. Organisation admin. Body `{ "name"?: string, "memberIds"?: uuid[] }`, same rules.
`memberIds` replaces the member list: who leaves keeps nothing of the conversation (no history, no unread); who joins sees the
history, already read.

200 `{ "team": ChatTeam }`. Members before and after get a `conversations` event.

## chat.deleteTeam

`DELETE /api/chat/teams/:id`. Organisation admin. Deletes the team, its messages and webhooks. 200
`{ "ok": true }`; its members get a `conversations` event.

## chat.openDirect

`POST /api/chat/directs`. Body `{ "userId": uuid }`, a member of the organisation other than the caller (the
caller's own id is `400 { "error": "Cannot open a conversation with yourself" }`). Returns the direct message of
the pair, creating it the first time (both become members; both get a `conversations` event).

200 `{ "conversation": ChatConversation }`.

## chat.conversationMembers

`GET /api/chat/conversations/:id/members`. 200 `{ "members": ChatMember[] }`.

## chat.messages

`GET /api/chat/conversations/:id/messages?before=<seq>&limit=50`. `before`: digits (default: from the newest);
`limit`: 1 to 100, default 50. 200 `{ "messages": ChatMessage[], "hasMore": boolean }`, oldest first, the
`limit` messages just before `before`. `hasMore` says whether older ones exist.

## chat.send

`POST /api/chat/conversations/:id/messages`. Body `{ "text": string }` (1 to 4000 characters once trimmed;
`400 { "error": "Invalid body: text: ..." }` otherwise). 201 `{ "message": ChatMessage }`. The sender's read
mark moves to it. Each member gets a `chat` event `message`.
In a direct message whose other member left the organisation, `409 { "error": "The other person is no longer in
this conversation", "code": "chat_direct_closed" }` and nothing is stored.

## chat.markRead

`POST /api/chat/conversations/:id/read`. Body `{ "seq": string (digits) }`. Moves the caller's read mark
forward to `seq` (never back, never past the last message). 200 `{ "ok": true }`; the caller's other tabs get a
`chat` event `read`.

## Incoming webhooks

Optional, per team. A team member adds one with a name ([chat.createWebhook](#chatcreatewebhook)) and gets its
URL once: `<APP_URL>/api/chat/hooks/plch_<43 base64url characters>` (256 random bits). Only the SHA-256 of the
token is stored; a lost URL is replaced by a new webhook. Revoking deletes it at once (its messages stay, signed
with its name). A webhook also goes when its creator leaves the team or the organisation, or is deleted. Webhooks exist for teams only (a direct message answers `404 chat_not_found`). At most 20 per
team (`409 { "error": "Too many webhooks", "code": "chat_webhook_limit" }`).

## chat.webhooks

`GET /api/chat/conversations/:id/webhooks`. 200 `{ "webhooks": ChatWebhook[] }`, newest first.

## chat.createWebhook

`POST /api/chat/conversations/:id/webhooks`. Body `{ "name": string (1 to 80 characters, trimmed) }`.
201 `{ "webhook": ChatWebhook, "url": string }`. The URL is built on `APP_URL` (or the request's origin when
unset) and is never shown again.

## chat.revokeWebhook

`DELETE /api/chat/conversations/:id/webhooks/:webhookId`. 200 `{ "ok": true }`; an id not of this team is
`404 chat_not_found`.

## chat.webhookIngress

`POST /api/chat/hooks/:token`, `auth: none`. No session, no `X-Requested-With` needed (the token is the
credential). A session cookie plays no part; an `Authorization: Bearer` value is checked as on every `/api` route
(a bad one is 401) but grants nothing here. Body JSON:

```json
{
  "text": "Disk at 91 %",
  "title": "dev VM",
  "status": "warn",
  "fields": [{ "label": "Host", "value": "dev" }]
}
```

- `text`: required, 1 to 4000 characters. `title`: optional, up to 200. `status`: optional, `ok`, `warn` or
  `bad`. `fields`: optional, up to 20 rows, `label` 1 to 100 and `value` 1 to 1000 characters.
- A bad body is `400 { "error": "Invalid body: ..." }`; malformed JSON `400 { "error": "Invalid JSON body" }`.
- The body is capped at 64 KB (not the 1 MB of other routes): `413 { "error": "Request too large" }`.
- An unknown or revoked token is `404 { "error": "Not found" }`. Unknown tokens count per client address, checked
  before the token is looked up (a known token gives its hit back): past 30 in 15 minutes the address gets `429 { "error": "Too many requests", "code": "rate_limited" }` with
  `Retry-After`.
- One webhook may post 30 messages a minute; past that `429` as above.
- Every refusal (unknown token, body that does not validate, rate limit) is logged as a warning with the reason, the webhook id when
  known and the client address; never the token or the body.
- The token never reaches a log: wherever the API logs a request path (the 500 handler), it reads
  `/api/chat/hooks/[redacted]`. `last_used_at` is written only when a message is accepted.

201 `{ "ok": true, "id": "<message id>" }`. The message is signed with the webhook's name (`authorName`,
`webhook: true`), carries a card when `title`, `status` or `fields` is given, mentions nobody, and is sent to
the team as any message.

## Instance admin

Under `/api/admin/chat`, every route needs `is_admin` (`403 { "error": "Admin access required" }`).

## chatAdmin.listOrgs

`GET /api/admin/chat/orgs`. 200 `{ "orgs": { id, name, createdAt, memberCount }[] }`, by name.

## chatAdmin.createOrg

`POST /api/admin/chat/orgs`. Body `{ "name": string (1 to 100, trimmed) }`. 201 `{ "org": ChatOrg }`.

## chatAdmin.updateOrg

`PATCH /api/admin/chat/orgs/:id`. Body `{ "name": string }`. 200 `{ "org": ChatOrg }`; 404 when unknown.
Every member gets a `conversations` event.

## chatAdmin.deleteOrg

`DELETE /api/admin/chat/orgs/:id`. Deletes the organisation and everything in it. 200 `{ "ok": true }`. Its
former members get a `conversations` event (the web then reads `chat.me` again and hides the chat).

## chatAdmin.listMembers

`GET /api/admin/chat/orgs/:id/members`. 200 `{ "members": { userId, username, displayName, role }[] }`.

## chatAdmin.setMember

`PUT /api/admin/chat/orgs/:id/members/:userId`. Body `{ "role": "admin" | "member" }`. Adds the user to the
organisation, or changes their role. An unknown user or organisation is 404; a user already in another
organisation is `409 { "error": "This user is already in another organisation", "code": "chat_other_org" }`.
200 `{ "ok": true }`; the user gets a `conversations` event.

## chatAdmin.removeMember

`DELETE /api/admin/chat/orgs/:id/members/:userId`. Removes the user from the organisation and its
conversations. 200 `{ "ok": true }`; the user gets a `conversations` event.

## WebSocket

One event, `chat` ([ws.md](../ws.md#chat)), sent per user like every other; the socket stays push-only. Kinds:

- `message`: `{ "type": "chat", "kind": "message", "conversationId", "message": ChatMessage }`, to every member
  of the conversation (the sender's tabs too).
- `read`: `{ "type": "chat", "kind": "read", "conversationId", "seq" }`, to the reader's sockets.
- `conversations`: `{ "type": "chat", "kind": "conversations" }`: the list of conversations or the
  organisation changed; read `chat.me` and `chat.conversations` again.
- `profile`: `{ "type": "chat", "kind": "profile", "userId" }`: the name or chat photo of a member changed
  ([chat-profile.md](chat-profile.md#websocket)).
- `presence`: `{ "type": "chat", "kind": "presence", "presence": ChatPresence }`: what a member shows changed
  ([chat-presence.md](chat-presence.md#websocket)).

On a reconnect the web reads `chat.conversations` and the open conversation's last page again.

## v2

Not in v1: mobile apps, files, reactions, editing and deleting messages, threads, typing indicators, search
in messages, several organisations per user, backup of the chat, push notifications to phones, outgoing
webhooks.

Source: none in the old backend (new feature, asked by Noé, 2026-12-17).
