# Mail actions

Routes under `/api/mail` that change mail: flags, move, delete, archive, copy, spam, snooze, folders,
unsubscribe, and the manual sync triggers. Reading (lists, bodies, attachments, search) and sending
(send, drafts, scheduled, reactions) are specified elsewhere.

Old backend references are to `backend/src/routes/mail.js` (written `mail.js`) and
`backend/src/services/imapManager.js` (written `imapManager.js`) unless a path is given.
Contract: `packages/contract/src/api/mail-actions.ts`.

## Common rules

- **Auth.** Every route needs a session. Without one: `401 { "error": "Not authenticated" }`
  (`backend/src/middleware/auth.js` l. 7-29, mounted for the whole router at `mail.js` l. 30).
- **Errors.** Every 4xx and 5xx body is `{ "error": string }`. Error strings are quoted as the old
  backend sends them; `\u2014` stands for the em dash some of them contain, which the new backend sends
  unchanged. The front shows `error` as is in some
  toasts (spam and ham, `frontend/src/components/MessagePane.jsx` l. 221-233).
- **Ids.** Message and account ids are checked against a loose UUID pattern (8-4-4-4-12 hex, any
  version nibble, case-insensitive) before any query (`mail.js` l. 42-45). A bad id is a 400, never a 500.
- **Folder names and paths.** A non-empty string of at most 255 characters with no control character
  (`\x00-\x1f`, `\x7f`) (`mail.js` l. 36-40). Paths are the server's real paths (`INBOX.Foo`, `[Gmail]/Trash`).
- **Ownership.** A message or account that is not the session user's is answered exactly like a
  missing one (404, or left out of a bulk result). It is never a 403 (`backend/src/services/ownership.js`
  l. 49-66).
- **Deleted rows.** A row with `is_deleted = true` (a message an inbox rule expunged: flagged `\Deleted`
  on the server, hidden from every list) is answered like a missing message, `404 Message not found`,
  on every route of this file, and left out of a bulk result. See Known differences for the routes where
  the old backend still found it.
- **Bulk limit.** Bulk routes take 1 to 500 ids. The front sends at most 500 per request
  (`frontend/src/utils/bulkDelete.js` l. 4).
- **Count refresh.** After most mutations the server schedules a recount of the touched folders on the
  IMAP server 5 s later, which ends in a `folder_counts` event (`mail.js` l. 141-146, `imapManager.js`
  l. 4255-4265, `backend/src/services/folderStatus.js` l. 199). Below, "count refresh" means this.
- **Cached counts.** `folders.total_count` and `folders.unread_count` are adjusted by deltas, clamped
  at 0 (`backend/src/utils/mailUtils.js` l. 238-260). Below, "counts adjusted" means this.
- **WebSocket events** are sent to the session user's sockets only. Their shapes are in `specs/ws.md`.
  Events used here: `message_flags`, `folder_updated`, `folder_emptied`, `sync_complete`,
  `snooze_wakeup`, `folder_counts`. A `folder_updated`, `folder_emptied` or `snooze_wakeup` with an
  `accountId` also schedules a count refresh (`imapManager.js` l. 8234-8237).

## Data safety invariants

These are the "no data loss" rules the old backend holds. The new backend must hold every one of them.
Where the old backend falls short of `the engineering rules`, the gap is named and the stronger rule applies.

### I1. A permanent delete checks the server copy first

Before expunging a uid, the server copy at that uid is FETCHed (envelope + INTERNALDATE) under the same
mailbox lock, and compared with the database row (`imapManager.js` l. 7596-7620, bulk: l. 7835-7865):

- If the row or the copy has a Message-ID, both must carry the same one, brackets and outer whitespace
  ignored. A stored ID cut at the header length limit matches a live ID that starts with it
  (`imapManager.js` l. 2478-2490).
- If neither has one: same INTERNALDATE as the row's `date`, same first From address as `from_email`
  (case-insensitive), same subject when the envelope has one (`imapManager.js` l. 2510-2518). And no
  other message in the folder (searched within 2 days of the date) may match the row too; if one does,
  or the search fails, nothing is deleted (`imapManager.js` l. 2527-2541).
- No copy at that uid any more: reported as deleted (nothing to do).
- Copy is another message: nothing is deleted, the result is "mismatched" (single: `false`).

This applies to: `DELETE /messages/:id` on Drafts and Trash, and `bulk-delete` on Drafts and Trash.
It does **not** apply to `folders/empty` (whole folder by design) or to moves.

### I2. Expunge never takes another client's `\Deleted` messages

Without UIDPLUS, a plain EXPUNGE removes every `\Deleted` message in the mailbox. So the engine expunges
only when no other message of the folder carries `\Deleted`, checked before and again after its own
`\Deleted` STORE; otherwise nothing is expunged, its own flag is taken back, and the delete is reported
failed. Other clients' flags are never touched (the old backend unflagged and reflagged them, which lost
their `\Deleted` when the session died in between; `imapManager.js` l. 2655-2696, `expungeUids`). If a
search fails or the STORE is refused, nothing is expunged. Every expunge of the engine (delete, emulated
move, draft removal, empty folder) is serialised per account and folder, so two sessions of the pool never
see or take each other's `\Deleted` messages. The one window left is another client flagging a message
between the last check and the EXPUNGE; only UIDPLUS closes it.

### I3. MOVE fallback never deletes before the copy is confirmed

When the server has no MOVE (RFC 6851) and is not IMAP4rev2, the move is done as COPY, then expunge
(with I2) only if the COPY returned success. imapflow's own fallback expunges even when COPY failed
(full quota, missing folder) and loses the message. After the copy, a UID SEARCH of the source decides:
a message still there (failed or blocked expunge, I2) is reported `not_moved` with a warning that it may
be in both folders, and the destination is synced; the old backend reported it moved
(`imapManager.js` l. 2698-2715, `moveUids`). The MOVE capability test must never be looser than the
library's, or the library's unchecked fallback runs.

### I4. A move learns the new uid, or drops the row and resyncs

- With UIDPLUS, the new uid comes from COPYUID.
- Without UIDPLUS, the moved message is FETCHed (envelope + size) before the move, the destination's
  arrivals since its UIDNEXT are FETCHed after, and they are paired by content (Message-ID, sender,
  subject, Date header, size). A message whose content key is not unique on either side is left unpaired
  (`imapManager.js` l. 2543-2575, 2624-2657).
