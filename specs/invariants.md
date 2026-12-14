# Invariants

Rules the new backend must never break. Each one has an id (`INV-NN`) that tests cite in their name,
for example `it('INV-01: refuses to expunge a uid that holds another message', ...)`. Ids are stable:
a retired invariant keeps its number and is marked retired, a new one takes the next number.

For each invariant: the rule, why it exists (the incident, issue or test of the old repository that
justifies it), and how to test it. "Unit" means a `*.test.ts` next to the code; "lab" means a test in
`test/` against the local Dovecot, Toxiproxy and Postgres of `lab/`, run at the validation gates.

Sources are the old repository: `the old repository notes` (sharp edges),
`backend/src/services/imapManager.js`, `messageParser.js`, `emailSanitizer.js`, `folderStatus.js` and
their tests, plus this repository's `the engineering rules`. The engine's own behaviour spec, `packages/imap/SPEC.md`, describes how;
this file states what must hold, and the engine spec should cite these ids. Issue numbers (`#454`) are issues of the old
repository.

## Summary

| Id     | Rule                                                                    | Owner             |
| ------ | ----------------------------------------------------------------------- | ----------------- |
| INV-01 | Expunge only the message the row describes (UID and Message-ID)         | imap              |
| INV-02 | Move only the message the row describes (UID and Message-ID)            | imap              |
| INV-03 | One destructive action per message at a time; a replay is harmless      | api               |
| INV-04 | A UID being moved is never reconciled away                              | imap              |
| INV-05 | Reconcile never trusts an empty or short UID list                       | imap              |
| INV-06 | A UIDVALIDITY change voids every cached UID of the folder               | imap              |
| INV-07 | Equal counts prove nothing: UID sets are re-checked periodically        | imap              |
| INV-08 | The CONDSTORE watermark only advances after a complete scan             | imap              |
| INV-09 | IDLE really runs on IDLE-capable accounts, and a health check says so   | imap              |
| INV-10 | A deaf or hung connection is detected and replaced                      | imap              |
| INV-11 | An account in error is visible: log, database, `account_error`          | imap + api        |
| INV-12 | Health is per account and asserts the sync, not just the process        | api               |
| INV-13 | Headers and bodies are decoded with their declared charset; 8-bit bytes | mime              |
| INV-14 | Text stored in Postgres has no NUL and capped header fields             | mime              |
| INV-15 | Duplicates collapse by Message-ID within one account only               | api               |
| INV-16 | Threading follows References first; subject fallback needs evidence     | imap              |
| INV-17 | Connections per host stay within budget                                 | imap              |
| INV-18 | Every network wait has a timeout; a timed-out connection is closed      | imap              |
| INV-19 | A local flag change is never silently reverted by sync                  | imap              |
| INV-20 | HTML is sanitized before it is stored, with an allowlist                | mime              |
| INV-21 | Error listeners on long-lived emitters are never removed                | core + imap + api |
| INV-22 | No live mail on a socket without a valid, unlocked session              | api               |
| INV-23 | New-mail alerts only for new unread mail, never for backfill            | imap + api        |
| INV-24 | Every id of a request is resolved from rows of the session's user       | api               |

## INV-01

**Expunge only the message the row describes.** Before a permanent delete (`EXPUNGE` / `UID EXPUNGE`,
Trash and Drafts deletes, folder-level deletes of rows), the engine fetches the envelope at the UID,
under the same mailbox lock as the expunge, and acts only when the server copy is the row's message:

- if the row or the server copy has a Message-ID (`<>` and blanks count as none), both must have the
  same one;
- if neither has one, the server copy's INTERNALDATE must equal the row's date, its first From address
  the row's sender (case-insensitive), and its decoded subject the row's subject when the envelope has
  one; and no **other** message in the folder (searched within a few days around that date) may match
  the row as well, because then the engine cannot tell which one the row means;
- an unsolicited FETCH without envelope (a flag change) never stands for the copy;
- nothing at the UID any more counts as done (that is where a delete would have left it);
- a mismatch deletes nothing: the API drops the stale row, triggers a sync of the folder, emits
  `folder_updated` and answers `409 { "error": "This message changed on the server and was not deleted. Refresh and try again." }`.
  Bulk deletes return the refused ids as `mismatched` and delete the rest.

Known limit (accepted): Message-IDs are not unique, so two copies with the same Message-ID in one
folder can be taken for each other.

