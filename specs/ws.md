# WebSocket `/ws`

Behaviour of the old backend's WebSocket, which the new `apps/api` hub must reproduce so the existing
frontend works unchanged. Schemas: `packages/contract/src/ws.ts`. Invariants that touch the socket are
also listed in `specs/invariants.md` (INV-22).

All `Source:` paths are relative to the old repository.

## Overview

- The socket **mostly pushes**. After the handshake the client sends only `{"type":"ping"}`, which the
  server answers with `{"type":"pong"}`, and `{"type":"activity", ...}` ([Activity](#activity)), which it
  records without answering; it ignores everything else.
- Every frame is one JSON object with a string `type`. There is no envelope, no sequence number, no
  acknowledgement and no replay: an event sent while a tab is disconnected is lost, and the client
  catches up over REST when it reconnects (see [Reconnection](#reconnection)).
- Events are **per user**: an event is sent to every open socket of that user (all tabs, all devices,
  including the tab whose request caused it), never to another user. There is no per-account or
  per-folder subscription.
- Most events are invalidation hints ("something changed, refetch"): the frontend reacts by calling
  REST routes (`GET /api/mail/unread-counts`, `GET /api/mail/folders/:accountId`, the message list
  through its `plimail:refresh` window event). Only `new_messages`, `account_error`,
  `backfill_progress`, `message_flags`, `folder_emptied`, `mail_import_progress`,
  `rules_run_complete` and `scheduled_changed` carry data the frontend reads.

Source: `the old repository notes`, `backend/src/services/websocket.js`, `backend/src/services/imapManager.js:8234-8247`,
`frontend/src/hooks/useWebSocket.js`.

## handshake

**Path.** The frontend opens `ws(s)://<page host>/ws` (`wss:` when the page is `https:`). The old server
accepts an upgrade on **any** path (`server.on('upgrade')` without a path check); the new hub only
needs `/ws`, and must refuse other paths without breaking the Vite dev proxy, which forwards `/ws`.

**Listeners.** One WebSocket server is shared by the HTTP listener and the optional built-in HTTPS
listener, so broadcasts reach sockets on both.

**Frame limits.** `maxPayload` 16 KiB and `maxFragments` 1: a client frame larger than 16 KiB, or a
message split over several frames, closes the connection instead of being buffered. The client only
ever sends a ping, an activity or a typing signal: past 100 frames in 10 s the socket is closed
`1008` `Too many frames`. The pings of the protocol itself are bounded by the `ws` library (`maxPendingAutoPongs`).

**Unsent data.** A socket whose client stopped reading is cut (no close frame, which would wait behind the
rest) once more than 1 MiB waits for it. The client connects again and reads what it missed over REST.

**Origin check** (before the session lookup):

| Condition                                                                                                                         | Result                                 |
| --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `APP_URL` set, `Origin` header present, differs from `APP_URL`'s origin, and is not `https://<Host>` on the built-in TLS listener | close `1008` `Forbidden`               |
| `APP_URL` unset, `NODE_ENV=production`, `Origin` present                                                                          | close `1008` `Forbidden`               |
| no `Origin` header (non-browser client)                                                                                           | accepted, goes on to the session check |

`APP_URL` is checked at boot and by `--check-config` (`parseOriginUrl` in `apps/api/src/config.ts`): an
absolute `http:` or `https:` origin with no path, query, fragment or user info (a trailing `/` is dropped),
and `https:` in production except on `localhost`, `127.0.0.1` and `[::1]`. Anything else stops the start, so
the server never runs with an `APP_URL` whose origin no browser can send.

**Session check.** The upgrade request is run through the same session middleware as `/api` (cookie
`connect.sid`). The new backend keeps sessions in Postgres, but the rules are the same:

| Condition                                   | Result                                                                                                                                                                                   |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| socket already closed while the lookup ran  | nothing (no frame parsed, no account reconnect)                                                                                                                                          |
| session store error                         | close `1011` `Session unavailable` (the browser retries)                                                                                                                                 |
| no `userId` in the session                  | close `1008` `Unauthorized`                                                                                                                                                              |
| user row gone, or session revoked (new)     | close `1008` `Unauthorized`                                                                                                                                                              |
| session is screen-locked (`session.locked`) | close `1008` `Locked`                                                                                                                                                                    |
| user already holds 10 open sockets (new)    | first its sockets silent for 75 s (half-open: a slept laptop, a phone on a new network) are terminated; if 10 live ones remain, close `1008` `Too many connections`, logged as a warning |
| session ended or locked during the lookup   | closed as an open socket is: `1008` `Unauthorized` or `Locked`                                                                                                                           |
| otherwise                                   | authenticated                                                                                                                                                                            |

On success the server:

1. remembers `userId` and the session id on the socket (used by `closeSockets`, see
   [Server-initiated close](#server-initiated-close));
2. sends `{"type":"connected"}`;
3. only now attaches the message handler, so frames received during the lookup or on a refused socket
   are never parsed;
4. calls `connectAllForUser(userId)`: every account of the user that is not already connected is
   (re)connected. This is how accounts come back after a server restart. Errors are logged and never
   reach the socket. In the new backend this is `MailEngine.start(accountId)` per account, which must
   therefore be idempotent (no second connection for a running account).

A transport `error` on the socket (even during the session lookup) is logged and the socket is
terminated; it must never become an unhandled `error` event, which would crash the process.

Source: `backend/src/services/websocket.js:1-122`, `backend/src/index.js:106-131,241-242`,
`frontend/src/hooks/useWebSocket.js:58-59`, tests `backend/src/services/websocket.test.js:18-116`.

## ping

Client to server: `{"type":"ping"}`. Server answers `{"type":"pong"}` on the same socket only.

- Any other JSON, or a frame that is not JSON, is silently ignored (no close, no error frame).
- The server has no heartbeat of its own (no WebSocket-level ping frames, no idle timeout). Liveness
  is entirely client-driven, see [Heartbeat](#heartbeat).

Source: `backend/src/services/websocket.js:105-110`.

## Activity

Client to server, any client (web tab, native app): `{"type":"activity","visible":boolean,"conversationId"?:string|null}`
(`WsActivity`). No answer. It tells the server what the user does with this socket's page, so a chat push
([chat.md#push-notifications](api/chat.md#push-notifications)) is held back only while the user can see the
message, not merely while a socket is open somewhere (a background tab, another computer).

- `visible`: the page is shown (`document.visibilityState === "visible"`, the app in the foreground).
- `conversationId`: the chat conversation open on screen, `null` or absent when none (another page of the app,
  a conversation list). At most 64 characters.
- When the client sends it: on open (right after `connected`, also after each reconnection), when the page
  becomes visible or hidden, when the conversation on screen changes, and at most every 30 s while the user
  interacts with a visible page (keys, pointer, touch, scroll). A visible page nobody touches sends nothing more:
  after `WS_ACTIVITY_WINDOW_MS` (2 min) its user counts as away.
- The server keeps, per socket and in memory only (no database write), whether it is visible, its conversation
  and when the last `activity` with `visible: true` came. `visible: false` clears the socket's state. The state
  goes with the socket: a closed tab holds nothing back. A socket that never sent `activity` counts as hidden
  (an older client never holds a push back).
- What it holds back, over all the user's sockets on this process: with an activity less than 2 min old
  (`WS_ACTIVITY_WINDOW_MS`) on a visible socket, every push of the conversation it shows, and the browser pushes of
  the other conversations. The phones still ring for those: Plimail open on a computer does not silence them.
- `notify: true`: this page shows the notifications of the computer itself, because Web Push does not work in its
  browser (Brave with Google's push service off, a private window, a server without VAPID keys) while the user turned
  the notifications on there. The server then sends this socket [push](#push). Absent or false: nothing; the last
  `activity` of the socket decides.
- A frame that does not match `WsActivity` (missing `visible`, a longer id) is ignored like any other.

## Typing

Client to server: `{"type":"typing","conversationId":uuid,"parentId"?:uuid|null}` (`WsTyping`). No answer. The user is
writing in this chat conversation, or a reply to the post `parentId` of a posts channel. When to send it, what the
server checks and what it passes on ([chat_typing](#chat_typing)): [api/chat.md#typing](api/chat.md#typing). A frame
that does not match is ignored like any other. A frame rather than a route: the signal lives and dies with the socket,
leaves no line in the access log, and only the clients that hold a socket could show it.

## Heartbeat

Client side (what the new server must answer fast enough):

- Every 30 s the client sends `{"type":"ping"}` while the socket is `OPEN`.
- Any inbound frame (an event or a `pong`) counts as activity. If nothing arrived for 75 s, the client
  drops the socket and opens a new one at once.
- When the tab becomes visible again or the browser goes `online`, a socket that still says `OPEN` is
  sent a ping; if no frame arrives within 8 s it is replaced.

So the server must answer a ping within a few seconds, from the event loop, even while it is busy
syncing.

Source: `frontend/src/hooks/useWebSocket.js:28-30,61-79,403-435`.

## Reconnection

- On `close`, the client reconnects with exponential backoff: `min(1000 * 2^attempt, 30000)` ms plus
  up to 30 % jitter. The attempt counter resets only after a socket stayed open 10 s, so a server that
  accepts then closes at once is not retried every second.
- The client does **not** reconnect after close codes `4001` and `4003`. The old server never sends
  them: its auth refusals use `1008`, so a logged-out tab keeps retrying with backoff (harmless, each
  retry is refused). The new server must keep using `1008` (sending `4001`/`4003` would change
  behaviour, which is allowed only if decided on purpose).
- On every open after the first one (backoff reconnect or wake-up revive), the client catches up:
  dispatches `plimail:refresh` (message list refetch), calls `GET /api/mail/unread-counts`, and, if
  the Scheduled view is loaded, refetches it. There is no server-side replay, so this catch-up is the
  only way missed events are recovered.

Source: `frontend/src/hooks/useWebSocket.js:15-27,61-118`.

## Server-initiated close

| Trigger                                                                                             | Sockets closed                                                                    | Code and reason                                                    |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `POST /api/auth/logout`                                                                             | sockets of that session                                                           | `1008` `Unauthorized`                                              |
| `POST /api/auth/lock` (session saved as locked first)                                               | sockets of that session                                                           | `1008` `Locked`                                                    |
| all sessions of a user destroyed (password change, admin reset, ...)                                | all sockets of the user, except the session that made the change when it keeps it | `1008` `Unauthorized`                                              |
| re-check every 60 s (new): session expired, gone, revoked, locked                                   | the sockets of that session                                                       | `1008` `Unauthorized` or `Locked`                                  |
| re-check every 60 s (new): the device token it was opened with ended, the device is still signed in | that socket                                                                       | `1012` `Restarting`: the app connects again with its current token |
| process shutdown                                                                                    | all                                                                               | `1001` `Shutting down`                                             |
| restart after a backup restore                                                                      | all                                                                               | `1012` `Restarting`                                                |

Details that matter:

- A socket is authenticated at upgrade: ending its session does not stop broadcasts, so the
  sockets must be closed explicitly. New: the hub also re-reads each open socket's session every 60
  seconds and closes the socket when the session expired (7 idle days with no request to roll it),
  was deleted, was revoked by its epoch (specs/api/auth.md#session-epoch) or was locked. A store error
  during that re-check keeps the sockets until the next round. The old backend never re-checked. The close runs one event-loop turn later (`setImmediate`) so a
  socket whose upgrade was authenticated in the same tick as the session write is not missed.
- On shutdown, a client that does not answer the close handshake within 2 s is terminated, so the HTTP
  server can finish closing.

Source: `backend/src/services/imapManager.js:8249-8265`, `backend/src/routes/auth.js:621-629,653-661`,
`backend/src/services/userSessions.js:26-27`, `backend/src/services/websocket.js:41-49`,
`backend/src/index.js:335-357`, tests `backend/src/routes/auth.sockets.test.js:105`,
`backend/src/services/imapManager.test.js:6581`.

## Broadcast side effect

Every broadcast with an `accountId` whose type is `new_messages`, `flags_synced`, `folder_updated`,
`folder_emptied`, `snooze_wakeup` or `backfill_complete` also schedules a server count refresh (IMAP
`STATUS`) for `data.folder` of that account (debounced 5 s). That refresh later emits
`folder_counts`. This coupling is behaviour, not transport: the new backend must schedule the same
refresh when it emits those events, wherever it does it.

Each broadcast also increments a per-type counter for diagnostics (dropped in V1).

Source: `backend/src/services/imapManager.js:8234-8247`, `frontend/src/utils/countSnapshots.js:1-14`.

## Events (server to client)

Fields are always present unless marked optional. Ids (`accountId`, message `id`, scheduled `id`) are
Postgres UUIDs as strings.

A client can be older than the server (a tab left open during an update). It ignores an event whose `type` it does not
know. An event of a known `type` that holds an unknown value in a closed list (`kind`, `code`, `status`) is applied:
what it is about is read again. The web client does so in production only; in development and tests it refuses it.

### connected

`{ "type": "connected" }`

Who: the hub, once per socket, right after authentication. Frontend: no handler; it only counts as
activity for the heartbeat.

Source: `backend/src/services/websocket.js:102`.

### push

`{ "type": "push", "id": string, "payload": object }`

Who: the new mail, chat and scheduled send pushes, only to the sockets whose last `activity` said `notify: true`
([push.md#without-web-push](api/push.md#without-web-push)). `payload` is the JSON of the Web Push. Every tab of the
browser gets it, with the same `id`: they show it once between them. Nothing is kept for a page that is not connected.

### pong

`{ "type": "pong" }`

Who: the hub, in answer to a ping. Frontend: no handler; activity for the heartbeat.

Source: `backend/src/services/websocket.js:108`.

### new_messages

```json
{
  "type": "new_messages",
  "accountId": "<uuid>",
  "folder": "INBOX",
  "messages": [
    {
      "id": "<uuid>",
      "accountId": "<uuid>",
      "folder": "INBOX",
      "subject": "Hello",
      "fromName": "Alice",
      "fromEmail": "alice@example.com",
      "...": "..."
    }
  ],
  "count": 3,
  "alertMessages": ["...same shape..."],
  "alertCount": 2
}
```

Who and when: the engine, at the end of a sync of one folder (`syncMessages`), when the sync inserted
rows that are new to the database **and unread** (`newMessages`; a read new message does not count, a
row re-filed by a move does not count). In INBOX the block list and inbox rules run first and remove
what they move or delete. Sent only when there is something to list (`count > 0`) or something to
alert (a "Notify me" rule filed mail elsewhere).

- `messages`: the last 5 of the remaining new unread messages. Each item is the parsed message plus
  `id` (row id), `accountId` and `folder`. The parsed message carries, among others, `uid`,
  `messageId`, `subject`, `fromName`, `fromEmail`, `to`, `cc`, `date`, `snippet`, `isRead`,
  `isStarred`, `hasAttachments`, `flags`, `parsedHeaders`. Only `id`, `folder`, `subject`, `fromName`,
  `fromEmail` are read by the frontend; the rest is noise the new backend may drop (and should, since
  `parsedHeaders` holds every raw header).
- `count`: number of remaining new unread messages (not capped at 5).
- `alertMessages`, `alertCount`: what deserves a toast and a sound. The remaining messages minus those
  a `mark_read` rule silenced, plus those a "Notify me" rule filed elsewhere; empty when the account
  has `notifications_muted`, except for the "Notify me" ones. `alertMessages` is the last 5,
  `alertCount` is not capped. In V1 (no rules) this is: the new INBOX messages, or nothing when the
  account is muted. The mute flag is read fresh from the database, not from the cached account.
- Also emitted for non-INBOX folders (on-demand folder sync, spam poll, backfill-driven syncs), with
  the same shape. Rules, block list and mute only apply in INBOX.
- **First sync of a new account's INBOX** (#122): with an empty cache, the unread among the 20 newest
  messages are announced, as the old connect sync of the newest 20 did, before `backfill_all_start` (the
  walk of the other folders that follows). A resumed or reset first sync, and the first sync of any
  other folder, announce nothing. The block list runs on these rows, the inbox rules do not: a blocked
  sender's mail is not announced and is not moved (INV-23). The previews (`snippet`) of a first sync are
  read in INBOX and Sent only; new mail of a later sync carries its preview in any folder.

Frontend:

- Always dispatches `plimail:sync_done` (sync icon blip).
- If `folder` is INBOX (or missing) and `alertCount > 0`: shows a toast for `alertMessages[0]` (title
  `fromName || fromEmail`, body `subject`, opens message `id` in `folder`) and plays the sound, only
  when the tab is visible. `alertMessages[0]` is the oldest of the five, despite the variable name.
- If `messages` is not empty and the event's account and folder are the ones on screen (or the unified
  inbox includes the account): `plimail:refresh`.
- If INBOX: `GET /api/mail/unread-counts`.
- Falls back to `messages`/`count` when `alertMessages`/`alertCount` are absent; the old server always
  sends them.

A sync that inserted rows but produced no `new_messages` (all inserted rows read) emits
`sync_complete` instead.

Source: `backend/src/services/imapManager.js:4766,4911-4920,5132-5175`,
`backend/src/services/inboxRules.js:342-349`, `backend/src/services/messageParser.js:895-923`,
`frontend/src/hooks/useWebSocket.js:122-181`, tests `backend/src/services/inboxRules.test.js:970-1017`.

### exists_hint

`{ "type": "exists_hint", "accountId": "<uuid>", "delta": 1 }`

Who: the engine, when the persistent connection receives an untagged `EXISTS` with a higher count than
before (`delta = count - prevCount > 0`), before the sync it triggers. Not sent when `prevCount` is
unknown (first SELECT).

Frontend: ignored (`EXISTS` counts messages, not unread ones). The new backend may stop sending it.

Source: `backend/src/services/imapManager.js:3259-3270`, `frontend/src/hooks/useWebSocket.js:183-185`.

### folder_counts

`{ "type": "folder_counts", "accountId": "<uuid>" }`

Who: the folder status monitor (`STATUS` on a batch of folders of one account, about once a minute
per account, and 5 s after a mutation through the side effect above), at the end of each cycle in
which at least one folder answered or one check failed. One event per account per cycle; it carries
**no folder and no numbers**.

Frontend: `GET /api/mail/unread-counts`, and `GET /api/mail/folders/:accountId` if that account's
folders are loaded.

Source: `backend/src/services/folderStatus.js:140-200`, `frontend/src/hooks/useWebSocket.js:187-193`.

### account_connected

`{ "type": "account_connected", "accountId": "<uuid>" }`

Who and when (the engine):

- the first successful sync of a new session (a persistent connection, or poll-only mode), never a
  login alone: a session whose ticks all fail never announces the account, and the first success also
  clears an error a restart left in the database;
- a recorded account error was cleared by a successful connect or sync (only on an error to clear
  transition, never on every tick);
- an explicit retry ("Try again") forgot the recorded error before reconnecting.

Frontend: sets `sync_error` and `sync_error_code` of that account to `null` in the store. This is the
only way an error banner disappears without a reload.

Source: `backend/src/services/imapManager.js:3489,3566,3703-3710,3813-3830`,
`frontend/src/hooks/useWebSocket.js:195-198`.

### account_error

```json
{ "type": "account_error", "accountId": "<uuid>", "error": "Authentication failed", "code": "auth_failed" }
```

Who and when: the engine, through the single `_recordAccountError` path used by connect, reconnect,
the persistent sync tick and the poll-only tick.

- `error`: the raw IMAP error text (also stored in `email_accounts.sync_error`).
- `code`: one of `ms_imap_disabled_personal`, `ms_imap_disabled_work`, `oauth_reauth`,
  `oauth_app_config`, `auth_failed`, `connection` (stored in `sync_error_code`; the frontend maps it to
  copy and actions).
- Not repeated while the same `(code, error)` pair is already recorded.
- A connection refusal (throttle, limit, connect timeout) is held back until the second consecutive
  failure; authentication and configuration failures are sent at once.
- Written to the database first; the event is sent only if the write succeeded.

Frontend: sets `sync_error = error` and `sync_error_code = code ?? null` on the account.

Source: `backend/src/services/imapManager.js:213,3772-3808`, `backend/src/services/accountErrorCode.js:1-25`,
`frontend/src/hooks/useWebSocket.js:209-212`, tests `backend/src/services/imapManager.test.js:3102,3237`.

### accounts_changed

`{ "type": "accounts_changed", "kind": "mail" | "calendar" | "contacts" }`

An account of the user was added, changed or removed by an administrator (admin.md#admin-user-accounts), the
verification of its address moved on (`verified`, `verification`), or the first sync of a new CalDAV or CardDAV account
ended. Sent to that user only, never to the administrator. It carries nothing
of the account: the client reads its accounts again (`accounts.*`, `calendar.*` or `addressBooks.*`).

Source: new (2026-12-23).

### folders_synced

`{ "type": "folders_synced", "accountId": "<uuid>" }`

Who: the engine, after the folder list was re-listed (periodic folder sync every 30 min by default, at
connect, poll-only tick, spam poll, "Sync folders now").

New backend: only when the list **changed** (a folder added or pruned, or another name, delimiter, role or
selectability), as `MailEngine.syncFolders` documents (#122). A LIST that changed nothing sends nothing, so
a poll-only tick or a reindex no longer reloads the folder tree. The first LIST of a new account does send
it (its folders appear), which the old backend did not.

Frontend: `GET /api/mail/folders/:accountId` and replaces that account's folder tree.

Source: `backend/src/services/imapManager.js:3611,4004,6613,7994`, `frontend/src/hooks/useWebSocket.js:200-207`.

### sync_complete

`{ "type": "sync_complete", "accountId": "<uuid>" }` or `{ "type": "sync_complete", "accountId": null }`

Meaning: "mail changed, refetch". It is **not** sent on every sync: a quiet tick sends nothing.

Who and when:

- engine, persistent or poll-only tick: rows were inserted and no `new_messages` was sent for them;
- engine, `reconcileDeletes`: at least one row was removed because its UID left the server;
- engine, on-demand folder sync (`syncFolderOnDemand`), after a successful run;
- engine, manual "Sync now" (`syncNow`): always once at the end, `accountId` null when all accounts
  were synced;
- API, `POST /api/mail/mark-all-read`;
- API, background `POST /api/mail/folders/empty`, after success (with `folder_emptied`).

No `folder` field.

New backend: `MailEngine.syncFolder` ends each run that ends normally with one `sync_complete`, even when
nothing changed (the old `syncFolderOnDemand`). So the API sends its own only when the engine's did not
reach the user (engine not bridged to the bus yet, or an engine that announces only changes), and the old
count is kept: `POST /api/mail/sync-folder`, one after a successful sync, none after a failed one;
`POST /api/mail/sync` with an `accountId`, exactly one whatever happened (failed sync, disabled account);
without `accountId`, the engine's per account then always the API's null one.

Frontend: `plimail:refresh`, `plimail:sync_done`, `GET /api/mail/unread-counts`, and
`GET /api/mail/folders/:accountId` when `accountId` is set and that account's folders are loaded.
Because the open folder triggers an on-demand sync that ends with `sync_complete`, which refreshes the
view, which may trigger the sync again, the frontend rate-limits on-demand syncs to one per folder per
30 s (`folderSync.js`). The new backend must not emit `sync_complete` more often than the old one
(for example on every quiet tick), or the list refetches in a loop.

Source: `backend/src/services/imapManager.js:3623-3625,3985-3987,6553,7966,8399-8401`,
`backend/src/routes/mail.js:1211,1384`, `frontend/src/hooks/useWebSocket.js:265-278`,
`frontend/src/utils/folderSync.js:1-16`.

### flags_synced

`{ "type": "flags_synced", "accountId": "<uuid>" }`

Who: the engine, when a sync pulled at least one flag change from the server (another client read or
starred mail): CONDSTORE delta, sequence flag scan, range flag sync, observed-folder refresh. No
`folder` field, so the count refresh side effect gets `undefined` as folder.

New backend: only when a row's **read or starred state** changed (#122), as the old `_applyFlagUpdates`.
`\Recent`, a keyword, or the server catching up with a read made through the API change no row the
frontend shows, so they send nothing.

Frontend: `plimail:refresh`, `plimail:sync_done`, `GET /api/mail/unread-counts`.

Source: `backend/src/services/imapManager.js:4186-4187,4564,5034,5098`, `frontend/src/hooks/useWebSocket.js:359-367`.

### message_flags

```json
{ "type": "message_flags", "accountId": "<uuid>", "changes": [{ "id": "<uuid>", "is_read": true }] }
```

Who: the API, after a read or star change made through the API, so the user's other tabs apply it in
place. New backend only: a change may carry `labels` (the message's label ids after `labels.apply`, the
whole list) instead of or beside `is_read` and `is_starred`.

- `PATCH /api/mail/messages/:id/read` and `/star`: one change, with `accountId`, only when the value
  actually changed.
- `POST /api/mail/messages/bulk-read` and `bulk-star`: one change per updated message, **without**
  `accountId`.
- Each change has `id` and exactly one of `is_read` or `is_starred` (boolean).
- New backend only: after a reply, a reply to all or a forward that carried `handled` left (at once, after an
  undo-send hold, or from the scheduled sender), one change with `accountId` for the original:
  `is_answered`, `is_replied_all` and `is_forwarded` set to `true` for the flags (`\Answered`, `$ReplyAll`,
  `$Forwarded`) the mail server kept. A keyword the folder's PERMANENTFLAGS cannot keep is neither cached
  nor sent.

Frontend: for each change with an `id`, patches the message in the store with the boolean fields it
finds; then `GET /api/mail/unread-counts` debounced by 400 ms. The tab that made the change also
receives it (harmless, same value).

Source: `backend/src/routes/mail.js:1066-1087,1106-1133,1395-1435,1472-1499`,
`frontend/src/hooks/useWebSocket.js:369-389`.

### folder_updated

`{ "type": "folder_updated", "accountId": "<uuid>", "folder": "Archive" }`

Who: the API, after a route moved, copied, deleted, archived, snoozed or spam-labelled messages. The
folder is usually the destination (bulk-move, bulk-archive, copy, spam label), the source for single
delete, snooze and a refused stale expunge. A move to another account (`bulk-move-to-account`, new in
Plimail) sends one for each source folder that lost mail and one for the destination folder.

Frontend: if the account is on screen (or in the unified inbox), `plimail:refresh` and
`plimail:sync_done`; always `GET /api/mail/unread-counts`. It does not look at `folder`.

Source: `backend/src/routes/mail.js:1660,1730,1855,1898,2037,2296,2334,2361,2423,2504`,
`frontend/src/hooks/useWebSocket.js:244-263`.

### folder_emptied

`{ "type": "folder_emptied", "accountId": "<uuid>", "folder": "Trash", "ok": true }`

Who: the API, when the background job started by `POST /api/mail/folders/empty` (which answered 202)
finishes. `ok: true` is followed by a `sync_complete`; `ok: false` means the server copies are still
there.

Frontend: toast (emptied or failed), `plimail:refresh`, `plimail:sync_done`, unread counts, and the
account's folders if loaded.

Source: `backend/src/routes/mail.js:1362-1390`, `frontend/src/hooks/useWebSocket.js:288-300`.

### drafts_changed

`{ "type": "drafts_changed", "accountId": "<uuid>" }`

Who:

- the engine, when a sync of a folder that is the account's Drafts folder (mapped, or `\Drafts`
  special-use) inserted or removed rows, including read drafts that produce no `new_messages`;
- the API, when a draft is saved, discarded or sent (`noteDraftsChanged`), together with a count
  refresh of the Drafts folder.

Frontend: invalidates the reply-draft markers of the Inbox; the list is not reloaded.

Source: `backend/src/services/imapManager.js:2717-2732`, `backend/src/services/draftCopies.js:11-20`,
`frontend/src/hooks/useWebSocket.js:280-286`.

### snooze_wakeup

`{ "type": "snooze_wakeup", "accountId": "<uuid>" }`

Who: the snooze wake-up of `apps/api` (engine side in the old code), when a snoozed message was moved
back to its original folder, one event per message (specs/api/mail-actions.md#snooze-wake-up); also
`mail.unsnooze`, once per request.

Frontend: `plimail:refresh` and unread counts.

Source: `backend/src/services/imapManager.js:8185-8198`, `frontend/src/hooks/useWebSocket.js:342-348`.

### scheduled_changed

`{ "type": "scheduled_changed", "id": "<uuid>", "status": "sent" }`

Who: the scheduled send routes and worker, on every status change of a scheduled message. `status` is
one of `scheduled`, `editing`, `sending`, `paused`, `failed`, `uncertain`, `sent`, `cancelled`, or
`deleted` (a scheduled message replaced by a draft save). No `accountId`.

Frontend: refetches the Scheduled list (coalesced) and dispatches `plimail:scheduled_changed` with
`{ id, status }` so an open composer can check its hold.

Source: `backend/src/routes/scheduled.js:87-93`, `backend/src/services/scheduledSend.js:53,716-759,969-974`,
`backend/src/routes/draft.js:480`, `frontend/src/hooks/useWebSocket.js:353-357`.

### backfill_all_start

`{ "type": "backfill_all_start", "accountId": "<uuid>" }`

Who: the engine, when a full backfill of every folder of an account starts: `POST
/api/accounts/:id/reindex`, and by itself after the first INBOX fill of a new account (#122, once per
process; the reindex route then answers `alreadyRunning: true`, read from `MailEngine.reindexRunning`). Frontend: progress
`{ synced: 0, total: null }` for that account (settings UI).

Source: `backend/src/services/imapManager.js:5843-5850`, `frontend/src/hooks/useWebSocket.js:214-217`.

### backfill_progress

`{ "type": "backfill_progress", "accountId": "<uuid>", "synced": 1200, "total": 5000 }`

Who: the engine, during the backfill of one folder: once before fetching (`synced` = rows already in
the database, `total` = UIDs on the server), then after each batch (`synced` = rows before + batch
offset, may briefly exceed `total`). No folder field; numbers are per folder, not per account.

Frontend: stores `{ synced, total }` for the account and dispatches `plimail:refresh` debounced to
2 s.

Source: `backend/src/services/imapManager.js:5352-5359,5408-5411,5648-5651`,
`frontend/src/hooks/useWebSocket.js:219-229`.

### backfill_complete

`{ "type": "backfill_complete", "accountId": "<uuid>" }`

Who: the engine, at the end of the backfill of one folder (after recounting its rows). Frontend:
cancels the debounced refresh and refreshes now.

Only a backfill that found UIDs missing sends it: one with nothing to fetch says nothing. The old
connect synced the 20 newest INBOX messages of a new account and announced them, so the INBOX backfill
that followed sent `backfill_complete` only when INBOX held more. The engine's first INBOX sync stands
for both: within the 20 newest it sends `new_messages` alone, beyond them `new_messages` then
`backfill_complete`, never `sync_complete` as well. The first sync of a folder in the walk that fetched
rows ends with `backfill_complete` alone.

Source: `backend/src/services/imapManager.js:5703-5707`, `frontend/src/hooks/useWebSocket.js:231-235`.

### backfill_all_complete

`{ "type": "backfill_all_complete", "accountId": "<uuid>" }`

Who: the engine, when the full backfill of the account ends. Frontend: refresh, clears the progress.

Source: `backend/src/services/imapManager.js:5882`, `frontend/src/hooks/useWebSocket.js:237-242`.

### mail_import_progress

```json
{
  "type": "mail_import_progress",
  "importId": "abc-123",
  "accountId": "<uuid>",
  "folder": "INBOX",
  "imported": 10,
  "duplicates": 1,
  "failed": 0,
  "processed": 11,
  "bytesRead": 52000,
  "totalBytes": 120000,
  "done": false
}
```

Who: `POST /api/mail-transfer/import`, throttled while it runs, then once with `done: true`.
`importId` is the client's `?importId=` when it matches `^[\w-]{1,64}$`, else `null`; `totalBytes`
is `null` when the upload length is unknown.

Frontend: re-dispatched as window event `plimail:mail_import_progress` for the import dialog; on
`done`, refresh and unread counts.

Scope: `mail-transfer` is not listed in `the V1 plan`. Open question, see
[Scope in V1](#scope-in-v1).

Source: `backend/src/routes/mailTransfer.js:179,226-241`, `backend/src/services/mailImport.js:24`,
`frontend/src/hooks/useWebSocket.js:302-310`.

### rules_run_complete

`{ "type": "rules_run_complete", "ok": true, "processed": 120, "matched": 4 }` or
`{ "type": "rules_run_complete", "ok": false }`

Who: `POST /api/rules/run`, when the background run ends, to the user who started it
(`specs/api/rules.md#rulesrun`). V1.1: sent only once the rules engine is wired into the server.

Source: `backend/src/routes/rules.js:136-145`, `frontend/src/hooks/useWebSocket.js:312-325`.

### secure_message_reply

`{ "type": "secure_message_reply", "id": "<uuid>" }`

Who: the public secure-message reply route. The feature is removed in V1: never sent.

Source: `backend/src/routes/secureMessagesPublic.js:134`, `frontend/src/hooks/useWebSocket.js:327-340`.

### notification

`{ "type": "notification", "id": "<uuid>", "kind": "rule_failed" | "ai_quota" | "new_sign_in" | "security" }`

Who: `apps/api`, when it adds a server notification for the user (`specs/api/notifications.md`). New in the
rewrite, the old frontend ignores it; the new web client reads `notifications.list` again.

Source: none in the old backend (asked on #49, 2026-12-02 18:22).

### qr_pairing

`{ "type": "qr_pairing", "id": "<pairing id>", "status": "waiting" | "claimed" | "approved" | "completed" | "denied" | "expired" }`

Who: `apps/api`, to the sockets of the user whose QR pairing changed (flow A of
[QR sign-in](api/auth.md#qr-sign-in)). The browser showing the QR reads `auth.qrPairStatus` for the details
(device name, address); the event carries no more than the status. New in the rewrite.

Source: new (#49, 2026-12-03).

### chat

`{ "type": "chat", "kind": "message" | "read" | "conversations" | "reaction" | "profile" | "presence" | "edit" | "delete", "conversationId"?, "message"?, "seq"?, "quote"?,
"messageId"?, "reactions"?, "userId"?, "presence"?, "reset"? }`

Who: `apps/api` chat routes ([api/chat.md](api/chat.md#websocket)), to the users concerned only: `message` to
every member of the conversation (`message` is the `ChatMessage` as `chat.messages` returns it), `read` to the
reader's own sockets (`seq` the new read mark), `reaction` to every member of the conversation when a reaction
of `messageId` was put or taken off (`reactions` the message's `ChatReaction[]`, `me` that of the recipient),
`conversations` to whoever's list of conversations or
organisation changed, or who opened a [new channel](api/chat.md#new-channels) (no payload: read `chat.me` and `chat.conversations` again; `reset: true` when they lost what they
saw of the organisation: empty everything kept of the chat first), `profile` to every member of
the organisation when the name, chat photo, custom status or job title of member `userId` changes ([api/chat-profile.md](api/chat-profile.md#websocket)), `presence` to every member of
the organisation when what a member shows changes ([api/chat-presence.md](api/chat-presence.md#websocket)), `edit` and
`delete` to every member of the conversation when the author edits or deletes `message` (`messageId` and `seq`
its own on `delete`). A client sends nothing of the chat but [typing](#typing):
sending goes through REST. New in the rewrite; the old frontend ignores it.

Source: new (team chat v1, 2026-12-17; `reaction` and the files of `message` in v2; `edit` and `delete` in v2.1).

### chat_typing

`{ "type": "chat_typing", "conversationId", "parentId": string | null, "userId", "name" }`

Who: the hub's `typing` frames ([Typing](#typing)), checked and passed on by `apps/api`
([api/chat.md#typing](api/chat.md#typing)), to the other members of the conversation, never to `userId`. Nothing says
that someone stopped: the client forgets it 7 s after the last one, or when a message of `userId` arrives there. Not
replayed after a reconnection. A client that does not know this type ignores it.

Source: new (typing indicator, asked by Noé, 2026-12-23).

### calendar_reminder

`{ "type": "calendar_reminder", "key", "eventId", "recurrenceId", "summary", "location", "allDay", "start", "end", "at", "url" }`

Who: the reminder pusher of `apps/api` ([api/calendar.md](api/calendar.md#reminder-push)), to the sockets of the
user open in this process when a reminder of one of their events comes due: a VALARM of the event or the user's
default reminder (`eventReminderMinutes`). Sent once per reminder (the claim of `calendar_reminder_pushes`); a socket
that opens later gets nothing, the toasts of the web read `calendar.dueReminders` anyway. The fields are those of a
`calendar.dueReminders` entry (without `calendarId`) plus `url`, the agenda on the day of the event, its details
open. The web shows a desktop notification (tag `reminder:<key>`, the one of the service worker's Web Push, so a
browser with both shows one) when the page is hidden or not focused and the permission is granted, and reads
`calendar.dueReminders` again. New in the rewrite; the old frontend ignores it.

Source: new (event reminders, 2026-12-17).

## Scope in V1

| Event                                                                                                                                                    | Emitted by the new backend               | Producer                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------- |
| `connected`, `pong`                                                                                                                                      | yes                                      | hub                                 |
| `new_messages`, `account_connected`, `account_error`, `folders_synced`, `sync_complete`, `flags_synced`, `folder_counts`, `drafts_changed`, `backfill_*` | yes                                      | engine events, mapped by `apps/api` |
| `message_flags`, `folder_updated`, `folder_emptied`, `snooze_wakeup`, `scheduled_changed`                                                                | yes                                      | `apps/api` routes and schedulers    |
| `accounts_changed`                                                                                                                                       | yes                                      | `apps/api` account routes           |
| `exists_hint`                                                                                                                                            | optional (the frontend ignores it)       | engine                              |
| `mail_import_progress`                                                                                                                                   | no (mail-transfer is not in the V1 list) | `apps/api`                          |
| `rules_run_complete`                                                                                                                                     | yes, at the end of `rules.run`           | `apps/api` rules route              |
| `secure_message_reply`                                                                                                                                   | no (removed)                             |                                     |
| `notification`                                                                                                                                           | yes, when a notification is added        | `apps/api` notifications            |
| `qr_pairing`                                                                                                                                             | yes, when a QR pairing changes           | `apps/api` QR sign-in routes        |
| `chat`                                                                                                                                                   | yes, on a chat message, read or change   | `apps/api` chat routes              |
| `calendar_reminder`                                                                                                                                      | yes, when a reminder comes due           | `apps/api` reminder pusher          |

The contract keeps every event the frontend handles, so a schema exists even for events V1 never
sends (`WsEventsNotSentInV1` in `ws.ts`).

## Gaps vs MailEngine

Comparison with `EngineEvent` and `MailEngine` in `packages/contract/src/mailEngine.ts` (draft, to be
frozen, issue #3). This section only lists the gaps; `mailEngine.ts` is not changed
here.

**Status (issue #41).** `mailEngine.ts` now types `EngineEvent` as the engine subset of
`WsServerEvent` (`ENGINE_EVENT_TYPES`): G1 to G7 are closed by the engine emitting the wire format with
the semantics written on `EngineEvent`. G8 stays with `apps/api` (it owns the snooze scheduler). Of the
other gaps below, `start()` idempotence, `AccountHealth.mode`, `emptyFolder`, `syncFolders` and the
typing of `on()` are in the interface; the count refresh after a mutation and `forgetAccountError` are
still open. Since the engine batch of #163 the interface also has `markAllRead`, `fetchBody(ref, {
background })`, `fetchHeaders(ref, { withFlags })`, `reindexRunning`, `applyInboxRules` and the health
verdict (`state`, `problem`, `lastSyncAgeMs`). The table below is kept as the record of the old draft.

**Event mapping.**

| WS event                                                                                         | EngineEvent                                          | Gap                                                           |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------- | ------------------------------------------------------------- |
| `new_messages`                                                                                   | `new_messages { accountId, folder, count }`          | **G1**                                                        |
| `sync_complete`                                                                                  | `sync_complete { accountId, folder }`                | **G2**                                                        |
| `flags_synced`                                                                                   | `flags_synced { accountId, folder }`                 | none (the API drops `folder`, keeps it for the count refresh) |
| `folders_synced`                                                                                 | `folders_synced { accountId }`                       | none                                                          |
| `folder_counts`                                                                                  | `folder_counts { accountId, folder, total, unread }` | **G3**                                                        |
| `account_error`                                                                                  | `account_error { accountId, error }`                 | **G4**                                                        |
| `account_connected`                                                                              | none                                                 | **G5**                                                        |
| `backfill_all_start`, `backfill_progress`, `backfill_complete`, `backfill_all_complete`          | none                                                 | **G6**                                                        |
| `drafts_changed` (sync side)                                                                     | none                                                 | **G7**                                                        |
| `exists_hint`                                                                                    | none                                                 | none: the frontend ignores it, drop it                        |
| `snooze_wakeup`                                                                                  | none                                                 | **G8**                                                        |
| `message_flags`, `folder_updated`, `folder_emptied`, `scheduled_changed`, `mail_import_progress` | none                                                 | none: emitted by `apps/api` after its own calls to the engine |
| `connected`, `pong`                                                                              | none                                                 | none: hub                                                     |

**G1. `new_messages` lacks the message previews.** The frontend needs, for the toast, `id`, `folder`,
`subject`, `fromName`, `fromEmail` of at least the first alert message, and `messages.length > 0` to
decide whether to refresh. Options: the engine event carries
`messages: Array<{ ref: MessageRef; id: string; subject; fromName; fromEmail }>` (last 5), or the API
reads the rows back by UID (one query, but a race with a move). The semantics of `count` must also be
written down: the old count is "new rows, unread, left after block list and rules", not "EXISTS
delta". Muting and alert selection (`alertMessages`, `alertCount`) belong to `apps/api`, which needs
the previews to compute them.

**G2. `sync_complete` means "changed", not "finished".** The old backend sends it only when a sync
inserted rows without a `new_messages`, when reconcile removed rows, and at the end of an on-demand or
manual sync. If the engine emits `sync_complete` after every sync, the API must not forward it as is
(refetch storm, refresh loop with `folderSync.js`). Proposal: the engine emits it only when the folder
content changed (rows inserted or removed), and says so in the type doc; or add a `changed: boolean`
field. The WS event has no `folder`, and `accountId` may be `null` (manual sync of all accounts); the
API handles both. Removals by reconcile (expunged elsewhere) must produce it too.

**G3. `folder_counts` granularity.** The engine event is per folder with numbers; the WS event is per
account without numbers, sent once per monitor cycle. The API has to coalesce (debounce per account),
otherwise one STATUS cycle over 10 folders sends 10 events and 10 x 2 REST refetches. Also to decide:
who runs the STATUS monitor (`folderStatus.js`): it needs IMAP, so the engine; the API needs only the
per-account "cycle done" signal.

**G4. `account_error` lacks `code`.** The frontend stores `sync_error_code` and picks the copy and the
actions from it (`ms_imap_disabled_personal`, `ms_imap_disabled_work`, `oauth_reauth`,
`oauth_app_config`, `auth_failed`, `connection`). Either the engine classifies and adds `code`, or the
API classifies from the text plus the account row (OAuth provider, tenant, address). The dedup
(same code and text) and the "second consecutive refusal" rule must live on one side only; the
engine is the natural place since it sees the streak. Also: the database write of
`sync_error`/`sync_error_code` must happen before the event, whoever does it.

**G5. No "error cleared / connected" event.** Without an equivalent of `account_connected`, an error
banner never clears until reload. Proposal: `{ type: 'account_ok'; accountId }` (or
`account_connected`), emitted on connect, on entering poll-only mode, and on an error to clear
transition. The explicit retry route (`POST /api/accounts/:id/reconnect`) also needs a way to forget
the recorded error (`forgetAccountError`), which `MailEngine` does not have.

**G6. No backfill events.** The settings UI shows backfill progress and the list refreshes as batches
land. Proposal: `backfill_start { accountId }`, `backfill_progress { accountId, folder, synced, total }`,
`backfill_folder_done { accountId, folder }`, `backfill_done { accountId }`. Dropping them is possible
(the list would still refresh through `sync_complete`) but the progress bar would stay empty.

**G7. Drafts changes.** The old sync emits `drafts_changed` when the Drafts folder gained or lost
rows, including read drafts. With G2 fixed (a `sync_complete` with `folder` whenever rows were
inserted or removed) the API can derive it by comparing `folder` with the account's Drafts folder.
Without G2, it cannot.

**G8. Snooze.** The wake-up moves the message back (`MailEngine.move`) and is scheduled from the
database, so it lives in `apps/api` (`apps/api/src/mail/snoozeWaker.ts`, specs/api/mail-actions.md#snooze-wake-up);
no engine event is needed.

**Other gaps found while reading, outside events.**

- **`start()` must be idempotent.** Every socket connect calls `connectAllForUser`; the API will call
  `engine.start(accountId)` for each account of the user on every WebSocket connect.
- **`AccountHealth` has no mode: closed.** An account in poll-only mode (over the per-host persistent
  budget) legitimately has `idling: false`: `AccountHealth` has `mode: 'idle' | 'poll' | null`, and the
  health check reads the engine's `problem` (IDLE missing on several checks in a row) instead of `idling`
  (INV-09).
- **No folder empty.** `POST /api/mail/folders/empty` expunges a whole folder. `MailEngine.remove(refs)`
  with every ref of the folder works but is slow on large folders; an `emptyFolder(accountId, folder)`
  method, or chunked `remove`, has to be decided. The old empty does not check Message-IDs.
- **No sync of one folder on demand that reports a change.** `syncFolder()` returns `void`; the API
  needs to know whether anything changed to emit `sync_complete` (or rely on G2).
- **No manual "sync folders now"** (`syncFoldersNow`) nor "sync all now": `syncFolder` per folder
  covers the second, nothing covers the first.
- **Count refresh after a mutation.** The old broadcast schedules an IMAP STATUS 5 s after a mutation
  (`scheduleCountRefresh`). If the monitor is in the engine, `MailEngine` needs a way to ask for it.
- **Typing of `on()`.** `on(type, fn: (event: EngineEvent) => void)` does not narrow the event to the
  type subscribed; `on<T extends EngineEvent['type']>(type: T, fn: (e: Extract<EngineEvent, { type: T }>) => void)`
  would.
- **User routing.** Engine events carry `accountId` only; the hub needs `userId`. The API keeps an
  `accountId -> userId` map (accounts never change owner), no engine change needed.
