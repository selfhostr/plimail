# Mail transfer API

Importing an `.mbox` file into a folder of one of the user's mail accounts, from Réglages > Données >
Importer (`apps/web/src/settings/data/ImportMail.tsx`). The browser reads the file one message at a time
(mboxo and mboxrd, `From ` envelope lines removed and `>From ` unescaped), asks which Message-IDs the folder
already holds, then sends the rest in batches. New in the rewrite: the old backend took the whole file as
one upload (`backend/src/routes/mailTransfer.js`), which a large mailbox export does not survive. Contract:
`packages/contract/src/api/mail-transfer.ts`.

Exporting one folder as an `.mbox` file (`mailTransfer.export`), from Réglages > Données > Exporter
(`apps/web/src/settings/data/Export.tsx`), is the first route below. The export of a selection
(`mailTransfer.exportSelection`) is still V1.1-empty: `specs/api/v1-1-empty.md`.

## Rules for both routes

- Session required (401 `{ "error": "Not authenticated" }` without one), the CSRF header and the screen lock
  as every `/api` write.
- `accountId` must be one of the session user's mail accounts, else 404 `{ "error": "Account not found" }`
  (an account of another user answers the same as one that does not exist). `folder` must be a folder row
  of that account (`folders.path`, as `mail.listFolders` gives it) that can hold messages, else 404
  `{ "error": "Folder not found" }`: the import never creates a folder.
- A body that does not match the contract: 400 `{ "error": "Invalid body: ..." }` (`accountId` not a uuid,
  more than 500 Message-IDs, no message or more than 50 messages in a batch).
- Nothing is ever deleted, moved or changed on the mail server: the only IMAP commands are `UID SEARCH`,
  `FETCH` of the envelope of what the search found, and `APPEND`.

## mailTransfer.export

`GET /api/mail-transfer/export?accountId=<uuid>&folder=<path>[&format=mbox]`. Session. `format` may be left
out; any value other than `mbox` is a 400 (the old backend also had `zip`, which no screen of the web offers).

`200` with the file: `Content-Type: application/mbox`, `Content-Disposition: attachment` named
`<folder>-YYYY-MM-DD.mbox` (path separators and dots of the folder become `-`), `Cache-Control: no-store`,
and `X-Message-Count`, the number of messages the file is built from. The body is streamed, one message at
a time, so a large folder is never held in memory.

### What it reads, in order

1. The account and folder checks of the rules above (404 `Account not found`, 404 `Folder not found`).
2. **The folder is synced from the server first** (`MailEngine.syncFolder`, at most 2 minutes). The cached
   rows are what the file is built from, and a cache read on its own can lag the server: syncing first makes
   the list the server's. When the sync fails or times out: 502 `{ "error": "Could not read the folder on
   the mail server, try again later" }`, and nothing is sent. A short file is never shipped as if it were
   whole.
3. The folder's messages that are not deleted, by ascending UID. None: 404 `{ "error": "The folder has no
   messages" }` (the old backend's answer).
4. For each, the whole message from the server (`MailEngine.fetchRaw`, at most 1 minute each), with the
   folder's UIDVALIDITY, so a renumbered folder is refused instead of read at the wrong UIDs.
   - The server no longer has it (`NotFoundError`), or the UID now names another message
     (`MessageMismatchError`): left out, and counted in an `info` log line at the end. It was expunged by
     another client since the sync.
   - Any other failure: the stream is cut (the connection ends with an error), and logged at `warn`. The
     browser reports the download as failed, rather than saving a file that silently lacks messages.

The only IMAP commands are those of a folder sync and `UID FETCH` of the messages: nothing is changed on
the mail server.

### Format

mboxrd, as Thunderbird, mutt and the import of the web read it. Each message is:

- the separator line `From MAILER-DAEMON <asctime>`, the date being the message's `Date` as the cache holds
  it, in UTC (1970-01-01 when there is none);
- `Status: RO` (read) or `Status: O`, and `X-Status: A` / `F` / `AF` when answered and/or starred, written
  on top of the message unless it already has a `Status` or `X-Status` header. The import reads them back
  (`\Seen`, `\Answered`, `\Flagged`), so an export imported again keeps its flags;
- the message with CRLF turned into LF and every other byte kept (headers are not always UTF-8), every line
  that is `From ` after zero or more `>` quoted with one more `>`;
- a blank line.

### Limits

One export per user at a time: a second one while the first is still being downloaded gets 429 `{ "error":
"An export is already running, wait for it to finish" }`. 20 exports per user per hour, then 429 `{ "error":
"Too many exports, try again later" }` with `Retry-After`. A request that the browser marks cross-site or
same-site (`Sec-Fetch-Site`) gets 403 `{ "error": "Cross-site request refused" }`: the old front opened the
route as a plain navigation, which the CSRF header cannot guard, and a page of another site must not make the
server read a whole mailbox.

Errors: 400 (query not matching the contract), 401, 403, 404, 429, 502 as above.

## mailTransfer.check

`POST /api/mail-transfer/check`, body `{ "accountId": uuid, "folder": string, "messageIds": string[] }`
(500 at most, with or without angle brackets).

`200 { "known": string[] }`: the Message-IDs of the request that the folder holds, spelled as they were
sent. Compared without angle brackets and white space, case kept.

