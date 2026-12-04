# Sync API

What a user can see of the synchronisation of their own mail accounts. New in the rewrite: the old backend
had no such route (the old frontend only showed `sync_error` from `accounts.list`). Asked by the new web
client (#49, 2026-12-02 18:22) to show an account that no longer syncs. Contract:
`packages/contract/src/api/sync.ts`.

## sync.status

`GET /api/sync-status`. Session required (401 `{ "error": "Not authenticated" }` without one, like every
session route). No query, no body.

`200 { "accounts": AccountStatus[] }`, one entry per mail account of the session user, enabled or not, in
the order of `accounts.list` (`sort_order`, then creation). Only the user's own accounts are read (INV-24).

`AccountStatus`:

| Field                 | Type                                                         | Meaning                                                                                                                          |
| --------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `accountId`           | uuid                                                         | the account                                                                                                                      |
| `state`               | `idle` `syncing` `polling` `reconnecting` `failed` `stopped` | the engine's verdict (below)                                                                                                     |
| `mode`                | `idle` `poll` or null                                        | as `MailEngine.health`; null when not connected                                                                                  |
| `connected`, `idling` | boolean                                                      | as `MailEngine.health`                                                                                                           |
| `pollIntervalSec`     | integer or null                                              | for a polled account (`mode: "poll"`), the user's `syncInterval` as the engine applies it (15 to 120 s, else 60); null otherwise |
| `lastSyncAt`          | ISO or null                                                  | the engine's last successful sync, else `email_accounts.last_sync`                                                               |
| `cooldownUntil`       | ISO or null                                                  | end of the reconnect backoff, when the account waits after a failure                                                             |
| `recentErrors`        | `{ at, code, error }[]`                                      | the `account_error` events this process saw for the account, most recent first, 10 at most                                       |
| `folders`             | `{ path, lastSyncAt, lastMembershipCheckAt, synced }[]`      | every folder row of the account, by path                                                                                         |

`state`: the real engine reports it (`idle` = IDLE running, `syncing` = connected and catching up or about
to enter IDLE, `polling` = polled without IDLE, `reconnecting` = waiting for the next attempt after a
failure, `failed` = reconnects keep failing or an invariant is broken, `stopped` = not running). When an
engine gives none, it is read from the other fields: `reconnecting` while `cooldownUntil` is in the future,
`failed` when not connected with an error, `stopped` when not connected without one, `polling` for
`mode: "poll"`, `idle` when idling, `syncing` otherwise. A disabled account is always `stopped`, `mode: null`,
not connected, without asking the engine.

`recentErrors` is held in memory: it starts empty when the process starts, and the account's current error
stays readable as `sync_error` in `accounts.list`. An error equal to the latest one (same `code` and text)
moves that entry's `at` instead of adding a line. `code` is an `AccountErrorCode`, as in `account_error`.

Folders: `lastSyncAt` is the time of the folder's last sync checkpoint (`folders.updated_at`),
`lastMembershipCheckAt` the last re-check of its UIDs against the server (`folders.status_synced_at`), null
before the first one. `synced` is `true` for every folder until the choice of synced folders exists
(`accounts.setSyncedFolders`); it then follows that choice, as in `mail.listFolders`.

No new WebSocket event: the web reads the route again on `account_connected`, `account_error`,
`folders_synced` and `sync_complete`, and every 30 s while the page is open. The route reads the database
once per call plus `MailEngine.health` per enabled account; it writes nothing and reaches no server.

Errors: 401; any other failure is the generic 500.

Source: none in the old backend (new route); `MailEngine.health` in `packages/contract/src/mailEngine.ts`,
engine states in `packages/imap/src/conn/manager.ts` (`health`, `assess`).

## sync.now

`POST /api/sync/now`, body `{ "kind": "mail" | "calendar" | "contacts", "accountId"?: uuid }`. Session required.
The button "Synchroniser maintenant" of the web. Always `202 { "ok": true }` once the account is the user's
(404 `{ "error": "Account not found" }` for an id that is not theirs, 400 for a bad body): the web may call it as
often as the user clicks, the server decides what happens.

- At most one run per account and kind at a time: a call while one is under way joins it.
- After a run, the account is left alone for a cooldown (mail 60 s, calendar and contacts 30 s): a call inside it
  does nothing.
- Mail never opens a connection of its own: it wakes the account's sync cycle (one INBOX tick on the connection
  it holds, or the poll tick of a poll-only account, inside the host's budget). An account that is not connected
  is left to its reconnect ladder.
- Without `accountId`, every enabled account of the user of that kind.
- Tasks have no local copy and no route: the web refetches them.

## sync.changes

`GET /api/sync/changes?cursor=<cursor>&limit=<n>`. Session required (401 without one). New in the rewrite, for
the offline (mobile) clients: what changed in the user's mail, calendars and contacts since a cursor, so a client keeps a local copy
without listing everything again. Contract: `SyncChangesBody` in `packages/contract/src/api/sync.ts`.

Query:

| Field    | Type                               | Meaning                                                                                                   |
| -------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `cursor` | string, optional                   | `cursor` of the previous answer, or the `seq` of a change. Opaque: store it, send it back, never parse it |
| `limit`  | decimal string, optional, 1 to 500 | changes per page, default 200                                                                             |

`200 { reset, cursor, hasMore, changes }`:

- `reset: true`: the client drops its copy and loads everything again with the list routes, then asks for changes
  from the `cursor` of this answer; `changes` is empty. Answered when `cursor` is absent (first start), when it is
  older than the oldest change still kept (see Pruning), or when it names a transaction this database has not
  reached (a database restored or replaced). The cursor of a reset is taken before the client's list calls, so a
  change made while it lists comes again in the feed: applying a change twice is harmless.
- `reset: false`: `changes` holds the next page, oldest first. `hasMore: true` means more are ready now: call again
  at once with the new `cursor`. `hasMore: false` and `pending: false`: the client is up to date; it calls again on a
  WebSocket event (`new_message`, `folders_synced`, `sync_complete`, ...), on resume, or on a timer.
  `pending: true` (only with `hasMore: false`): changes of the user are committed but held back by an older write
  transaction still open (see Ordering); the client calls again without waiting for an event, since the event
  of that change may already have been sent, backing off while `pending` stays true: 1 s, 2 s, 4 s, ... capped at
  30 s, back to 1 s once an answer has `pending: false` (a transaction left open can hold the feed for minutes).
  `pending` is false on a reset.

At most 120 calls per minute per user (in memory, per process), checked first:
`429 { "error": "Too many sync requests, try again in a minute", "code": "rate_limited" }` with `Retry-After`
(seconds). Each call is one REPEATABLE READ transaction of up to 500 payloads; a client paging with `hasMore`
and backing off on `pending` stays far below.

A change is `{ kind, op, id, seq }`, plus `payload` when `op` is `upsert`:

| `kind`        | `id`                   | `payload` (upsert)                                                                                                                                                                                                      |
| ------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account`     | the account id         | an `accounts.list` item (`AccountWithAliases`: no password, no token)                                                                                                                                                   |
| `folder`      | the folder row id      | a `mail.listFolders` item (`MailFolder`)                                                                                                                                                                                |
| `message`     | the message row id     | a flat `mail.listMessages` row (`MessageListItem` without the Snoozed fields) plus `thread_id`: the message's `thread_id`, else its own id (the key `threaded=true` groups on)                                          |
| `calendar`    | the calendar id        | a `calendar.listCalendars?all=1` item (`Calendar`): the user's own calendars, ignored ones included                                                                                                                     |
| `event`       | the event row id       | `SyncEvent`: `{ id, calendarId, uid, etag, ical, rangeStart, rangeEnd }`, the stored iCalendar resource (a series with its overrides and exceptions), to expand on the device; `rangeEnd` null for a series without end |
| `addressBook` | the book id            | an `addressBooks.list` item (`AddressBook`, with `contactCount`)                                                                                                                                                        |
| `contact`     | the contact or card id | a `contacts.list` row (`ContactListItem`, the server's contacts, collected ones included), or for a card of a CardDAV book an `addressBooks.listContacts` item (`RemoteContact`, which has `bookId`)                    |

The `account_name`, `account_email` and `account_color` of a message payload are the account's values when the
page was served: renaming or recoloring an account changes the `account` entity only, not its messages, so a
client keeps them from the `account` entity (by `account_id`) and never from a stored message payload.

`op: "delete"`: the entity is gone for the client, no payload. A message is deleted when its row is deleted,
marked deleted (`is_deleted`), or not listed (a placeholder row without Message-ID, subject or snippet). A
deleted account is one `account` delete: its folders and messages are not sent one by one, the client drops
them with the account. A deleted user's feed goes with the user. A move within an account updates the row's
`folder` (an `upsert`), or comes as a delete plus an upsert when the engine replaces the row.

Each entity appears at most once per answer and once in the kept window: the feed keeps the latest change per
entity, so a message read then starred comes once, with both flags. The payload is read when the page is served,
not when the change was made: it is the current state. Messages of a disabled account are in the feed too (the
account payload says `enabled: false`); the web lists leave them out. `seq` is a decimal string that grows along
the feed (for logs; page with `cursor`).

What makes a change (written by triggers on the tables, so the API, the mail engine and the old backend after a
rollback all feed it, in the same transaction as the write):

- message: insert, delete, and an update of a column of the list row (folder, uid, flags read/starred, deleted,
  subject, sender, recipients, date, snippet, attachments flag, category, unsubscribe headers, bulk, reaction,
  thread fields). Not the body cache, `synced_at`, `flags` beyond read and starred, or the search columns.
- folder: insert, delete, rename, and a change of the cached or server counts, of `special_use`, `no_select`,
  whether the counts are known, whether the last STATUS failed, or of the synced choice
  (`accounts.setSyncedFolders`). A STATUS answer that only moves `server_counts_at` is not a change, so
  `counts_stale` of a stored folder can go out of date: the client treats counts older than a few minutes as stale.
- account: insert, delete, any change of the account but `last_sync`, the passwords and the OAuth tokens, and a
  change of its aliases or push folders. `last_sync` and the live state are in `sync.status`.
- account, `verified`: an address proof made (`verified_at` set), removed, or whose address no longer matches
  the account's (a change of `email_address` is an account change anyway). A code sent or tried alone is not.
  A proof that lapses (a year, `PROOF_VALID_MS`) writes nothing: an hourly job (`expireAddressProofs`) sends the
  accounts whose proof expired since its last run (the first run after a start looks back 30 days), so
  `verified: false` reaches the client within the hour.
- calendar: insert, delete, and a change of its account, name, display name, colors, `visible`, `read_only` or
  `ignored` (not `url` or `ctag`), and a rename of its CalDAV account (`accountName`).
- event: insert, delete, and a change of its calendar, iCalendar text, etag, UID or time range. A CalDAV sync
  writing back the same resource only moves `updated_at` and is not a change.
- addressBook: insert, delete, a change of its name, description, `read_only`, `last_error` (not the CardDAV
  `sync_state` or `url`), a rename of its account, and a card added to it, removed, moved or turned unreadable.
- contact: insert, delete, a change of a field of the list row (`updated_at` included; the vCard text alone is not one; the photo counts
  through `has_contact_photo`), and for a card a change of its etag, book or summary.
- `has_contact_photo` of a message follows the contacts table and is not a change.

### Ordering

Rows sit in `sync_changes`, one per (user, kind, entity), each with its position: the top-level transaction that
wrote it (`xid8`) and a number from a sequence. A sequence alone is not safe: a transaction can take number 10,
another take 11 and commit first, and a client that read 11 would move past 10 before it commits. So a page only
returns rows whose transaction is below the xmin of the reader's snapshot (every transaction below it has ended,
and every transaction that has not is at or above it), ordered by (transaction, number); the cursor is that
position. A page runs in one `REPEATABLE READ READ ONLY` transaction, so the rows and their payloads come from one
snapshot. When nothing more is ready, the cursor moves up to (xmin, 0).

Cursors are sealed: `v2.` and 32 base64url characters, the position (transaction, number) as one AES-256 block
and 8 bytes of HMAC-SHA256 over it, under two keys derived from `ENCRYPTION_KEY` (`sync-cursor-enc`,
`sync-cursor-mac`). A user polling the feed sees neither the server-wide transaction id nor the sequence, which
would tell the activity of every user of the instance. A `v1.<tx>.<number>` cursor (in clear, issued before v2) is
answered with a reset whatever it names, its position is never read: with the reset of a cursor past xmax,
crafted v1 cursors would find the server's xmax by bisection. No client used v1, so nobody pays for it. A v2 cursor whose tag does not verify (a
key rotation, a cursor of another instance) is answered with a reset, not a 400.

The cost: a change shows only once every write transaction that started before it has ended. Writes are short
(milliseconds); a long one (an index build at startup, a bulk import, a session left open in another database of
the same Postgres server, since transaction ids are server wide) holds the feed back until it ends. Nothing is
lost meanwhile: the client sees `pending: true` and calls again soon. The server samples xmin every minute and logs
one warning (`sync feed held back`, with the oldest open write transaction its role may see) when it stays on one
transaction for 5 minutes (`HELD_WARN_MS`), then `sync feed flows again`. These two log lines are the only
signal: `/api/health` does not report a held feed (an operator alerts on the warning).

### Resets

A horizon counts once its transaction is below the reader's xmin: while an older transaction is still open, a
cursor from before it is answered normally, and gets its reset when that transaction ends (a fresh cursor never
sits below a counted horizon, so a reset is never repeated call after call).

Besides a missing, pruned or foreign cursor (or one sealed under another key), every client gets a reset after a TRUNCATE of a tracked table
(`messages`, `folders`, `email_accounts`, `account_aliases`, `account_notification_folders`,
`folder_sync_exclusions`, `users`, and since 0061 `calendars`, `calendar_events`, `caldav_accounts`,
`carddav_accounts`, `carddav_books`, `carddav_cards`, `contacts`, `email_account_verifications`), such as the old backend's backup restore (TRUNCATE then INSERT, which fires
no row trigger and would leave entities the client keeps forever): a trigger moves a horizon that holds for every
user, present or restored later with the same id, to the truncating transaction (migration
`0059_sync_truncate`). `public.plimail_sync_reset_all()` does the same by hand, after a restore that drops and
recreates the tables (docs/GATES.md).

A logical restore (`pg_dump` then restore, the usual way to move to a new major Postgres) keeps the old cluster's
transaction ids in `sync_changes` and `sync_change_horizons` while the new cluster counts from lower. Positions at
or above the current xmax are foreign: the reader ignores such a horizon (else every fresh cursor would sit below
it and reset again, call after call), and at start (`rebaseForeignPositions`, after the migrations) the server
deletes those rows and horizons and resets every client once, with a warning in the log. Old cursors name
transactions this cluster has not reached and get a reset. A point-in-time recovery to before cursors that were
already handed out cannot be told from the inside once the counter has passed them: after one, run
`SELECT public.plimail_sync_reset_all();` before the backend serves again.

A message payload carries the account's `account_name`, `account_email` and `account_color` as they were when the
message last changed: an account rename comes as an `account` change only, so the client shows those fields from
its account, not from the stored message.

### Pruning

An hourly job deletes the rows older than 30 days (`KEEP_DAYS`), 5 000 at a time, and keeps per user the newest
position it deleted (`sync_change_horizons`). A cursor before it gets a reset; a client that calls at least every
30 days never does. A cursor is not tied to a device: two devices of a user each keep their own.

Cost: `sync_changes` holds one small row per entity changed in the last 30 days (not one per write). A page is a
range scan of the index `(user_id, tx, seq)` plus one read of the page's messages by id, one per account for
folders, one for accounts, calendars, events, books and contacts each. An INSERT or DELETE pays one
`INSERT ... ON CONFLICT` per statement (statement triggers with transition tables), whatever the number of rows.
An UPDATE is a row trigger with a WHEN clause on the columns listed above: an UPDATE the client does not see (the
body cache, `read_changed_at`, `synced_at`, the STATUS timestamps, `last_sync`, a CalDAV `ctag`) costs one
comparison per row and copies nothing; a visible one costs one `INSERT ... ON CONFLICT` per row (docs/GATES.md has
the numbers on 50 000 messages).

Only the session user's rows are read (INV-24): the feed is filtered by `user_id`, and the payloads are read
through the user's accounts.

Errors: 400 `{ "error": "Invalid cursor" }` for a string that is not a cursor at all, 400
`{ "error": "limit must be 1 to 500" }`; 401; any other failure is the generic 500.

Source: none in the old backend (new route, asked on #49 for the mobile apps). Code: `apps/api/src/sync/` (schema
and triggers: migrations `0056_sync_changes`, `0059_sync_truncate`, `0061_sync_more_kinds`), `apps/api/src/routes/syncChanges.ts`.