**Why.** IMAP expunge is permanent (`the old repository notes`). A UID names a place in a folder; a row read
from a stale cache or looked up in the wrong account would otherwise expunge whatever sits there.
Tests: `backend/src/routes/mail.delete.test.js:259` (stale Trash UID), `:305`, `:324` (row without
Message-ID whose UID now holds one that has one), `:371-388` (Drafts),
`backend/src/routes/draft.test.js:402-487` (draft replace passes `expectMessageId`).
Code: `imapManager.js:2490-2539` (`isRowsMessage`, `hasOtherMatch`), `:7589-7620`
(`permanentDeleteMessage`), `:7830-7870` (`bulkPermanentDelete`), `routes/mail.js:2325-2337`.

**Test.** Unit: the identity check as a pure function (same Message-ID, different Message-ID, one side
without, neither side with and matching date, sender and subject, a twin present). Lab: seed a Trash
message, delete it from a second client and append another message so a reused or stale UID points at
a different message; `remove()` with the old ref must leave the folder unchanged and report the
mismatch.

## INV-02

**Move only the message the row describes.** `MailEngine.move()` checks the server copy at the UID
like INV-01 before `UID MOVE` (or `COPY` + delete), under the same lock, and refuses a mismatch. The
move result gives the new UID (`COPYUID` with UIDPLUS; without it, the new UID is found by matching the
arrivals above the destination's old UIDNEXT, or `null`, in which case the row is dropped and the
destination synced rather than keeping its source UID).

**Why.** `the engineering rules` ("Move and delete check the UID and the Message-ID before acting") and the
`MailEngine.move` doc comment. The old backend checked only expunges: a stale move moved whatever held
the UID, which is silent data misplacement and, followed by a Trash purge, data loss. Old move code:
`imapManager.js:2624-2653` (`moveOneUid`, no identity check); without UIDPLUS:
`backend/src/routes/mail.delete.test.js:245`.

**Test.** Lab: same setup as INV-01 with a move to Archive; the message at the reused UID stays in
place. Lab: Dovecot with UIDPLUS disabled (or a mocked capability set), move returns the right new UID
or `null`, never the source UID.

## INV-03

**One destructive action per message at a time, and a replay is harmless.** A second delete of the
same message while the first is in flight is refused; a repeated delete of a message already moved to
Trash does not expunge it from Trash (the moved row takes a new id, so the old id no longer resolves);
a failed move releases the guard so a retry works. Emptying a folder runs once per `(account, folder)`
at a time (`409 { "error": "This folder is already being emptied" }`).

**Why.** Double clicks and client retries replayed deletes against rotated UIDs. Tests:
`backend/src/routes/mail.delete.test.js:225` (repeated DELETE), `:390` (without UIDPLUS), `:399`
(in-flight refusal), `:421` (guard released on failure); `routes/mail.js:1369-1371` (empty).

**Test.** Unit (API with a fake engine): two concurrent deletes of one id, the second gets the refusal
and the engine sees one call; replay after success hits 404 or the Trash row, never an expunge.

## INV-04

**A UID being moved is never reconciled away.** While a move holds a `(account, folder, uid)`, the
delete reconciliation skips it. Holds are counted, so two operations on the same UID (a bulk move and
an inbox rule) both have to release it.

**Why.** Reconcile compares server UID sets with rows; mid-move, the source UID disappears from the
server before the row is updated, and reconcile deleted the row, losing the user's state (read, star,
snooze) and making the message vanish until the destination synced. Code: `imapManager.js:8266-8284`
(`_guardMoveUid`, ref-counted); used by `routes/mail.ownership.test.js`, `routes/mail.spam.test.js`,
`services/inboxRules.test.js`.

**Test.** Unit: guard twice, release once, the UID is still guarded. Lab: Toxiproxy latency on a bulk
move while reconcile runs; no row of the moved set is deleted by reconcile.

**New backend (I6).** `MailEngine.guardMove(refs): MoveGuard` (contract, `{ release() }`, idempotent). Until
release, a sync deletes none of the rows of `refs` and inserts none for the UIDs `move` gives them in the
destination. The API takes it before `move` and releases it in a `finally` after the row update, through
`MailOps.guarded` (`apps/api/src/mail/engine.ts`), for bulk move, archive, Trash moves, spam and ham, snooze
and unsnooze. `remove` is not guarded. A guard never released expires after 10 minutes. `relocate` still
handles "a sync already placed this UID" for the window where the destination UID is not yet known.
Tests: `apps/api/src/mail/mail.test.ts` (`MailOps.guarded`), `apps/api/test/mail.pg.test.ts` (I6).

## INV-05

**Reconcile never trusts an empty or short UID list.** Rows are deleted as "expunged elsewhere" only
for a folder whose `UID SEARCH ALL` returned an array whose length equals the `EXISTS` the server gave
at SELECT. A failed or non-array search, or a length mismatch, skips the folder (logged). Only folders
the server still lists are reconciled. Rows inserted or re-synced after the snapshot started are never
orphans.