- The source uid is **never** reused as the destination uid: it can name another message there (#665).
- New uid known: the row is repointed to (destination folder, new uid). Unknown: the row is deleted, its
  State only the previous backend kept (category, unsubscribe, and the other carried columns) is kept in memory for the
  destination's next sync to give back (`backend/src/services/movedRowCarry.js` l. 15-60, `rememberDroppedRows` l. 42), and a sync
  of the destination folder starts at once.
- New in Plimail: the dropped row's **thread** comes back too. The sync threads the re-filed copy again
  from its headers, which loses a thread formed on the subject alone once the mail is older than the
  subject window (90 days) and any merge the headers do not show. When the destination sync started by
  the move ends, the copy it filed (same account, destination, Message-ID, and Date within one second)
  takes the dropped row's `thread_id`, but only while another live row of the account is still in that
  thread; otherwise (the thread was merged away meanwhile, or the message was alone in it) the sync's
  thread stays. A row without Message-ID or thread has nothing to give back. If that sync does not file
  the copy (it failed, or the server shows it later), the thread is not restored. The old backend did
  not carry the thread (its `CARRIED_COLUMNS` are category, unsubscribe and Bcc only).

### I5. A bulk move reports only what the server really moved

- With UIDPLUS, a requested uid missing from the server's uid map is not taken on trust: the search below
  decides. Still in the source, it is failed and its row is left for the next sync; gone, it moved with an
  unknown new uid (I4). The old backend failed it outright (`imapManager.js` l. 7705-7718, #407).
- With no map or an incomplete one, after an emulated move, or when the command threw, the outcome is rebuilt by searching which uids are still in
  the source (`imapManager.js` l. 7720-7830, `classifyMoveBySearch` l. 2449-2476):
  - source search fails or returns a non-array: everything failed, nothing touched;
  - with the pre-move FETCH: a uid that was there and left moved, one that was not there is stale and failed;
  - without it: if fewer messages arrived in the destination than left the source, the **whole batch**
    is reported failed.
- Only `succeeded` rows are touched in the database. A failed uid keeps its row where it was.

### I6. Sync cannot delete a row while it is being moved

Every source `(account, folder, uid)` is guarded before the IMAP move and released after the database
update, in a `finally`. The guard is reference-counted so overlapping operations compose. The deletion
reconciler skips guarded uids (`imapManager.js` l. 8266-8286, l. 8382). Without it, a reconcile tick
between the IMAP move and the row update deletes the message from both folders.

New backend: the contract method is `MailEngine.guardMove(refs): MoveGuard` (`{ release() }`, idempotent).
Beyond the source rows, the guard also keeps a sync from inserting a row for the uid `move` gives the message
in the destination, so no duplicate exists before the row is relocated. It is taken before `move` and released
in a `finally` after the relocation (`MailOps.guarded`). Used by bulk move, archive, delete to Trash, spam
and ham, snooze and unsnooze; never by permanent delete. A guard never released expires after 10 minutes.

### I7. Database relocation is one statement

Bulk move, archive and trash relocate rows with one CTE: delete the source rows, re-insert at the
destination those with a known new uid (new row id, every data column carried), and if a sync already
inserted that uid keep the synced row and fill in only what the previous backend alone knew (category, unsubscribe,
Bcc, and in Plimail the thread: the moved row's value wins when it has one) (`mail.js` l. 58-120, `relocateRows`,
`movedRowCarry.js` l. 15-17). `synced_at`, `is_deleted` and `snippet_attempted_at` are not carried: they take
their defaults, so the moved row is stamped fresh and a destination sync already running keeps it. Rows with no new uid are dropped and remembered for the sync (I4).
A new `messages` column must be added to the carried list, or every move resets it (guarded by a test
in the old backend that reads the migrations).

### I8. Flags: local change wins for 30 s and failed pushes are retried

- Read/star writes stamp `read_changed_at` / `star_changed_at`. The flag sync does not overwrite a value
  changed less than 30 s ago (`mail.js` l. 1075-1080).
- The IMAP STORE is tried on the IDLE session for INBOX (bounded 5 s), then up to 2 times on a pool
  connection. ImapFlow answering `false` (server applied nothing) counts as a failure
  (`imapManager.js` l. 7300-7417). Flag operations of one account are serialized, so an old STORE cannot
  land after a newer one.
- On failure the change is queued (keyed by message + flag, latest value wins); a reconciler re-pushes it
  every 15 s and re-stamps the 30 s marker meanwhile, and a later successful push of the same message +
  flag drops the queued one (`imapManager.js` l. 564, 3140-3215). The old queue is in memory: lost on
  restart. The HTTP answer is a success either way (the database is the user's truth).

### I9. Move and Message-ID: gap in the old backend

`the engineering rules` requires move and delete to check the UID **and** the Message-ID before acting, and
`MailEngine.move` documents it. The old backend does this for permanent deletes (I1) but **not for
moves**: `moveOneUid` and `bulkMoveMessages` move whatever the uid holds. It only detects stale uids after
the fact (I5) or, without UIDPLUS, uses the pre-move FETCH for pairing, not for refusal. The new backend
must FETCH the envelope of each uid before MOVE, under the same lock, and refuse (report failed, touch
nothing) a uid whose copy is not the row's message by the I1 rule. This changes no route shape: a
refused uid is a failed id (`bulk-move`, `bulk-archive`, `bulk-delete` with reason `changed`) or, for
single-message routes, the same error as a failed move.

### I10. Failure semantics: no optimistic rollback on the server

The server never writes the database ahead of IMAP for moves and deletes: rows change only after IMAP
confirms. Flags are the exception (database first, I8). The front applies changes optimistically and
puts back what the server reports as not done (`frontend/src/components/MessageList.jsx` l. 1640-1660,
`frontend/src/utils/bulkDelete.js` l. 10-27). So per-id results in bulk answers are load-bearing: an id
missing from `moved`, `deleted` or `archived` is shown again.

## mail.setRead

`PATCH /api/mail/messages/:id/read`, session.

- Params: `id` UUID. Body: `{ "read": boolean }`.
- 200 `{ "ok": true, "is_read": <read> }` (echoes the body value).
- 400 `Invalid message id`. 404 `Message not found`.
- Effects: DB `is_read`, `read_changed_at = NOW()` first (I8). If the value changed: counts adjusted
  (unread -1 or +1) and `message_flags { accountId, changes: [{ id, is_read }] }` broadcast. Then IMAP
  `\Seen` STORE; on failure queued for retry (I8), still 200. Count refresh.
- Sharp edges: the old route does not validate `read`; a non-boolean is written as is. The contract
  requires a boolean. The current front does not call this route (it uses `bulk-read` with one id) but
  other clients may.
- Source: `mail.js` l. 1065-1103; `imapManager.js` l. 7300-7417, 3148-3170.

## mail.setStar

`PATCH /api/mail/messages/:id/star`, session.

- Params: `id` UUID. Body: `{ "starred": boolean }`.
- 200 `{ "ok": true, "is_starred": <starred> }`.
- 400 `Invalid message id`. 404 `Message not found`.
- Effects: DB `is_starred`, `star_changed_at = NOW()` first, then IMAP `\Flagged` STORE, queued for retry
  on failure (I8). Count refresh. If the value changed: `message_flags { accountId, changes: [{ id, is_starred }] }`.
  Stars never change unread counts.
- Sharp edges: `starred` is not validated in the old route. The front calls it per message, also for
  multi-selection (`MessageList.jsx` l. 1046).
- Source: `mail.js` l. 1105-1137.

## mail.bulkRead

`POST /api/mail/messages/bulk-read`, session.

- Body: `{ "ids": UUID[1..500], "read": boolean }`.
- 200 `{ "ok": true, "updated": string[] }`: ids whose state actually changed. Ids not owned or already
  in that state are left out, without error. Nothing owned: `updated: []`.
- 400 `ids array required`, `Too many ids \u2014 maximum 500 per request`, `Invalid message IDs`,
  `read must be a boolean`. 500 `Failed to update messages`.
- Effects: one DB update for the changed rows (I8 stamp), counts adjusted per folder,
  `message_flags { changes: [{ id, is_read }] }` (no `accountId` here) broadcast, then IMAP STORE per
  message, 3 at a time per account; each failure queued for retry, each success clears the queue. Count refresh.
- Sharp edges: the front's main read path (opening a message marks it read through here,
  `frontend/src/utils/markRead.js` l. 65). The answer does not depend on IMAP.
- Source: `mail.js` l. 1394-1466.

## mail.bulkStar

`POST /api/mail/messages/bulk-star`, session.

- Body: `{ "ids": UUID[1..500], "starred": boolean }`.
- 200 `{ "ok": true, "updated": string[] }` as `bulk-read`.
- 400 as `bulk-read` with `starred must be a boolean`. 500 `Failed to update messages`.
- Effects: as `bulk-read` with `\Flagged`, `is_starred`, `star_changed_at`; no count change;
  `message_flags { changes: [{ id, is_starred }] }`.
- Source: `mail.js` l. 1468-1529.

## mail.markAllRead

`POST /api/mail/mark-all-read`, session.

- Body: `{ "accountId": UUID, "folder"?: string }` (`folder` defaults to `INBOX`).
- 200 `{ "ok": true }`, before IMAP is done.
- 400 `Invalid account id`, `Invalid folder name`. 404 `Account not found`.
- Effects: every row of the folder gets `is_read = true` and a fresh `read_changed_at` (read ones too, so
  a racing flag pull cannot take them back); folder `unread_count = 0`; `sync_complete { accountId }`
  broadcast. In the background: IMAP `+FLAGS \Seen` on UNSEEN uids up to the highest uid the database
  update covered (mail arriving later stays unread), in chunks of 500 with one retry per chunk, skipping
  uids that are unread in the database again by then; the whole write is retried after 5 s and 30 s;
  count refresh once it ends (`imapManager.js` l. 7486-7575).
- New backend: the rows first, then one `MailEngine.markAllRead(accountId, folder, { uidCeiling,
  uidValidity })` in the background: `uidCeiling` is the highest uid of the rows marked, `uidValidity` the
  folder row's, both read in the same statement as the update (one snapshot: a sync that renumbers the
  folder commits the new UIDVALIDITY and the removal of the old rows together, so a ceiling of one
  numbering never leaves with the other). A folder with no known UIDVALIDITY gets no IMAP pass: the rows
  stay read in the database and the API logs an error (`mark-all-read not sent to the server`). The
  contract takes the ceiling and the UIDVALIDITY together or neither (then the engine reads both from its
  cache in one query, and refuses with `MessageMismatchError` `unprovable` when it has no UIDVALIDITY). The engine runs
  the old pass (UNSEEN up to the ceiling, chunks of 500, retries, skips uids unread in the database again)
  and refuses a folder renumbered since. The `200 { "ok": true }` therefore means "recorded", not "done on
  the server": the server may confirm much later. When the retries fail the engine keeps the rows read in
  its cache (no sync reverts them), queues the operation and replays it, same ceiling and same UIDVALIDITY
  check, once the account is connected again (one per folder: a later click replaces an earlier one, with
  the higher ceiling). The API logs that queued failure as a warning (`mark-all-read queued for retry`), and a
  failure the engine never retries (renumbered folder, read-only mode) as an error. It is given up only on a renumbered
  folder or after the engine's attempt limit; the next sync then takes the server's state. The API passes
  no `marker`: it is a begin/end bracket, not an identifier, and a client retry of the route is harmless
  (a second pass finds nothing unseen under the ceiling).
- Sharp edges: an empty folder in the database still answers 200. Old: it still runs the IMAP pass without
  a ceiling (marks everything unseen on the server). New: no IMAP pass (ceiling 0 marks nothing).
- Source: `mail.js` l. 1187-1213.

## mail.deleteMessage

`DELETE /api/mail/messages/:id`, session.

- Params: `id` UUID.
- 200 `{ "ok": true }`.
- 400 `Invalid message id`. 404 `Message not found`. 409 `This message is already being deleted` (same
  user and id in flight, case-insensitive; checked before the lookup, so it wins over the 404 when the
  first request already moved or dropped the row, as in `mail.js` l. 2434-2441). 409 `This message changed on the server and was not deleted. Refresh and try
  again.` (I1 refusal). 422 `No Trash folder configured for this account`. 500 `Failed to delete draft`,
  `Failed to delete message`.
- Effects, by where the message is:
  - **Drafts** (any Drafts path of the account): permanent delete with I1 check. Done: row deleted, counts
    adjusted, `folder_updated { folder, accountId }`. The draft path does not take the move guard.
  - **Trash** (any Trash path): permanent delete with I1 check, row deleted, counts adjusted.
  - **Elsewhere**: guard (I6), IMAP move to the resolved Trash folder (I3, I4). New uid known: any other
    row already at (Trash, new uid) is deleted, then the row moves there **and takes a new id**, so a
    replayed DELETE of the old id is a 404 instead of a permanent delete in Trash. Unknown: row dropped
    and Trash synced (I4). Counts adjusted (Trash +1 only when the new uid is known).
  - Then `folder_updated` for the **source** folder and a count refresh.
- I1 refusal: the row is deleted anyway (sync never fixes a row whose uid holds another message), counts
  adjusted, the folder is synced, `folder_updated`, and 409.
- Sharp edges: the front calls this for a single selected message and for "unsubscribe then trash"
  (`MessagePane.jsx` l. 1010, 1252). Trash and Drafts are resolved from `folder_mappings`, then special-use
  and names (`backend/src/utils/mailUtils.js` l. 71-115, 270-275).
- Source: `mail.js` l. 2325-2426 (`refuseStaleExpunge`, `deleteMessage`), l. 2428-2446; `imapManager.js`
  l. 7580-7620.

## mail.bulkDelete

`POST /api/mail/messages/bulk-delete`, session.

- Body: `{ "ids": UUID[1..500] }`.
- 200 `{ "ok": true, "deleted": string[], "failed": [{ "id": string, "reason": "not_found" | "no_trash" | "changed" | "imap" }] }`.
  Every requested id (deduplicated) is in exactly one of the two lists. Nothing owned: `deleted: []`
  and every id `not_found`.
- 400 `ids array required`, `Too many ids \u2014 maximum 500 per request`, `Invalid message id format`.
  500 `Failed to delete messages`.
- Effects: every owned row is guarded (I6) until the end. Per account: no Trash folder, all its ids fail
  `no_trash`. Rows in a Trash or Drafts path are permanently deleted per folder with I1
  (`bulkPermanentDelete`); the others are moved to Trash per source folder (`bulkMoveMessages`, I3-I5).
  An account that throws keeps what it already did; the rest of its ids fail `imap`. Then: expunged rows
  deleted; I1-refused rows deleted too, their folders synced, `folder_updated` for each, reason
  `changed`; trashed rows relocated (I7), Trash synced for those without a new uid; counts adjusted;
  `folder_updated` for each Trash folder that gained mail; count refresh.
- Sharp edges: this is the conversation delete ("trash the thread"): the front sends every message id of
  the conversation (`frontend/src/utils/threadActions.js` l. 219). The front reads `deleted` and
  `failed[].reason`, and words the error from `no_trash` and its own `request` reason
  (`frontend/src/utils/bulkDelete.js` l. 10-35).
- Source: `mail.js` l. 1531-1747; `imapManager.js` l. 7681-7865.

## mail.bulkMove

`POST /api/mail/messages/bulk-move`, session.

- Body: `{ "ids": UUID[1..500], "folder": string }` (destination path).
- 200 `{ "ok": true, "moved": string[] }`: ids the server confirmed moved. Nothing owned: `moved: []`.
- 400 `ids array and folder required`, `Too many ids \u2014 maximum 500 per request`,
  `Invalid destination folder`, `Invalid message id format`. 500 `Failed to move messages`.
- Effects: guard (I6); per account, the destination must exist in `folders` for that account or the
  account's ids are skipped (left out of `moved`); per source folder `bulkMoveMessages` (I3-I5);
  relocation (I7); destination synced for accounts where a new uid was missing; counts adjusted (source
  down, destination up); `folder_updated { folder: <destination>, accountId }`; count refresh.
- Sharp edges: a message already in the destination folder is "moved" onto itself (no check). The front
  reads only `moved` and restores the rest (`MessageList.jsx` l. 1646-1660, `Sidebar.jsx` l. 406).
  Drag and drop and "move conversation" both use this route.
- Source: `mail.js` l. 1749-1868.

## mail.bulkMoveToAccount

`POST /api/mail/messages/bulk-move-to-account`, session. New in Plimail (the old backend never moved mail
across accounts). A move inside one account stays `bulk-move` (IMAP MOVE); this route is only for messages of
other accounts of the user. IMAP has no move between servers, so each message is copied, the copy checked,
and only then the source removed: an expunge is permanent, so any doubt keeps the source.

- Body: `{ "ids": UUID[1..50], "accountId": UUID, "folder": string }`: the destination account and the path
  of one of its folders. The front sends small batches (a few ids per request) and shows the progress
  between them.
- 200 `{ "ok": true, "moved": string[], "failed": [{ "id", "reason" }] }`. Every requested id is in exactly
  one list. Reasons, nothing changed: `not_found` (not the user's, or a deleted row), `busy` (a delete or
  another move of that message is running), `same_account` (already in the destination account: use
  `bulk-move`), `no_message_id` (nothing could prove the source UID still holds it at delete time),
  `changed` (the source UID holds another message, or none any more: the source folder is synced),
  `fetch_failed`, `append_failed`. Reasons where a copy may be in both accounts: `not_verified` (the APPEND
  was answered but the copy was not found at the destination; the source is kept) and `source_kept` (the
  copy is confirmed, the source could not be removed).
- 400 `ids, accountId and folder required`, `Too many ids \u2014 maximum 50 per request`,
  `Invalid message id format`, `Invalid account id`, `Invalid destination folder` (also: not a folder of
  that account, or `\Noselect`). 404 `Account not found` (not the user's, or disabled). 500 `Internal server error`.
- Effects, one message at a time (one raw message in memory), every connection from the accounts' pools,
  never the IDLE session:
  1. The source row is guarded (I6) until its row is updated.
  2. The whole message is read from the source (`BODY.PEEK[]`, so it stays unread), after the engine checked
     UIDVALIDITY and Message-ID at that UID (I9).
  3. APPEND to the destination folder, once, never retried, with the row's INTERNALDATE (`date`) and flags:
     `\Seen` and `\Flagged` from the row (the user's truth, I8), `\Answered` and `\Draft` from the flags the
     sync stored. Keywords are not carried: a server without `\*` in PERMANENTFLAGS may refuse them.
  4. The copy is checked. Its UID comes from APPENDUID (UIDPLUS), else from a search of the destination by
     Message-ID that must find exactly one message; then the message at that UID is read back and must
     carry the Message-ID. Anything else is `not_verified`, and the source is not touched.
  5. Source removed. With UIDPLUS on the source server: `\Deleted` then `UID EXPUNGE` of that UID alone,
     after the engine checked the Message-ID again (I1). Without UIDPLUS a plain EXPUNGE would take every
     `\Deleted` message of the folder, so the source is moved to the source account's Trash instead (I3,
     I4); with no Trash, or a source already in Trash, it is kept (`source_kept`).
  6. Source row deleted (or relocated to Trash, I7), counts adjusted. The destination row comes from the
     destination sync the APPEND starts, with a new id.
     After the batch: `folder_updated { folder, accountId }` for each source folder that lost mail and for the
     destination folder; count refresh.
- Sharp edges: a message with no Message-ID is refused, even with UIDPLUS on both sides: the delete of
  the source could not be proved to hit the same message. Moving it twice (two tabs) is refused by `busy`
  while the first runs. Plimail-only state of the row (category, pin, thread, snooze) does not follow the
  message to the other account.

## mail.bulkArchive

`POST /api/mail/messages/bulk-archive`, session.

- Body: `{ "ids": UUID[1..500] }`.
- 200 `{ "ok": true, "archived": string[], "noArchiveFolder": string[] }`: `noArchiveFolder` lists
  **account ids** with no archive folder (their messages are not archived).
- 400 `ids array required`, `Too many ids \u2014 maximum 500 per request`, `Invalid message IDs`.
  500 `Failed to archive messages`.
- Effects: as `bulk-move`, to the archive folder resolved per account (`backend/src/utils/mailUtils.js`
  l. 115-148). When that folder is Gmail's All Mail (`\All`), the rows are deleted instead of relocated
  (All Mail is not synced) and its counts are not touched. `folder_updated` for each other destination.
- Sharp edges: the front shows a notice when `noArchiveFolder` is non-empty
  (`threadActions.js` l. 186-190, `frontend/src/utils/threadedArchive.js` l. 88-98).
- Source: `mail.js` l. 1906-2058.

## mail.archiveThreads

`POST /api/mail/threads/archive`, session. Archive whole conversations of a folder. New.

- Body: `{ "threads": [{ "threadId": string, "folder": string, "accountId"?: UUID }] }`, 1 to 100 entries.
  `threadId` is the thread key a row of the threaded list carries as `thread_id` (1 to 998 characters),
  `folder` the folder that list shows, `accountId` its account. Without `accountId` the entry is the
  unified inbox: every enabled account of the user that is in it.
- 200 `{ "ok": true, "threads": [{ "threadId", "folder", "accountId": string | null, "ids": string[],
  "moved": string[] }], "noArchiveFolder": string[] }`, one entry per requested thread, in the order of the
  request. `ids` are the live messages of that thread the server found in that folder, `moved` those it
  archived. `noArchiveFolder` as in `mail.bulkArchive`.
- 400 `Invalid threads` (a body that does not match).
- **What is a conversation here.** The server resolves each entry itself, from its own rows: the messages
  of the user (`email_accounts.user_id`) whose `thread_key` is `threadId`, whose `folder` is exactly
  `folder`, in the account named (it must be the user's and enabled) or in the unified scope, not
  `is_deleted`, and not a placeholder row (the rows the list leaves out). Nothing else is touched: the
  messages of the same conversation in another folder (Sent, an older one in Archive) stay where they are.
  An unknown thread, folder or account, or another user's, resolves to `ids: []` and changes nothing.
- Effects: the resolved ids go through `mail.bulkArchive` (guard I6, IMAP MOVE I3-I5, relocation I7). It is
  a move: nothing is ever expunged.
- Why: a conversation is one row of the threaded list. Archiving only the row's newest message left the
  older ones in the folder, and the row came back with the previous one.

## mail.moveThreads

`POST /api/mail/threads/move`, session. Move whole conversations of a folder to another folder.

- Body: `{ "threads": [...], "folder": string }`; the threads as `mail.archiveThreads`, `folder` the destination
  (a folder of each message's own account).
- 200 `{ "ok": true, "threads": [{ "threadId", "folder", "accountId": string | null, "ids": string[],
  "moved": string[] }] }`: `moved` are the ids now in `folder`.
- 400 `Invalid threads`.
- Effects: the resolved ids go through `mail.bulkMove` (guard I6, IMAP MOVE I3-I5, relocation I7). It is a
  move: nothing is ever expunged. Dragging a conversation row onto a folder takes every mail of it, not the
  newest alone.

## mail.trashThreads

`POST /api/mail/threads/trash`, session. Move whole conversations of a folder to the Trash. New.

- Body and resolution: as `mail.archiveThreads`.
- 200 `{ "ok": true, "threads": [{ "threadId", "folder", "accountId": string | null, "ids": string[],
  "moved": string[] }] }`: `moved` are the ids now in the account's Trash.
- 400 `Invalid threads`.
- Effects: the resolved ids go through `mail.bulkDelete` with the permanent delete turned off: each one is
  moved to the account's Trash (guard I6, I3-I5, I7). A message that is in a Trash or Drafts path when the
  move runs (the folder named was one, or the message moved there meanwhile) is **not expunged**: it is
  left where it is and out of `moved`. An account with no Trash folder moves nothing. Deleting mail of the
  Trash for good stays `mail.deleteMessage` / `mail.bulkDelete`, one message at a time, after the front
  asked.

## mail.copyMessage

`POST /api/mail/messages/:id/copy`, session. Applies a "label": the message stays where it is and a copy
goes into a user folder.

- Params: `id` UUID. Body: `{ "folder": string }`.
- 200 `{ "ok": true, "uid": number | null }` (destination uid, `null` without UIDPLUS).
- 400 `Invalid message or folder`; `Folder is not a copy target` (unknown, `\Noselect`, or the message's
  own folder); `System folder is not a label target` (special-use inbox, sent, drafts, trash, junk,
  spam, archive, all, flagged; names Inbox, Sent, Drafts, Trash, Spam, Junk, Archive, All Mail, Starred,
  Important; or any folder in `folder_mappings`). 404 `Message not found` (also a deleted row or a
  disabled account, or nothing at the row's UID on the server any more). 502 `Could not copy message`.
- Effects: IMAP COPY, after the engine checked that the UID still names the row's message (UIDVALIDITY of
  the folder when the row's folder has one, then Message-ID, #125): copying another message would put
  the wrong mail under the label. The engine's errors are told apart by `name` and `code`: `NotFoundError`
  with `code: "gone"` answers 404 `Message not found`; `MessageMismatchError` with `code` `mismatch`,
  `unprovable` or `uidvalidity_changed` keeps the 502 for the front but is logged apart (a stale row, not a
  server failure). Both resync the source folder. `false` from the server is a failure. Uid known: a sibling row is
  inserted at once; if that insert fails, it is **not** reported as a failure (a retry would make a
  second copy), the destination is synced instead. `folder_updated { folder, accountId }`.
- Sharp edges: for a conversation the front calls it once per message of the thread, one after another
  (`frontend/src/utils/labelPicker.js` l. 35-55).
- Source: `mail.js` l. 1870-1904; `imapManager.js` l. 1551, 7628-7679.

## mail.markSpam

`POST /api/mail/messages/:id/spam`, session.

- Params: `id` UUID. No body.
- 200 `{ "ok": true, "folder": string, "newUid": number | null }`, or when already there
  `{ "ok": true, "alreadyInFolder": true, "folder": string }`.
- 400 `Invalid message id`. 404 `Message not found`. 422 `No spam folder configured for this account`.
  502 `IMAP move failed: <detail>`.
- Effects: guard (I6), single move (I3, I4). New uid known: any other row at (spam, new uid) deleted,
  the row repointed (keeps its id, unlike delete). Unknown: row dropped, spam folder synced. Counts
  adjusted. If the account had no `folder_mappings.spam`, the folder used is saved there.
  `folder_updated { folder: <spam>, accountId }`, count refresh.
- Sharp edges: the 502 body carries the raw IMAP error, and the front shows it.
- Source: `mail.js` l. 2446-2532 (`moveForSpamLabel`).

## mail.markHam

`POST /api/mail/messages/:id/ham`, session.

- Params: `id` UUID. No body.
- 200 as `mail.markSpam`, destination `folder_mappings.inbox` or `INBOX`.
- 400 `Invalid message id`, `Message is not in the spam folder`. 404 `Message not found`. 502 as spam.
- Effects: as `mail.markSpam`, without the mapping write.
- Source: `mail.js` l. 2666-2688, 2450-2513.

## mail.snooze

`POST /api/mail/messages/:id/snooze`, session.

- Params: `id` UUID. Body: `{ "until": string }` (ISO date, future, at most 30 days ahead).
- 200 `{ "ok": true }`.
- 400 `Invalid message id`; `until is required`, `until must be a valid ISO date`,
  `until must be in the future`, `until must be within 30 days`; `Message has no Message-ID header \u2014 cannot snooze`;
  `Message is already snoozed`; `Message is already in Snoozed folder`. 404 `Message not found`.
  500 `Failed to move message to Snoozed folder`.
- Effects: the whole reply chain is snoozed, not only this message: messages of the same thread linked
  by Message-ID / In-Reply-To / References to this one, in **this message's folder**, not already
  snoozed, deduplicated by Message-ID, this message first (`mail.js` l. 2075-2145). Stale snooze records
  of those messages are deleted. The `Snoozed` folder is created if missing and its real server path is
  used; a folder just created is synced once while empty, before the first move, so its UIDVALIDITY is
  known and its first sync does not void the rows moved in (new ids would break a later unsnooze). Per message: guard (I6); the `snoozed_messages` record is inserted **before** the move (a crash
  after the move must not leave a message in Snoozed with nothing to wake it); move (I3, I4); move
  failed: record deleted, and if it is the acted-on message, 500 and stop, else skip it. New uid: row
  repointed. Unknown: row dropped and Snoozed synced (the wake-up finds the message by Message-ID).
  Counts adjusted. Count refresh. No direct event.
- Sharp edges: a snooze record counts only while its message is in the snoozed folder
  (`LIVE_SNOOZE_SQL`, `mail.js` l. 2057-2061).
- Source: `mail.js` l. 2057-2158 (`LIVE_SNOOZE_SQL`, `gatherSnoozeConversation`, `parseSnoozeUntil`), l. 2185-2281.

## mail.changeSnooze

`PATCH /api/mail/messages/:id/snooze`, session.

- Params: `id` UUID. Body: `{ "until": string }` (same rules as `mail.snooze`).
- 200 `{ "ok": true, "until": string }` (ISO, normalised).
- 400 `Invalid message id` and the `until` errors. 404 `Message not found`, `Message is not snoozed`.
- Effects: updates `snooze_until` of the live records snoozed together with this message (same reply
  chain, same Snoozed folder, same current wake time). `folder_updated { folder: <message folder>, accountId }`.
- Source: `mail.js` l. 2160-2180 (`snoozedTogether`), l. 2283-2298.

## mail.unsnooze

`POST /api/mail/messages/:id/unsnooze`, session.

- Params: `id` UUID. No body.
- 200 `{ "ok": true, "restored": number }`: how many of the group are back (or being brought back by the
  sweep at that moment).
- 400 `Invalid message id`. 404 `Message not found`, `Message is not snoozed`.
  500 `Failed to bring the message back`.
- Effects: each record of the group is woken as the sweep does it, but keeping the read state: re-read
  the live record; original folder gone or `\Noselect`: back to INBOX; guard (I6); move back (I3, I4);
  repoint the row unless the destination's sync already filed it (then the Snoozed row goes); unknown
  uid: row dropped, folder synced; record deleted; counts adjusted; `snooze_wakeup { accountId }`. A wake
  already running for a record is not repeated (`imapManager.js` l. 8012-8205). Count refresh.
- Source: `mail.js` l. 2300-2321; `imapManager.js` l. 8018-8205.

## Snooze wake-up

Not a route: the background job of `apps/api` (`apps/api/src/mail/snoozeWaker.ts`, started in `main.ts`,
stopped on shutdown before the pool closes). The old backend ran it in the IMAP manager.

- Timing: a sweep at start, then every 60 s (old: every 60 s, the first one a minute after start). A sweep
  still running is not doubled.
- Due: a live record (its message still in the snoozed folder, `LIVE_SNOOZE`) with `snooze_until <= now()`
  (database clock).
- Several processes: a sweep claims due records in batches of 50 (`FOR UPDATE SKIP LOCKED`) and writes a
  lease into `snooze_until` (now + 5 min), so another process does not see them as due. A failed wake gives
  the record its time back (unless it was changed meanwhile) and the next sweep tries it again; a process
  that died mid-wake leaves a lease that falls due again after 5 minutes. A record tried once is not claimed
  again in the same sweep. The old backend had one process and an in-memory "being woken" set instead.
- Per record, as `mail.unsnooze` (original folder gone or `\Noselect`: INBOX; move (I3, I4); row repointed,
  or dropped and the destination synced when the server named no UID; record deleted; counts adjusted), but
  the message comes back **unread**: `is_read = false`, `read_changed_at = now()` in the database first,
  then `\Seen` removed on the server (a refused STORE is logged; the engine keeps it for retry). Moved
  without a new UID: once the destination sync filed it, marked unread only if exactly one message of that
  folder carries its Message-ID. Counts: the snoozed folder -1 (unread -1 if it was unread), the destination
  +1 and unread +1.
- Then `snooze_wakeup { accountId }` to the record's user, one per message woken. A failure on one message
  is logged and does not stop the others.
- Orphans: records 5 minutes past due whose message is no longer in the snoozed folder are deleted at the
  end of each sweep.
- `IMAP_READ_ONLY` (shadow run, fail-closed): nothing is claimed, moved, flagged or deleted; the number of
  due records is logged as a warning.
- Known differences: the guard of the source UID against a concurrent expunge reconcile (INV-04, `guardMove`)
  is not applied here yet, as in the other moves of `apps/api`; the count refresh after `snooze_wakeup` is
  the one `apps/api` does for every such event.
- Source: `imapManager.js` l. 8001-8010 (`startSnoozeWatcher`), l. 8016-8205 (`wakeSnoozed`), l. 8208-8232
  (`_runSnoozeWakeup`), `index.js` l. 276.

## mail.createFolder

`POST /api/mail/folders`, session.

- Body: `{ "accountId": string, "name": string, "parentPath"?: string | null }`.
- 200 `{ "ok": true, "path": string }`: the real server path (namespace prefix and delimiter applied,
  existing folder's casing on a case-insensitive server).
- 400 `accountId and name required`, `Invalid folder name`, `Invalid parent path`.
  404 `Account not found`. 500 `Failed to create folder`.
- Effects: IMAP CREATE of `parentPath/name` (split on `/`, joined with the server's delimiter and
  namespace); an existing folder is not an error. Then a `folders` row with the account's delimiter
  (`ON CONFLICT DO NOTHING`). No event.
- Sharp edges: `accountId` is not UUID-checked in the old route; a malformed one fails in Postgres and is
  a 500. The contract requires a UUID. `name` is trimmed.
- Source: `mail.js` l. 1215-1254; `imapManager.js` l. 7424-7426.

## mail.deleteFolder

`POST /api/mail/folders/delete`, session.

- Body: `{ "accountId": string, "path": string }`.
- 200 `{ "ok": true }`.
- 400 `accountId and path required`, `Invalid folder path`. 404 `Account not found`.
  500 `Failed to delete folder on server`.
- Effects: IMAP DELETE first (if the pooled session has that folder selected, INBOX is selected first).
  Only after success: the `folders` row and every `messages` row of that path are deleted. Child folders
  are not touched. No event.
- Sharp edges: no UUID check on `accountId` (500 on a malformed one in the old backend).
- Source: `mail.js` l. 1256-1273; `imapManager.js` l. 7437-7446.

## mail.renameFolder

`POST /api/mail/folders/rename`, session.

- Body: `{ "accountId": string, "oldPath": string, "newName": string }` (`newName` is the last segment
  only).
- 200 `{ "ok": true, "newPath": string }`. The front reads `newPath` (`Sidebar.jsx` l. 633).
- 400 `Missing required fields`, `Invalid folder name`, `Invalid folder path`. 404 `Account not found`.
  500 `Failed to rename folder`.
- Effects: new path = old path with its last segment (split on the folder's stored delimiter, else `/`)
  replaced. IMAP RENAME; INBOX is refused; if the pooled session has the folder selected, INBOX is
  selected first, because CLOSE would expunge messages another client only flagged `\Deleted`. Then, for
  the folder **and its whole subtree**: rows a racing sync already created at the new paths win (old
  ones deleted), folders and messages repathed, `snoozed_messages.snoozed_folder` and `original_folder`
  repathed (else a wake-up strands the message), folder name updated, and the owner's `favoriteFolders`
  and `hiddenFolders` preferences follow (Plimail; the old backend left them pointing at the old path). No
  event.
- Sharp edges: the database work is not in a transaction; a failure halfway after a good IMAP RENAME
  answers 500 with the server already renamed (the next folder sync converges). The engine's folder sync
  sees the RENAME too and files the new path in its own transaction, so the repath can deadlock with it or
  meet its new row (seen on the lab, #25): on a deadlock, serialization failure or unique violation the
  whole repath runs again (3 tries in all), each pass starting from what the sync committed.
- Source: `mail.js` l. 1275-1355; `imapManager.js` l. 7448-7461.

## mail.moveFolder

`POST /api/mail/folders/move`, session. New in Plimail (the old backend had no such route).

- Body: `{ "accountId": string, "path": string, "parentPath": string | null }`. `parentPath: null` is the
  top of the account's hierarchy (`INBOX` plus the delimiter on a server that keeps every folder under
  INBOX, as Courier does).
- 200 `{ "ok": true, "newPath": string }`: the new parent's path, the server's delimiter, then the folder's
  last segment. A folder already under that parent answers its own path and nothing is sent.
- 400 `{ error, code }`: `protected` (INBOX; a folder with a special-use attribute, a stock name at the top
  level, the account's trash, drafts, spam or archive folder, or one named in `folder_mappings`; or a folder
  holding one of these), `into_itself` (the new parent is the folder or one of its subfolders),
  `no_hierarchy` (the server has no delimiter). 404 `Account not found`, or `{ code: "not_found" }` for an
  unknown folder or parent. 409 `{ code: "exists" }`: the parent already holds a folder of that name
  (INBOX counts, whatever its case). 502 `Failed to move folder`: the server refused or failed.
- Effects: one IMAP RENAME; the server moves the subfolders with it. The engine checks again against the
  server's own LIST (into itself, name taken) before it sends anything. Then the database follows as for
  `mail.renameFolder` (folder and subtree, their cached messages, the sync choice, the notified folders,
  snoozes), and the owner's `favoriteFolders` and `hiddenFolders` preferences are repathed the same way (a
  rename does that too). No event; the client refetches the folder list.
- Sharp edges: as `mail.renameFolder`, the database work runs after a good RENAME and is retried on a
  conflict with the engine's folder sync. A move is undone by moving the folder back to its old parent.

## mail.emptyFolder

`POST /api/mail/folders/empty`, session.

- Body: `{ "accountId": string, "path": string }`.
- 202 `{ "ok": true, "started": true }`, before the work.
- 400 `accountId and path required`, `Invalid folder path`. 404 `Account not found`.
  409 `This folder is already being emptied` (same account and path in flight).
- Effects, in the background: IMAP delete of every uid in the folder, in chunks of 500 by uid with one
  retry per chunk (I2 applies to each chunk); then the rows of the folder up to the highest uid the
  database held before the IMAP pass are deleted (a mail that arrives and is synced meanwhile keeps its
  row; old: every row) and the counts are recomputed from what is left (usually 0); `folder_emptied { accountId, folder, ok: true }` and `sync_complete { accountId }`. On failure the
  rows are left (the next sync reconciles) and `folder_emptied { ..., ok: false }`. The front reloads the
  list, counts and folders on `folder_emptied` (`frontend/src/hooks/useWebSocket.js` l. 288-300).
- Sharp edges: no Message-ID check (whole folder by design). Not limited to Trash or Spam on the server
  side; the front only offers it there.
- Source: `mail.js` l. 1357-1392; `imapManager.js` l. 7463-7520.

## mail.setCategory

`PATCH /api/mail/messages/:id/category`, session. The category menu of a message.

- Params: `id` UUID. Body: `{ "category": "primary" | "newsletter" | "promotion" | "automated" | "social" }`.
- 200 `{ "ok": true, "category": string }`.
- 400 `Invalid message id`, `Invalid category`. 404 `Message not found`.
- Effect: `MailEngine.setCategory(userId, [id], category)`: `messages.category` set, a chosen `primary`
  stored as `primary`, not NULL, so a resync or Recategorize never changes it. Database only, no IMAP
  keyword (so also in the shadow run). The engine skips a message of another user: it changed nothing,
  `404 Message not found`. As in the old backend, a row marked deleted can still be set.
- The front changes the row at once and rolls it back on an error.
- Source: `mail.js` l. 2570-2599.

## mail.pinMessage

`PATCH /api/mail/messages/:id/pin`, session. Pin or unpin a message (the pin icon of the list row, the
"Épingler" menu entry). New: the old backend had no such route.

- Params: `id` UUID. Body: `{ "pinned": boolean }`.
- 200 `{ "ok": true, "pinned": boolean }`.
- 400 `Invalid message id`, `pinned must be a boolean`. 404 `Message not found`: the message is not the
  user's, or the sync deleted it (the row is `is_deleted`).
- Effect: a row of `message_pins` for that one message. Plimail's own state, never an IMAP flag: nothing is sent to
  the server, and another mail client sees nothing. The migration `0069_message_pins` adds the table
  (the old backend's tables keep their shape and it ignores the new one). A move carries the pin with the row; when a sync
  already created the row at the new UID, the pin is merged in (pinned if either was).
- Reads: `is_pinned` is on every row of `mail.listMessages` (flat and threaded; a threaded row is the
  thread's newest message, so it is that message's pin), `mail.getThread`, `mail.getMessage`,
  `mail.resolveMessage` and the sync rows. The server does **not** sort pinned messages first; the list order
  is the one asked (`sort`, `dir`, `starredFirst`), and the web only draws the pin.
- The front changes the row at once and rolls it back on an error.

## mail.muteThread

`PATCH /api/mail/threads/:threadId/mute`, session. Mute or unmute a conversation. New.

- Params: `threadId` the thread key (`thread_key`: the `thread_id` of the rows, or the row's own `id` when it
  has none; 1 to 998 characters). Body: `{ "muted": boolean }`.
- 200 `{ "ok": true, "muted": boolean }`. Muting an already muted thread, or unmuting one that is not, is a 200
  that changes nothing.
- 400 `Invalid thread id`, `muted must be a boolean`. 404 `Thread not found`: the user has no live message of
  that thread. Exception: unmuting a thread already listed in the user's `mutedThreads` works even when its
  mail is gone, so the entry can always be removed. 409 `Too many muted threads`: the list holds 1000 entries,
  the cap of `mutedThreads` in the preferences.
- **One source of truth.** A mute is an entry `{ id: threadKey, subject }` of `users.preferences.mutedThreads`,
  the list Réglages > Notifications shows and edits (`auth.getPreferences`, `auth.updatePreferences`). The
  subject is the opener's (the oldest live message of the thread), cut to 200 characters. A thread muted from
  the mail appears in that list, and one muted there is muted here. There is no second store.
- **It really silences.** The rules of the push notifier and of the WebSocket alert (`new_messages`
  `alertMessages` / `alertCount`) read that same list, matching the message's thread key: a new mail of a
  muted thread gets no push and no toast or sound; the list still refreshes (`messages` and `count` flow).
  No other preference of the user is touched.
- Concurrency: the user row is locked for the read-modify-write, so two mutes, or a mute and a preferences
  save, do not overwrite each other.
- Reads: `is_muted` is on every row of the list (flat and threaded), the thread, the message, resolve and the
  sync rows: true when the row's thread key is in `mutedThreads`. All the messages of a muted thread read
  `true`.

## mail.unsubscribe

`POST /api/mail/messages/:id/unsubscribe`, session.

- Params: `id` UUID. Query `manual=1` (optional): no one-click request. No body.
- 200 `{ "ok": true, "type": "one-click" }`, or `{ "ok": true, "type": "url" | "mailto", "url": string | null,
  "mailto": string | null, "oneClickFailed"?: true }`.
- 400 `Invalid message id`, `No unsubscribe header`, `Invalid unsubscribe URL`,
  `Unsubscribe URL not allowed`. 404 `Message not found` (also a deleted row).
- 429 `Too many unsubscribe requests, try again in a minute` with `Retry-After` (seconds): more than 20 a
  minute per user, checked before the message lookup.
- One-click (RFC 8058): only on this call, when `List-Unsubscribe-Post` says `List-Unsubscribe=One-Click`, there is
  an `https` link, the receiving server did not report a failed DKIM or DMARC (`sender_failed`; unknown is
  allowed), and a `DKIM-Signature` of the mail names both headers in `h=` (read from the mail server at the click;
  Plimail does not verify the signature itself). One POST of `List-Unsubscribe=One-Click`: public addresses only,
  the socket pinned to the checked one, no redirect followed, no cookie or referrer, 10 s in all, a link of 2000
  characters at most, the body of the answer never read. Only 2xx is `one-click`.
- Anything else gives the `https` link (`url`) or the `mailto`, for the person to use. `oneClickFailed` says the
  POST was due and did not work. A link to a private address is never POSTed to nor given: the `mailto` alone, or
  400 when there is none.
- State (`unsubscribe_state` of the message): `done` on a 2xx; `failed`, `page` or `mail` otherwise, when there is
  something to give. `unsubscribed_at` is set with `done` only. `done` is never replaced.
- Rows written before the state existed carry `unsubscribed_at` alone, whatever had happened: the reads give them
  `unsubscribed_at: null` and `unsubscribe_state: "unknown"`.
- With `SMTP_DISABLED` the server makes no POST at all. The `mailto` is never sent by the server in any mode.
- Sharp edge: `type` is `mailto` even when neither a link nor a mailto was found (both null).

The two routes also keep what was done per account and sender, for the Newsletters page
(specs/api/mail-read.md#mailnewsletters).

## mail.unsubscribeDone

`POST /api/mail/messages/:id/unsubscribe/done`, session. « C'est fait »: the person says they finished it.

- Params: `id` UUID. No body.
- 200 `{ "ok": true }`: `unsubscribe_state = 'done'`, `unsubscribed_at` set. No request to anybody.
- 400 `Invalid message id`. 404 `Message not found`. 429 as `mail.unsubscribe` (same budget).

## mail.syncNow

`POST /api/mail/sync`, session.

- Body: `{ "accountId"?: UUID }` (all the user's accounts when absent).
- 200 `{ "ok": true }` at once; the sync runs in the background and reports over WebSocket.
- 400 `Invalid account id`. 404 `Account not found`.
- 429 `Too many sync requests, try again in a minute` with `Retry-After`: more than 20 a minute per user,
  checked after the body and before the account lookup. New (the old backend queued every call).
- Source: `mail.js` l. 1139-1152.

## mail.syncFolders

`POST /api/mail/sync-folders`, session. Re-reads the folder list (LIST).

- Body: `{ "accountId"?: UUID }`.
- 200 `{ "ok": true }` at once; `folders_synced` follows.
- 400 `Invalid account id`. 404 `Account not found`.
- 429 `Too many sync requests, try again in a minute` with `Retry-After`: more than 10 a minute per user.
  New.
- Source: `mail.js` l. 1154-1168.

## mail.syncFolder

`POST /api/mail/sync-folder`, session. Syncs one folder on demand (opened with no local mail).

- Body: `{ "accountId": UUID, "folder": string }`.
- 200 `{ "ok": true }` at once; `sync_complete` follows.
- 400 `accountId and folder required`, `Invalid account id`, `Invalid folder name`. 404 `Account not found`.
- 429 `Too many sync requests, try again in a minute` with `Retry-After`: more than 60 a minute per user
  (the front also calls it by itself when a folder opens empty, so the budget is wider). New.
- Source: `mail.js` l. 1170-1185.

## Not in this file

- `POST /api/mail/send/reaction` (sending a reaction is a send) and `GET /api/mail/messages/:id/reactions`
  (read): see the send and read specs. Reactions are stored on the message row (`reaction_parts`,
  `reaction_emoji`) and carried by relocation (I7).
- `POST /api/mail/messages/:id/receipt` (read receipts, `backend/src/routes/readReceipt.js`): send spec.
- `GET /api/mail/category-counts`: read spec.

## Known differences

Found by the route-by-route audit (#25). The front does not depend on any of them unless said.

- **I6 move guard: missing (open).** The reconciler of the new engine has no hold on uids being moved.
  `MailEngine` needs a guard/release pair (or `relocate` must notice a source row deleted under it and sync
  the destination). Engine side, to agree with the engine owner.
- **markAllRead IMAP pass: closed, except an empty folder.** The route calls `MailEngine.markAllRead` with the
  uid ceiling of the rows it marked (old pass: `UNSEEN` up to the ceiling, with retries). A folder empty in
  the database gets no IMAP pass, where the old one marked everything unseen on the server.
- **I1/I9 without Message-ID: refused.** A message with no Message-ID on either side is never deleted,
  moved, archived or marked spam (`apps/api/src/mail/engine.ts`): the engine checks identity by Message-ID
  only. The old date + sender + subject fallback is not carried; the front restores the message and shows
  its failure toast.
- **Which 400 wins.** Bodies are checked against the contract first, so an empty string or a value of the
  wrong type can get the "invalid" message where the old route said "required" (or the reverse), and the
  key order decides between two bad fields. A numeric snooze `until` is refused. `createFolder` refuses an
  empty `parentPath` (old: ignored). A falsy `accountId` on the sync routes is a 400 (old: all accounts;
  the front sends `{}`).
- **Deleted rows: 404 (intended).** The old `delete`, `spam`, `ham`, `snooze`, `PATCH snooze` and
  `unsnooze` looked the message up without the `is_deleted` filter (`backend/src/services/ownership.js`
  l. 47-55, `mail.js` l. 2182, 2341, 2451, 2520, 2674), so they still acted on a row an inbox rule had
  expunged; `copy` and `unsubscribe` already answered 404 (`live: true`, `mail.js` l. 1877-1881,
  2606-2609). The new backend answers 404 on all of them: the front never shows such a row (it is out
  of every list), and moving a message flagged `\Deleted` to Trash, Spam or Snoozed would only carry a
  message the server is about to expunge.
- **Errors.** spam/ham 502 send fixed details, not the raw IMAP message; the bulk routes answer
  `500 Internal server error` instead of their own `Failed to ...` sentence.
- **Unsnooze** of a message the destination sync already filed keeps the Snoozed row's id (the synced row
  goes); a record whose message is gone is not counted in `restored`. **bulkArchive** skips a message
  already in the archive folder (old: "moved" onto itself and reported archived).
- **Manual sync routes** answer 200 for a disabled account of the user without syncing it, and send their
  completion events (`sync_complete`, `folders_synced`) whatever the engine found, as the old manager did.