Answered from the read model only (`messages` rows of the account and folder, `is_deleted = false`), in one
indexed query, without reaching the mail server: it is the import preview ("N déjà présents") and lets the
web skip uploading what the folder already has. It can be wrong both ways for the time the cache lags the
server (a message added or removed by another client since the last sync of the folder; the sync re-checks
the folder's UIDs at least every 15 minutes). That is acceptable here because the import never relies on it:
a message the cache does not know is searched on the server before it is appended (below). The remaining
case, a message deleted on the server since the last sync and still in the cache, is reported as present
and not sent: importing the same file again after the next sync adds it.

Asking the server for 500 Message-IDs would take 500 `UID SEARCH` commands per call with the current
`MailEngine` (`findUidByMessageId`); a batched search is a possible later change of the engine.

Rate limit: 300 calls per user per minute, then 429 `{ "error": "Too many import requests, try again in a
minute" }` with `Retry-After`. The web treats any failure of this route as "could not check" and imports
everything, which stays safe.

## mailTransfer.import

`POST /api/mail-transfer/import`, body `{ "accountId": uuid, "folder": string, "messages": [{ "raw":
base64 }] }`, 1 to 50 messages. `raw` is one RFC 822 message, as the mbox holds it without its envelope line.

`200 { "results": [{ "index", "status", "error"?, "code"? }] }`, one entry per message, `index` its position
in `messages` (0-based), in order:

| `status`   | Meaning                                                                                      |
| ---------- | -------------------------------------------------------------------------------------------- |
| `imported` | appended to the folder now                                                                   |
| `skipped`  | the folder already holds it (same Message-ID), or an earlier message of the same batch is it |
| `failed`   | not added; `error` says why in words, `code` is one of the values below                      |

| `code`          | When                                                                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invalid`       | `raw` is not base64, or not a mail message: it must open with a header field and have at least one of `From`, `Date`, `Subject`, `Message-ID`, `To` |
| `too_large`     | over 25 MB decoded (26 214 400 bytes, the attachment limit of a sent message)                                                                       |
| `check_failed`  | the search of the folder on the mail server failed: the message is not appended without it                                                          |
| `append_failed` | the mail server refused the APPEND or did not answer it                                                                                             |
| `not_tried`     | after 3 mail server errors in a row in the batch, the rest is not tried (the server is likely down)                                                 |

A failed message never fails the batch: the answer is still 200. A failed message can be sent again as is.

### Each message, in order

1. Decoded and checked (`invalid`, `too_large`). Lone LF line ends become CRLF, as IMAP wants; nothing else
   of the bytes changes, except the headers added on top: `X-Plimail-Imported: <date>`, which tells the sync that
   no server received this mail (specs/api/mail-sender-verified.md), and the Message-ID below.
2. Its Message-ID is the `Message-ID` header. A message without one gets
   `Message-ID: <sha256@import.plimail.invalid>`, a header added on top, where `sha256` is the hex SHA-256 of
   its CRLF bytes: the same message always gets the same Message-ID, so a second import of it finds it. The
   `.invalid` domain never names a real host.
3. An earlier message of the same batch with the same Message-ID: `skipped`.
4. `UID SEARCH HEADER Message-ID` in the folder on the mail server, keeping only an exact match
   (`MailEngine.findUidByMessageId`: SEARCH matches substrings). Found: `skipped`. The search failed:
   `check_failed`, and the message is not appended.
5. `APPEND` once, never retried (`MailEngine.append`), with the flags below: `imported`. When it fails the
   message may still have been stored without an answer; the next import of it searches first, so it is not
   added twice.

Idempotent: sending the same batch again, after a timeout, a lost connection or a crash half way, imports
nothing twice. Batches into the same account and folder run one after the other in the process, so two tabs
cannot both search, both miss and both append the same message.

### Flags

Read from the headers mbox writers keep them in, the header left as it is:

- `\Seen`: `Status` contains `R` (mutt and most writers), bit 1 of `X-Mozilla-Status` (Thunderbird), or
  `X-Gmail-Labels` has `Opened` and not `Unread` (Google Takeout).
- `\Answered`: `X-Status` contains `A`, or bit 2 of `X-Mozilla-Status`.
- `\Flagged`: `X-Status` contains `F`, bit 4 of `X-Mozilla-Status`, or `X-Gmail-Labels` has `Starred`.

A message without any of these arrives unread.

### Date

The date the server stores the message with (INTERNALDATE, which the lists show and sort by) is its `Date`
header when that is a date between 1970 and tomorrow, else the time of the import. `MailEngine.append` takes it
as an optional `internalDate`.

### Limits

- Request body: 35 MB, as a send (`apps/api/src/middleware.ts`), so one message of 25 MB (about 34 MB of
  base64) fits alone. Over it: 413 `{ "error": "The batch may be at most 35 MB: send fewer or smaller
  messages" }`, before the body is read; a request without a session gets 401 first. The web cuts its
  batches at 50 messages or 4 MB, a larger message going alone.
- 300 batches per user per minute, then 429 with `Retry-After`; and 2 batches of the same user at a time,
  a third gets 429 `{ "error": "An import is already running, wait for it to finish" }` at once.

After an APPEND the engine syncs the folder in the background, which sends the usual `sync_complete` and
`folder_counts` events: the lists and counts of the web follow without anything specific to the import.

Errors: 400, 401, 404, 413, 429 as above; any other failure is the generic 500.