**Why.** #472 (Strato, Dovecot): deleting one message in a 15-message INBOX logged "removing 15
server-deleted messages"; backfill restored them and the next reconcile purged them again, a ten-minute
loop the user saw as the mailbox flashing empty. Test:
`backend/src/services/imapManager.test.js:5847` ("reconcileDeletes, SEARCH result vs
mailbox.exists"). Code: `imapManager.js:8293-8401`.

**Test.** Unit: reconcile with a fake client whose search returns `[]`, `false`, `undefined`, or fewer
UIDs than `exists`: no row deleted. Unit: a row with `synced_at` after the start is kept. Lab: a folder
emptied by another client is reconciled to empty (the check does not block the real case).

## INV-06

**A UIDVALIDITY change voids every cached UID of the folder.** When the folder's UIDVALIDITY differs
from the stored one: delete the folder's rows, clear its CONDSTORE watermark, store the new
UIDVALIDITY, and re-backfill the folder through the per-host background budget (INV-17). The check runs
before the "empty mailbox" shortcut, so an empty rebuilt mailbox cannot keep old UIDs under the new
epoch. A UIDVALIDITY change forces the full sync path even if the modseqs happen to match.

**Why.** RFC 3501: UIDs are only meaningful within one UIDVALIDITY. Provider-side mailbox rebuilds
reset it, sometimes for many folders at once (hence the budget). Tests:
`backend/src/services/imapManager.test.js:1113` (full sync on change), `:5492` (every cached identity
void). Code: `imapManager.js:4676-4728`.

**Test.** Lab: delete and recreate a Dovecot mailbox (new UIDVALIDITY) with different messages at the
same UIDs; after a sync the rows match the new content, none of the old rows remain, and a move or
delete with an old ref is refused (INV-01, INV-02).

## INV-07

**Equal counts prove nothing.** A folder is re-synced when any of its `STATUS` values differ from the
last verified ones (UIDVALIDITY, UIDNEXT, MESSAGES vs cached total, UNSEEN vs cached unread,
HIGHESTMODSEQ), when it was never verified, **and in any case every 15 minutes**, which re-checks the
UID membership. Counts served to the frontend come from the server's `STATUS`, with "known" and
"stale" markers; counts derived from our own rows are a cache, never a proof.

**Why.** `the old repository notes`: "reading them as reassurance has already hidden missing mail". UIDNEXT
cannot see expunges or flag changes, and the same number of messages can be a different set. `the engineering rules`:
"Equal counts prove nothing. Sync re-checks UID sets periodically." Tests:
`backend/src/services/folderStatus.test.js:47-54`; script `backend/scripts/verify-count-integrity.mjs`.
Code: `folderStatus.js:32-41`.

**Test.** Unit: `needsSync(row, status, now)` with equal everything and `now` at 14:59 and 15:00 after
the last check. Lab: with sync running, delete one message and append another from a second client
(count unchanged, UIDNEXT changed); then, with a raw `STORE` that changes nothing visible, make the
sets differ with equal counts and UIDNEXT; within 15 minutes (shortened in the test config) the rows
equal the server's UID set.

## INV-08

**The CONDSTORE watermark only advances after a complete scan.** The stored HIGHESTMODSEQ is updated to
the value read at SELECT only when the flag scan finished (not cut by its timeout, not aborted by a
stale sequence range), never on a UIDVALIDITY change, and never trusted for a folder whose local cache
is incomplete (a non-empty server folder with no local UID takes the full path). Modseqs are kept as
strings or bigints, never JS numbers.

**Why.** Advancing past an incomplete scan drops flag changes forever; the delta path cannot insert
missing rows, so trusting a watermark over an incomplete cache strands messages. Test:
`backend/src/services/imapManager.test.js:1064` (`planModseqSync`). Code: `imapManager.js:4676-4681`,
`:5117-5130`, constant `FLAG_SCAN_TIMEOUT_MS = 20000` (`:428`).

**Test.** Unit: the plan function (unchanged, delta, full) for every combination of stored and server
modseq, empty cache, UIDVALIDITY change. Lab: Toxiproxy latency that makes the flag scan time out; the
watermark stays, and the next sync applies the flag changes.

## INV-09

**IDLE really runs** on every account whose provider supports it and that holds a persistent
connection. The client's "start IDLE after this much quiet" delay must stay well below the shortest
sync interval (old values: 3 s vs 15 s), and the maximum IDLE duration is re-issued before providers
drop it (25 min default, shorter per provider profile). A health check, every 90 s, records whether the
connection is idling and logs a warning when an IDLE-capable, non-poll-only account was seen not
idling 3 checks in a row (once, not every cycle). Poll-only accounts (over the per-host persistent
budget, INV-17) are exempt and must be reported as such. Logs name new-mail notifications after the
IMAP response (`EXISTS`), not "IDLE", since `EXISTS` also arrives when polling.

**Why.** `the old repository notes` and `imapManager.js:2029-2037`: the client library's default arming delay
was 15 s, exactly the fastest sync interval, so each tick cleared the timer about 100 ms before it
fired; IDLE never started on any account for months, mail still arrived by polling, and the only
symptom was Zoho dropping non-IDLE sessions after about 295 s (endless reconnects). Tests:
`backend/src/services/imapManager.test.js:313-352` (delay below the minimum interval, delay set
whenever IDLE is enabled). Health check: `imapManager.js:533-536,2860-2884` (no test in the old repo).
`the engineering rules`: "IDLE must really run on accounts that support it; a health check asserts it."

**Test.** Unit: client config (delay < minimum interval, set when IDLE is on). Lab: connect an account
to Dovecot with the shortest sync interval, wait two intervals, `health(accountId).idling` is true;
append a message from a second client and observe the `new_messages` event within a few seconds,
well under the sync interval. Lab: a Dovecot without IDLE: the health check reports polling, and the
warning is logged once.

## INV-10

**A deaf or hung connection is detected and replaced.** A connection can keep answering commands but
stop reporting new mail, or hang on a half-open socket. Periodically (old: every 3 min) a fresh
connection asks the server for UIDs above the highest synced one; if there are any, the persistent
connection missed mail and is force-reconnected. A sync tick running longer than 30 s is treated as
hung when probed; a sync has a wall-clock limit (55 s). A connected account without a successful sync
for 5 minutes is logged. A failed connection is force-closed: `LOGOUT` is a queued command and cannot
rescue a hung transport.

**Why.** Observed delays of about 60 minutes on deaf IDLE connections (`imapManager.js:538-545`);
`the old repository notes`. Tests: `backend/src/services/imapManager.test.js:3527` (staleness probe
recovery), `:3816` (Gmail membership check, #418), `:5716` (probe discipline, #474).

**Test.** Lab: Toxiproxy `timeout` or `limit_data` toxic on the IDLE connection only; append a message
from a second client; it shows up within the probe interval (shortened) and the log shows the forced
reconnect.

## INV-11

**An account in error is visible.** Every path that gives up on an account (connect, reconnect,
persistent tick, poll-only tick) goes through one recorder that:

1. classifies the failure into a code (`ms_imap_disabled_personal`, `ms_imap_disabled_work`,
   `oauth_reauth`, `oauth_app_config`, `auth_failed`, `connection`);
2. writes `email_accounts.sync_error` (raw text) and `sync_error_code`;
3. then emits `account_error { accountId, error, code }` (only after the write succeeded);
4. logs it.

It does not repeat an unchanged `(code, text)`. A recoverable connection refusal is reported from the
second consecutive failure; authentication and configuration failures at once. A success (sync, not
just login) clears the error in the database and emits `account_connected`, only on an error to clear
transition or on the first success of a session (a persistent connection, or poll-only mode). A connect,
a reconnect or entering poll-only emits nothing by itself, so after a restart (the shown error is kept in
memory, the stored one in the database) a session whose ticks fail never clears the stored error. Refusals back off (INV-17) instead of retrying every tick.

**Why.** `the engineering rules`: "an account that stops syncing must show up in logs, health checks and an
`account_error` event". Before the single recorder only the cold connect path recorded errors, so of
two accounts on the same dead host only one showed it (`imapManager.js:3772-3780`). The streak of 2:
measured on a provider refusing about every six minutes, 104 of 104 refusals recovered (median 45 s),
and reporting each painted the account red 10 to 15 % of the time (`imapManager.js:202-213`). Tests:
`backend/src/services/imapManager.test.js:3102` (codes), `:3237` (record and clear).

**Test.** Unit: the recorder with a fake store and bus: one refusal (nothing), two (event), same error
again (nothing), auth failure (immediate), success (cleared + `account_connected`), failed database
write (no event). Lab: wrong password on a Dovecot account: `account_error` with `auth_failed`, row
updated, log line; fix the password and reconnect: `account_connected`, row cleared. Lab: Toxiproxy
down for 2 minutes: one `account_error` with `connection`, cleared when it comes back.

## INV-12

**Health is per account and asserts the sync.** The old `GET /api/health` only answered
`{ "status": "ok" }`. The new health check exposes, per account, `connected`, `idling` (INV-09), the
mode (persistent or poll-only), `lastSyncAt` and `lastError`, and fails (non-200 or a `degraded`
status, to be decided in the API spec) when an enabled account has no successful sync for longer than
a threshold, or an IDLE-capable persistent account is not idling.

**Why.** `the old repository notes`: "Prefer a loud failure, a warning in the log, or a health check that
asserts the invariant, over something that limps." The G3 shadow gate (`the V1 plan`) needs "IDLE
active" to be observable. Code: `backend/src/index.js:219`, `imapManager.js:2840-2884`.

**Test.** Unit: health aggregation from fake `AccountHealth` values. Lab: stop Dovecot (Toxiproxy
down): health turns degraded within the threshold; restore: healthy again.

## INV-13

**Decode what the message says, not what is convenient.**

- RFC 2047 encoded-words are decoded with the charset they declare (ISO-8859-1, windows-1252,
  ISO-8859-15, KOI8-R, Shift_JIS, ...), including a language tag (`=?utf-8*en?Q?...?=`). Adjacent
  encoded-words separated only by whitespace are joined.
- An unknown or bogus charset label (`x-unknown`, `unknown-8bit`, typos) falls back to: UTF-8, and
  windows-1252 only if UTF-8 produced U+FFFD.
- Raw 8-bit bytes in headers are decoded **per header line** with the same UTF-8 then windows-1252
  rule, so one sender's latin1 display name does not turn a correct UTF-8 subject into mojibake.
- Body parts are decoded with their transfer encoding (base64, quoted-printable) and the part's
  charset; `us-ascii` and a missing charset are read as UTF-8; decoding never throws.

**Why.** #454: a Finnish subject in ISO-8859-1 came back as a row of replacement characters, once
through encoded-words decoded as UTF-8, once through raw 8-bit header bytes decoded as UTF-8 before
encoded-word decoding. `the old repository notes`, `the engineering rules`. Tests:
`backend/src/services/messageParser.headers.test.js:230` (encoded-word charsets), `:270` (raw 8-bit
header bytes). Code: `messageParser.js:271-395`.

**Test.** Unit (mime): a corpus of headers and bodies with each charset, bogus labels, raw latin1
bytes next to a UTF-8 subject in the same block, QP soft line breaks; expected strings exact. Lab: the
seeded `.eml` corpus round-trips through sync with the same subjects and senders as the fixtures.

## INV-14

**Text stored in Postgres is storable.** NUL bytes are removed from every string before it is written
(PostgreSQL's text type rejects them). Header-derived fields (subject, names, addresses, Message-ID)
are cut to 500 characters without splitting a surrogate pair.

**Why.** Some mails contain NUL bytes, and one over-long header made the insert fail, so the message
was never imported and every backfill pass retried it (#584). Tests:
`backend/src/services/messageParser.fieldLength.test.js`. Code: `messageParser.js:800-807`,
`imapManager.js:1702-1706` (`sanitizeStr`).

**Test.** Unit: a subject of 10 000 characters ending in an emoji, a name with `\0`. Lab: append such a
message, sync, the row exists.

## INV-15

**Duplicates collapse by Message-ID within one account only.** In threads, conversation lists and
counts, rows of the same account with the same Message-ID (Gmail "All Mail", the Sent copy of a
message also in INBOX) are shown once, preferring the INBOX copy. The same Message-ID in two different
accounts (one mail delivered to two connected accounts) is two items, both visible.

A thread is keyed by its thread key alone, across the accounts of the scope: the threaded list, the
thread route and `message_count` put the copies of every account in one conversation, each copy listed
(the Thunderbird model the old backend chose). This is kept on purpose: grouping by (account, thread
key) would change the meaning of `thread_id`, which the frontend matches across routes
(specs/api/mail-read.md#maillistmessages).

**Why.** #476: a dedup key on the bare Message-ID dropped one account's copy, which vanished from the
conversation and the grouped list and was not reachable anywhere in the UI. Tests:
`backend/src/services/messageService.test.js:213,231`, `backend/src/routes/mail.threadAccountScope.test.js:32`.
Code: `routes/mail.js:305-344`, `services/messageService.js:177-180`.

**Test.** Unit (SQL against the lab Postgres): rows for account A in INBOX and All Mail with one
Message-ID, and one row in account B with the same Message-ID; the thread returns two items (A's INBOX
copy and B's).

## INV-16

**Threading follows References first; the subject fallback needs evidence.**

1. With References or In-Reply-To: the thread of the root (first Reference) if known, else of the
   newest ancestor present, else the root's Message-ID as a provisional thread id (the root adopts it
   when it arrives, so threads converge). Never the subject fallback when a header chain exists.
2. Without them: join an earlier message with the same normalized subject (reply and forward prefixes
   in several languages removed), within 90 days, among at most 200 candidates, oldest first, only if
   the two share a correspondent (one wrote to the other's sender); a message from the **same** sender
   joins only if its subject has a reply or forward prefix. Bulk mail and no-reply senders never use
   the fallback, except a message addressed to that sender.
3. Otherwise a new thread (its own Message-ID). Failing to merge is the safe direction.
4. A row that was its own root is healed when a later sync computes a real root (#378).

**Why.** #468: unrelated notifications with the same subject ("Security alert") were merged. #649: a
shop's receipts or sign-in alerts from one address with one subject collected every message for months
in one thread. Tests: `backend/src/services/imapManager.test.js:3984` (#468), `:4206`, `:4380` (#649),
`backend/src/services/imapManager.threadSplit.postgres.test.js`. Code: `imapManager.js:1762-1857`,
`:4867-4877` (#378).

**Test.** Unit: thread id computation over an in-memory candidate set (header chain, provisional
root, shared correspondent, same sender with and without prefix, bulk, no-reply, older than 90 days).

## INV-17

**Connections per host stay within budget.** Old values, to keep unless measured otherwise:

| Budget                                                                       | Value                                                                           | Scope                                                                           |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Concurrent connection handshakes                                             | 3                                                                               | per host, released once connected                                               |
| Background connections (backfill, snippet indexing, UIDVALIDITY re-backfill) | 2                                                                               | per host, shared by every account on it                                         |
| Command pool                                                                 | 4                                                                               | per account; a full pool queues, it never opens extra sockets                   |
| Persistent (IDLE) connections                                                | `IMAP_MAX_PERSISTENT_PER_HOST` (unset: unlimited) or the provider profile's cap | per host; accounts beyond it, in a stable order (created_at, id), run poll-only |
| Refusal cooldown                                                             | 30 s doubling to 15 min                                                         | per account, cleared by a successful sync, not by a login                       |
| Authentication failure cooldown                                              | 5 min doubling to 6 h                                                           | per account                                                                     |

**Why.** Dovecot's default `mail_max_userip_connections` is 10; startup and backfill bursts stampeded
Gmail into "Connection not available" (#384); opening extra sockets when the pool was full made storms
worse (#474); a provider that accepts every login and then starves the session kept the cooldown at
"refusal #1" forever when a login cleared it (#474). Tests: `backend/src/services/imapManager.test.js:936`
(`persistentEligible`), `:981` (`connectCooldownMs`), `:5065` (Yahoo session budget, #474),
`backend/src/services/imapPool.test.js:72` (no fan-out on a stalled pool). Code:
`imapManager.js:64-72,192-200,215-220,280-281,330-350,1670-1677`.

**Test.** Unit: keyed semaphore, cooldown ladder, eligibility order. Lab: Dovecot with
`mail_max_userip_connections = 6` and five accounts on it; start all, backfill all; Dovecot never
refuses for the connection limit, and at most 2 background connections are open at any time (count
with `doveadm who`).

## INV-18

**Every network wait has a timeout; a timed-out connection is closed.** The IMAP client library has
no per-command timeout, so the engine sets its own (old values): a pooled connection silent for 45 s
while waiting on a reply is closed; waiting for a pooled connection gives up after 35 s, below the 40 s
body route deadline, so the user gets "account busy" rather than a hang; connect 30 s; token refresh
and host resolution 15 s; folder list sync 20 s; staleness probe 25 s; sync 55 s wall clock; STATUS
times out and the connection is closed, never reused with a command in flight. A long FETCH that keeps
receiving data is not cut (the timeout measures silence).

**Why.** The `commandTimeout` option the old code passed was ignored by the library, so a stalled
command held its slot for the 5-minute socket timeout; with a pool of one (Yahoo) every operation on
the account failed as busy for that long (`imapManager.js:1686-1700`). Tests:
`backend/src/services/imapPoolStall.test.js:158,186`. Code: `imapManager.js:1686-1700,2050`,
`folderStatus.js:43-60`, `routes/mail.js:448`.

**Test.** Lab: Toxiproxy `timeout` toxic on a pooled connection during a body fetch; the request
answers within 40 s with the busy error, the connection is closed, and the next request gets a fresh
one.

## INV-19

**A local flag change is never silently reverted by sync.** A read or star change is written to the
database with a change timestamp and pushed to IMAP. For 30 s the local value wins over what a sync
reads from the server. If the push fails, it is queued and retried every 15 s (below the 30 s window),
up to 40 attempts (about 10 minutes connected), then dropped with an honest revert to the server's
value and a log line.

**Why.** A concurrent sync fetch saw the old IMAP flag and undid the user's click; a failed push on a
deaf pool connection was later reverted by the flag pull. Code: `imapManager.js:556-566`,
`routes/mail.js:1074-1078`, `imapManager.js:3236-3250`.

**Test.** Unit: the flag reconciliation decision (local change younger than 30 s wins; older loses).
Lab: Toxiproxy cuts the pool while marking read; the flag reaches Dovecot after the proxy comes back.

## INV-20

**HTML is sanitized before it is stored, with an allowlist.** Bodies are sanitized once when fetched,
stored sanitized, and served from the row. The sanitizer:

- rebuilds the document the way a browser would (HTML5 parsing) when that is affordable (input up to
  128 KiB, tree depth up to 512, at most 500 attributes per tag, work budget proportional to input);
  past the limits it sanitizes the input as received, never skipping sanitizing;
- drops `<head>` except its `<style>` blocks (MSO conditional comments removed), and the text of
  `<title>`;
- keeps only an allowlist of tags (text structure, lists, tables, links, images, inline formatting,
  `<style>`), and discards every other tag: `script`, `iframe`, `object`, `embed`, `form` and inputs,
  `base`, `meta`, `link`, `svg`, `math`, `frame`, `video`, `audio`;
- keeps only an allowlist of attributes: no event handlers (`on*`), no `srcdoc`, no `formaction`;
- links: `rel="noopener noreferrer"`, `http:` upgraded to `https:`, protocol-relative made `https:`,
  bare domains made `https://`; `javascript:`, `data:`, `vbscript:` and relative or fragment hrefs
  (which would resolve against the app origin) removed;
- images: schemes `http`, `https`, `cid`, `data` only; `http:` upgraded; remote images lazy-loaded;
  `data:` backgrounds only as base64 raster images on table cells;
- CSS: external `url()` removed from `<style>` blocks (no CSS beacons or remote fonts), `url()` in
  inline styles upgraded to `https:`; style text is sealed so a `</style` inside CSS cannot close the
  block and let markup through;
- the sender's dark-mode CSS is moved aside (forced light rendering);
- every regular expression stays linear on hostile input.

At serve time, remote images go through the image proxy and known open-tracking images are replaced
by a transparent pixel.

**Why.** The sanitizer is "the boundary that stops untrusted mail executing script" (`the old repository notes`).
The style sealing fixed a bypass where removing a CSS fragment joined `</` and `style` and let
`<a href="javascript:...">`, `<form>` and `<base>` reach the body (`emailSanitizer.js:60-70`); the
HTML5 limits fixed bodies that took seconds to parse (`emailSanitizer.js:425-440`). Tests:
`backend/src/services/emailSanitizer.test.js:77-147` (malformed markup and limits), `:147-173` (XSS:
script, event handlers, `javascript:`, iframe, object, embed), `:175-233` (links), `:281-335` (images,
CSS), `:336` (dark mode), `emailSanitizer.trackers.test.js`, `emailSanitizer.parse5Error.test.js`.

**Test.** Unit (mime): port the behaviours above as cases, plus a public XSS corpus (OWASP cheat
sheet vectors), each asserting that no `<script`, `on*=` attribute, `javascript:` URL, `<base`,
`<form` or `<iframe` survives; a timing test on large, deep and attribute-heavy inputs.

## INV-21

**Error listeners on long-lived emitters are never removed.** The Postgres pool, the WebSocket server
and each socket, and every IMAP client have an `error` listener, even if it only logs. An unhandled
`error` event takes the whole process down, and with it every account's sync.

**Why.** `the old repository notes`: "Removing any of it because it looks like it does nothing has already
been a bug." Tests: `backend/src/services/websocket.test.js:18-46`. Code: `db.js:26`,
`websocket.js:54-57`, `imapManager.js:95,2289`.

**Test.** Unit: emit `error` on each emitter the module creates (pool, socket, client fake); the
process stays up and the error is logged.

## INV-22

**No live mail on a socket without a valid, unlocked session.** The WebSocket authenticates the
upgrade with the session cookie, refuses a locked session, checks the origin, sends each event only to
the sockets of the user it concerns, and closes the sockets of a session that logs out or locks, and
of a user whose sessions are all ended. Client frames are tiny (16 KiB, one fragment) and parsed only
after authentication. Details: `specs/ws.md#handshake`, `specs/ws.md#server-initiated-close`.

**Why.** Screen lock is server-enforced (#235); a socket outlives its session unless it is closed.
Tests: `backend/src/services/websocket.test.js:48-116`, `backend/src/routes/auth.sockets.test.js:105`,
`backend/src/services/imapManager.test.js:6581`.

**Test.** Unit (API hub): no cookie (1008), locked (1008), other origin (1008), session store failure
(1011); user A never receives B's events; logout closes only that session's sockets; a 20 KiB frame
closes the socket.

## INV-23

**New-mail alerts only for new unread mail.** `new_messages` lists rows that are new to the database
and unread; a message re-filed by a move, a read message, flag-only changes and backfill do not alert.
A message another client moved into a folder is told by its Message-ID (dropped from another folder of the
account within the last 10 minutes, or cached in another folder by a row written before those 10 minutes) and
is not listed for a non-INBOX folder either, so it never pushes there. A copy written within the 10 minutes is
not proof of a move: the server may file one new mail in two folders (a Gmail label, a Sieve `fileinto :copy`),
so it is listed, and mail moved within minutes of its arrival alerts once rather than never. INBOX is not filtered this way: Gmail files one message in several folders.
Toasts and sounds are for INBOX only (or mail a "Notify me" rule filed elsewhere, V1.1), and nothing
alerts for a muted account (mute read fresh from the database, so it applies without reconnect).

The one exception is the **first sync of a new account's INBOX** (#122): the unread among its 20
newest messages are announced, as the old connect sync of the newest 20 did; the backfill that follows
announces nothing. Those rows go through the **block list only**: a blocked sender's mail is left out of
the announcement and stays where it is. No inbox rule runs on them: they are old mail, and a rule moving
or deleting them the moment an account is added was a side effect of the old engine, not a feature.
With `snippetIndex`, a first sync reads the previews of its 20 newest rows in **INBOX and Sent only**;
new mail of a later sync has its preview in any folder (same in `specs/ws.md`, `new_messages`).

**Why.** Alerts for old mail on backfill or on another device's moves were noise; #762 (mute not
applied until reconnect). Tests: `backend/src/services/inboxRules.test.js:970-1017`. Code:
`imapManager.js:4911-4920,5132-5175`, `inboxRules.js:342-349`.

**Test.** Lab: backfill a 10 000-message folder: no `new_messages` with alerts; append one unread
message to INBOX: one alert; append one `\Seen` message: `sync_complete`, no alert; mute the account,
append: listed, `alertCount` 0.

## INV-24

**Every id of a request is resolved from rows of the session's user before anything acts on it.**
`MailEngine`, the SMTP side, the CalDAV client and the rules runner trust what they are handed: they take
an `accountId` or a `MessageRef` and never check who owns it. So a route never passes on an id read from
the request. It looks the id up in a query filtered on the session's `user_id` (`ownedAccount`,
`ownedMessages`, `bodyRow` in `apps/api/src/mail/`, `store.find` of the accounts and send stores, the
`user_id` filters of the calendar, contacts, rules and scheduled stores), answers the route's "not found"
when there is no row, and builds what it hands on (`accountId`, `refOf(row)`, folder paths of that
account) from the row it found. This covers background work a route starts (sync after a move, mark all
read, rules run, recategorize, draft replacement, scheduled sends): it only receives ids resolved that
way. It also covers what leaves for a third party: `ai.run` reads the text of a message and its thread
through `bodyRow` and never sends anything to an AI provider for a message that is not the user's. Admin routes act on any user by design, behind the admin guard. A list cursor (`mail.listMessages`
`cursor`) carries a message id or thread key only as a sort position: it is compared with the rows the
user's own scope already selects and never resolved, so it needs no lookup (tested in
`apps/api/test/mail.pg.test.ts`, cursor pages).

An id that is not the user's gets the same answer as an id that does not exist (404 with the route's
message, or what its spec gives: a bulk route lists it as `not_found`, a list falls back to the user's
own scope), so ids of other users cannot be told apart from unknown ones.

**Why.** Security audit of the engine side (issue #49, 2026-12-02): the engine has no notion of a user,
so the API is the only trust boundary. The old backend wrote these lookups once
(`backend/src/services/ownership.js`) and tested them: `backend/src/routes/mail.ownership.test.js`,
`ownership.routes.test.js`, `send.ownership.test.js`, `carddav.ownership.test.js` (another user's id is
refused with the usual status and body, before anything is written or sent to IMAP).

**Test.** Unit (API), `apps/api/src/routes/ownership.test.ts`: one case per route that takes an id. A
user sends the id of another user's account, message, draft, folder, calendar, event, contact, rule,
scheduled message or signature: the answer is the documented one (checked against the contract), and
the fake engine, SMTP, CalDAV, the rules runner and the fake AI provider record no call; the owner's
own request is the control. A coverage test lists every registered route that takes an id (path parameter, or an `...Id`,
`...Ids` or `ids` field) and fails while one is neither a case nor an exemption with its reason.
