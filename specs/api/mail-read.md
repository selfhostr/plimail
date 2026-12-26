# Mail: reading and search

The routes that read mail: folders and their counts, message lists (flat, threaded, unified,
Snoozed), a thread, one message, its body, headers, Bcc, reactions, attachments, the raw `.eml`, the
remote image proxy, and search. The routes that change mail (flags, move, delete, copy, empty,
folder create/rename/delete, mark all read, snooze, spam, sync) are in `specs/api/mail-actions.md`;
sending, drafts and scheduled sending have their own files.

Contract: `packages/contract/src/api/mail-read.ts` (`mailReadRoutes`).

## Common rules

- **Auth.** Every route needs a session. Without one, or when the session's user no longer exists:
  `401 { "error": "Not authenticated" }`.
- **Errors.** Every JSON error is `{ "error": string }`, sometimes with extra flags (listed per route).
  An exception a route does not catch answers `500 { "error": "Internal server error" }`.
- **Ownership.** A message or account that exists but belongs to another user is answered exactly
  like a missing one (404). Message and account ids are checked against a loose UUID pattern (8-4-4-4-12 hex, any version nibble,
  case-insensitive) as in the old backend; a malformed one is a 400 before any lookup.
- **Scope.** "The user's accounts" means the user's accounts with `enabled = true`. "The unified
  scope" is those of them whose `include_in_unified_inbox` is not `false`. An `accountId` that is not
  one of the user's enabled accounts is not an error on the list routes: it silently falls back to the
  unified scope (see `mail.listMessages`).
- **Serialization of Postgres values.** The old backend sends rows as node-postgres returns them:
  - `BIGINT` columns arrive as **decimal strings**: `uid` is `"4211"`, not `4211`. The same holds for
    the folder status revisions. Counts computed with `::int` are numbers.
  - `TIMESTAMPTZ` columns are ISO 8601 strings in UTC with milliseconds (`"2026-11-30T09:12:00.000Z"`),
    or `null`.
  - `JSONB` columns arrive parsed.
- **Addresses.** `to_addresses`, `cc_addresses`, `reply_to` are arrays of `{ "name": string, "email":
  string }` (`name` is `""` when the header had none). The columns are nullable, so `null` is possible
  on old rows; the default is `[]`. `delivery_addresses` is an array of lowercase address strings, or
  `null` for rows synced before it existed.
- **Sender verified.** `sender_verified` says whether the server that received the mail vouches for its sender
  ([mail-sender-verified.md](mail-sender-verified.md)); in a conversation row it is the opener's, and
  `reply_sender_verified` is the newest message's (`reply_from_email`). `mail.getBody` repeats it as `senderVerified`. `sender_failed`,
  `reply_sender_failed` and `senderFailed` go with them: the server reported a failure
  ([mail-sender-verified.md](mail-sender-verified.md#three-states)).
  Only `true` means yes: `false`, `null` and absent are all no, and nothing may be drawn that depends on it.
- **Placeholder rows.** A row whose envelope has not been fetched yet (no `message_id`, subject null or
  `"(no subject)"`, empty snippet) is hidden from lists and counts computed over rows.
- **Category.** `category` is `messages.category` as stored: `null` (not chosen yet, shown as
  `primary`) or one of `primary`, `newsletter`, `promotion`, `automated`, `social`
  (`specs/api/categories.md`).
- **Pinned and muted.** `is_pinned` is Plimail's pin of that message row (`mail.pinMessage`); `is_muted` says the
  row's thread key is in the user's `mutedThreads` preference (`mail.muteThread`). Both are always sent by the
  server and optional in the contract, so a client reads an absent one as false.
- **PGP.** `pgp` is not empty: the body route fills it (see `mail.getBody`); the list rows carry no
  `pgp` field, an encrypted message is recognized there by its snippet.

### Message row fields

The list, thread, single-message, resolve and search routes return message rows built from the same
columns. Each route returns a different subset; the table says which. `L` = flat list,
`T` = threaded list, `Th` = thread, `M` = single message, `R` = resolve, `S` = search.

| Field                                                  | Type                               | L                 | T          | Th  | M   | R   | S   |
| ------------------------------------------------------ | ---------------------------------- | ----------------- | ---------- | --- | --- | --- | --- |
| `id`                                                   | uuid                               | x                 | x          | x   | x   | x   | x   |
| `uid`                                                  | decimal string                     | x                 | x          | x   | x   | x   | x   |
| `folder`                                               | string                             | x                 | x          | x   | x   | x   | x   |
| `message_id`                                           | string or null                     | x                 | x          | x   | x   | x   | x   |
| `thread_id`                                            | string (T: never null) or null     |                   | x          | x   |     | x   | x   |
| `subject`                                              | string or null                     | x                 | x (opener) | x   | x   | x   | x   |
| `from_name`                                            | string or null                     | x                 | x (opener) | x   | x   | x   | x   |
| `from_email`                                           | string or null                     | x                 | x (opener) | x   | x   | x   | x   |
| `reply_from_name`, `reply_from_email`, `reply_subject` | string or null                     |                   | x          |     |     |     |     |
| `to_addresses`, `cc_addresses`, `reply_to`             | address[] or null                  | x                 | x          | x   | x   | x   | x   |
| `in_reply_to`, `thread_references`                     | string or null                     | x                 | x          | x   | x   | x   | x   |
| `date`                                                 | ISO string or null                 | x                 | x          | x   | x   | x   | x   |
| `snippet`                                              | string or null                     | x                 | x          | x   | x   | x   | x   |
| `is_read`, `is_starred`, `has_attachments`             | boolean                            | x                 | x          | x   | x   | x   | x   |
| `account_id`                                           | uuid                               | x                 | x          | x   | x   | x   | x   |
| `account_name`, `account_email`, `account_color`       | string                             | x                 | x          | x   | x   | x   | x   |
| `category`                                             | string or null                     | x                 | x          | x   | x   | x   |     |
| `labels`                                               | string[] (label ids)               | x                 | x          | x   | x   | x   | x   |
| `list_unsubscribe`, `list_unsubscribe_post`            | string or null                     | x                 | x          | x   | x   | x   |     |
| `unsubscribed_at`                                      | ISO string or null                 |                   |            | x   | x   | x   |     |
| `unsubscribe_state`                                    | `done`, `page`, `mail`…            |                   |            | x   | x   | x   |     |
| `is_pinned`, `is_muted`                                | boolean (optional, absent = false) | x                 | x          | x   | x   | x   |     |
| `delivery_addresses`                                   | string[] or null                   | x                 | x          | x   | x   | x   | x   |
| `sender_verified`, `reply_sender_verified`             | boolean or null (optional)         | x                 | x          | x   | x   | x   | x   |
| `is_bulk`                                              | boolean or null                    | x                 | x          | x   |     |     |     |
| `reaction_emoji`                                       | string or null                     | x                 | x          | x   |     |     |     |
| `has_contact_photo`                                    | boolean                            | x                 | x          |     |     |     |     |
| `message_count`, `unread_count`                        | number                             |                   | x          |     |     |     |     |
| `others_starred`                                       | boolean                            |                   | x          |     |     |     |     |
| `is_draft`, `in_trash`                                 | boolean                            |                   |            | x   |     |     |     |
| `snooze_until`                                         | ISO string or null                 | Snoozed view only |            |     |     |     |     |
| `snoozed_folder`                                       | string or null                     | Snoozed view only |            |     |     |     |     |

Sharp edges on these fields:

- The flat list has **no `thread_id`**. The threaded list's `thread_id` is the thread key
  (`thread_id` column, or the row's own `id` when that column is null), never null. The thread route,
  resolve and search return the raw `thread_id` column, which can be null.
- `has_contact_photo` is true when one of the user's contacts has `primary_email` equal to the
  lowercased `from_email` and a stored photo.
- `account_color` is the account's color (`#rrggbb`, never null).

## mail.listFolders

`GET /api/accounts/:id/folders`

The folders of one account with their server counts. Mounted under `/api/accounts`, but it belongs to
mail reading.

- **Params.** `id`: account id. Not validated as a UUID before the lookup.
- **200.** An array, one object per folder of the account ordered by `path`. Each object is the whole
  `folders` row plus computed fields. Fields the frontend reads:
  - `id` (uuid), `account_id` (uuid), `path` (string), `name` (string), `delimiter` (string or null),
    `special_use` (string or null, e.g. `"\\Sent"`), `no_select` (boolean).
  - `total_count`, `unread_count`: the last counts **observed on the IMAP server** (STATUS), as numbers,
    or `null` when no complete observation exists.
  - `cached_total_count`, `cached_unread_count`: the counts of the local cache (numbers).
  - `counts_known` (boolean): an observation exists.
  - `counts_stale` (boolean): not known, or the last observation failed (`status_error` set), or it is
    older than the allowance. INBOX allows 180 s. Other folders allow
    `max(180 s, ceil((selectableFolders - 1) / 5) * 60 s * 1.5)`, where `selectableFolders` is the
    number of the account's folders with `no_select = false`. Once the engine has measured the account's
    STATUS cadence (a poll-only account cycles on its sync tick, minutes apart with many folders), INBOX
    allows three measured cycles and other folders two measured rotations, never less than the fixed values;
    a rotation that observed nothing for three cycles shrinks every allowance to those three cycles
    (`folderAllowanceMs`, packages/imap SPEC rule 76). `mail.unreadCounts` judges INBOX the same way. A long
    sync interval stretches INBOX's allowance to three ticks (at most 90 min, the measured gap is capped at 30 min).
  - `server_counts_at` (ISO or null), `status_attempt_revision` (decimal string or null).
    The other columns (`uid_validity`, `server_*`, `status_*`, `updated_at`, `highest_modseq`) are also
    present; the frontend does not read them and the new backend may omit them.
  - `synced` (boolean, new backend only): false when the user left the folder out of the sync
    (`specs/api/accounts.md#accountssetsyncedfolders`), true otherwise and always for INBOX. The old backend
    synced every folder and has no such field.
- **404.** `{ "error": "Account not found" }` when the account is not the user's.
- **Side effects.** None.

Source: `backend/src/routes/accounts.js:562-573`, `backend/src/services/folderStatus.js:10-22,204-213`,
`backend/migrations/0001_baseline.sql` (folders), `backend/migrations/0047_folder_no_select.sql`,
`backend/migrations/0051_folder_server_status.sql`.

## mail.unreadCounts

`GET /api/mail/unread-counts`

INBOX unread counts per account, as observed on the server, plus the sidebar's Snoozed and Scheduled
badges.

- **200.** Header `Cache-Control: no-store`. Body:

  ```json
  {
    "total": 12,
    "byAccount": { "<accountId>": 12 },
    "snapshots": {
      "<accountId>": {
        "totalCount": 340, "revision": "8812", "attemptRevision": "8812",
        "observedAt": "2026-11-30T09:12:00.000Z", "stale": false, "known": true
      }
    },
    "complete": true,
    "snoozed": 0,
    "scheduled": { "pending": 0, "attention": 0 }
  }
  ```

  - One entry in `byAccount` and `snapshots` per enabled account of the user (unified or not).
  - `known`: the account's INBOX has an observed unread count and observation time.
  - `byAccount[id]`: the observed INBOX unread count, or `null` when not known.
  - `snapshots[id].totalCount`: observed INBOX total, or `null` when not known.
  - `revision`: the observation's revision as a decimal string, `"0"` when none.
    `attemptRevision`: the last attempt's revision, falling back to `revision`, then `"0"`.
  - `observedAt`: ISO time of the observation, or `null`.
  - `stale`: not known, or the last attempt failed, or observed more than 180 s ago.
  - `total`: sum of the known counts of the accounts in the unified scope.
  - `complete`: false when any account in the unified scope is stale.
  - `snoozed`: number of the user's live snoozes on enabled accounts (a snooze whose message still
    exists, not deleted, in the snoozed folder). 0 when that count fails.
  - `scheduled.pending`: scheduled messages in status `scheduled`, `editing` or `sending`;
    `scheduled.attention`: in status `failed`, `paused` or `uncertain`. Both 0 when that count fails.
- **Edge.** An account without an INBOX row still appears, with `null` and `known: false`.
- **Side effects.** None.

Source: `backend/src/routes/mail.js:391-441`, `backend/src/routes/mail.js:2057-2060` (live snooze),
`backend/src/services/folderStatus.js:10`.

## mail.categoryCounts

`GET /api/mail/category-counts`

The badges of the inbox category tabs. Called only when categorization is on (preference
`categorizationEnabled` or an account's `categorization_enabled`).

- **Query.** `accountId` (optional uuid).
- **400.** `{ "error": "Invalid account id" }` when `accountId` is present and not a UUID.
- **Scope.** As the INBOX list: the account when it is one of the user's enabled accounts, else the
  unified scope (enabled accounts in All Inboxes).
- **200.** Header `Cache-Control: no-store`. `{ "counts": { [category]: number }, "totals": { [category]:
  number } }`: per `COALESCE(category, 'primary')` of the live, non-placeholder INBOX rows in scope, the
  unread rows in `counts` and all rows in `totals`. A category with no row has no key. No account in
  scope: `{ "counts": {} }`, without `totals`. The frontend reads `d.counts || {}` and `d.totals || {}`.

Source: `backend/src/routes/mail.js:2535-2568`.

## mail.listMessages

`GET /api/mail/messages`

One page of a folder of one account, of the unified INBOX, or of the Snoozed view; flat or grouped by
thread.

- **Query** (all strings, all optional):
  - `accountId`: an account id. When it is one of the user's enabled accounts, the list is that
    account's `folder`. Otherwise (absent, unknown, not the user's) the list is the **unified INBOX**:
    folder `INBOX` of every account in the unified scope, and `folder` is ignored unless it is
    `Snoozed`.
  - `folder`: default `INBOX`. 1 to 255 characters, no control characters, else 400.
  - `limit`: integer, default 50, clamped to 1..500 (a non-number means 50).
  - `offset`: integer, default 0, negative or non-number means 0.
  - `unreadOnly`: `"true"` keeps unread messages only.
  - `starredOnly`: new backend only (the apps' "flagged" list). `"true"` keeps starred messages only
    (`is_starred = true`); combines with every other filter, flat or threaded (a thread row is then its
    newest starred message), offset or cursor pages. `total` is then the number of matching rows
    (threaded: threads), since the folder counters have no starred count. Without `folder` (the apps'
    Suivis list), the starred mail of **every folder** of the account, or of every account in the
    unified scope, except Trash and Junk (found as the folder roles find them). Gmail's copies are
    listed once: a copy in All Mail (`\All`) or Starred (`\Flagged`) is left out when a starred copy
    of the same Message-ID is in another folder, and the Starred one when one is in All Mail. With
    `folder` (Snoozed included) the list stays that folder, as without `starredOnly`.
  - `threaded`: `"true"` groups by thread (ignored in the Snoozed view).
  - `conversations`: new backend only, web. `"true"` answers **whole conversations as consecutive rows** instead
    of one row per mail or per thread; see **Conversation lists**. Ignored with `label`, `starredOnly` and in the
    Snoozed view, which stay flat.
  - `sort`: `date` (default), `from` or `subject`; anything else is 400.
  - `dir`: `desc` (default) or `asc`; anything else is 400.
  - `starredFirst`: `"true"` puts starred rows (threaded: threads with any starred row) first.
  - `category`: one of the five categories keeps that category's rows only; `primary` keeps rows with a
    NULL category too. Any other value is ignored (no filter, no 400). It applies to whatever list is
    asked, the INBOX in practice: the frontend sends it on the category tabs only.
  - `label`: new backend only. A label id (`labels.list`) keeps that label's rows only: with no `folder`, in
    every folder of the account (or of every account) but Trash and Junk, each message once, as the Suivis
    list; with a `folder`, in that folder (see `specs/api/labels.md`). An id that is malformed or not the user's keeps no row
    (an empty list, not a 400). Like `category`, a flat list with a `label` counts its rows for `total`.
  - `cursor`: new backend only (#49). The `nextCursor` of the previous page; 1 to 4096 characters.
    Taken only by a **cursor list** (`sort=date`, not the Snoozed view), flat or threaded. It replaces
    `offset`, which is then ignored. See **Cursor pages**.
- **Order.** `date` sorts by date, ties broken by `id` (threaded: newest date in the thread, ties by
  thread key). `from` sorts on the lowercased sender name, or address when the name is empty;
  `subject` on the subject without its reply/forward prefixes (`normalized_subject`); both with empty
  values last and then newest first. Threaded `from`/`subject` sort on the thread's first message
  (opener) among the listed rows. Every order is total, so pages never repeat or skip a row.
- **200 flat.** `{ "messages": MessageListItem[], "total": number }`.
- **200 threaded.** `{ "messages": ThreadListItem[], "total": number, "threaded": true }`. The key
  `threaded` is absent from a flat answer.
- **`nextCursor`** (new backend only): on a cursor list, a string while more rows may follow, `null`
  on the last page; absent from the other lists (`sort=from`/`subject`, Snoozed view), which page with
  `offset` only. Also there (null) when the user has no account in scope.
- **400.** `{ "error": "Invalid folder name" }`, `{ "error": "Invalid sort" }`,
  `{ "error": "Invalid sort direction" }`, `{ "error": "Invalid cursor" }` (unreadable, too long, empty,
  sent to a list that is not a cursor list, or taken from a list with another `threaded`, `dir` or
  `starredFirst`).
- **`total`** (the frontend pages with `messages.length < total`):
  - Flat, one account: the folder's **cached** `total_count` (or `unread_count` with `unreadOnly`) from
    the `folders` table, 0 when the folder row is missing. It is the cache counter, not a row count,
    so it can differ from the rows actually listable.
  - Flat, unified: the sum of the cached INBOX `total_count` (or `unread_count`) of the accounts in
    scope.
  - Flat with a `category` (not the Snoozed view): the number of matching rows, since the folder
    counters count every category.
  - Flat with `starredOnly` (Snoozed view included): the number of matching rows.
  - Threaded: the number of distinct thread keys among the matching rows.
  - Any failure of the count query gives 0, not an error.
  - The user has no account in scope: `{ "messages": [], "total": 0 }`.
- **Cursor pages** (keyset, the new frontend's way to page; `offset` stays as it was). The cursor is
  opaque to the client: base64url JSON of the last row's sort keys in the list's order (`starredFirst`
  flag, the date in UTC to the microsecond or null, then the row id, or the thread key when threaded)
  plus the order it was taken from. The next page is the rows **strictly after** that position in the
  same order (date `desc`: null dates first; `asc`: null dates last; ties by id or thread key), so mail
  that arrives or leaves meanwhile never repeats or skips a row the way it shifts an `offset` page. A
  row moved before the cursor (a new message) shows up on the next refetch of the first page, not in the
  following pages. `nextCursor` comes from one extra row read past `limit`, so it is null exactly on the
  last page. `total` is computed as for an offset page (threaded: every thread of the list, not the
  rest). The other filters (`accountId`, `folder`, `unreadOnly`, `starredOnly`) are taken from the request, not the
  cursor: keep them the same while following one. Cost: flat, the date range starts on the list
  indexes (`idx_messages_list`, `idx_messages_list_unread`, `idx_messages_date` for the unified
  INBOX), so a deep page costs what the first one does (EXPLAIN on 150k rows: page 51 in 0.3 ms, the
  same page by `offset` 8.8 ms); threaded, every thread of the list is still grouped (the count needs
  it), so a cursor makes it stable, not faster. The cursor's values are only compared with rows of the
  user's own scope, never looked up (INV-24): a forged one can only move where the page starts.
- **Threaded rows.** One row per thread among the matching rows (same folder, filters). Within a
  thread, copies of one email in the same account collapse to one (the INBOX copy, else the oldest).
  The row is the thread's **newest** listed message (on equal dates the unread one), with:
  - `subject`, `from_name`, `from_email`, `has_contact_photo` taken from the thread's **oldest**
    listed message (the opener); the newest message's own values go in `reply_subject`,
    `reply_from_name`, `reply_from_email`.
  - `message_count`: distinct (account, Message-ID) pairs of the thread **across all folders**, drafts
    excluded, rows without Message-ID excluded; 1 when none qualifies. It matches what the thread
    route shows, so a received message plus its reply in Sent counts 2.
  - `unread_count`: unread rows among the listed, deduplicated rows of the thread.
  - `others_starred`: some listed row of the thread other than this one is starred.
  - `has_attachments`: some listed row of the thread has attachments, not only the newest (the list
    shows a paperclip on the thread, as when one of its messages carries the file).
- **Conversation lists** (`conversations=true`, a folder or the unified INBOX). The conversations are chosen,
  ordered and paged exactly as the threaded list does (a page is `limit` whole conversations: `offset`, `cursor`
  and `nextCursor` as threaded, `total` counts conversations), so a conversation is never split across pages or
  repeated. The answer is `{ "messages": MessageListItem[], "total": number, "groups": number, "nextCursor"? }`:
  `groups` is how many conversations this page holds, and `messages` are their mails, a conversation's mails
  consecutive, conversations in the threaded order, **newest mail first** inside each. There is no `threaded` key.
  Each mail adds `conversation`: `thread_id` (the thread key, as the threaded list), `count` (`message_count` of
  the thread: every folder, drafts out), `subject` (the opener's), `role` and `more`.
  - `role: "folder"`: the mail is one of the list (same folder or unified INBOX, same filters), one row, as in the
    flat list; copies of one email in one account count once. `role: "sent"`: context only, the user's own mail in a
    Sent folder of the account (special-use `\Sent`, the folder mapped to `sent`, or a stock top-level name) that
    belongs to the thread and is not a draft. A conversation is listed at its newest `folder` mail; Sent mails
    alone never list it. With `unreadOnly` or `category` there is no `sent` context.
  - At most 100 mails per conversation, shown newest first; the `folder` mails take the places before the `sent` ones; `more` is true when `folder` mails were cut. Everything is
    read by one statement for the page, not one per conversation.
  - A `sent` mail is never acted on by the list's group actions: they send the ids of `folder` mails only.
- **Threads span accounts** (deliberate, INV-15). Rows are grouped by the thread key alone, not by
  (account, thread key), and `thread_id` is that bare key. In the unified INBOX, one email delivered to
  two connected accounts, or one conversation held in both, is **one** row: `account_id` and the
  `account_*` fields are those of the row's newest message, `message_count` and `unread_count` count
  both accounts' copies. In one account's list the `WHERE` keeps that account only, so the row is
  that account's. The frontend is built on this: it keys its thread cache, the selected conversation
  and the delete guards by `thread_id` alone, acts on every copy from a unified row and filters the
  conversation by `account_id` outside it. Splitting per account would give two rows with the same
  `thread_id` in the unified INBOX (the frontend would merge their caches and act on both from either
  row), and a `thread_id` with the account in it would no longer match the raw `thread_id` the thread,
  resolve and search routes return. Gmail threads (`gm:<X-GM-THRID>`) are per account and do not merge.
- **Snoozed view** (`folder=Snoozed`). With an account: that account's `Snoozed` folder. Without one:
  every enabled account (not only the unified scope), folder `Snoozed`, plus messages in any other
  folder that a snooze record of theirs names. Always flat, ordered by `snooze_until` (soonest first,
  missing last), then date; `sort`, `dir`, `starredFirst` are ignored. Each row adds `snooze_until`
  and `snoozed_folder` from its live snooze record (null when none). `total` without an account is the
  cached count of the `Snoozed` folders plus the row count of snoozed mail elsewhere.
- **Side effects.** For a one-account list with rows, the old backend asks the engine to prefetch the
  page's bodies in the background (no effect on the answer). No DB writes, no WS event.

Source: `backend/src/routes/mail.js:150-191`, `backend/src/services/messageService.js:1-315`,
`backend/src/services/unifiedInbox.js:1-13`, `backend/migrations/0009_thread_key_column.sql`.

## mail.getThread

`GET /api/mail/thread?id=<threadId>`

Every message of one thread, from all folders, for the conversation view and the expansion of a
threaded row.

- **Query.** `id` (required, the thread key from the threaded list; often a Message-ID, which can hold
  slashes, hence the query string). `unified`: `"true"` limits to the unified scope; otherwise all the
  user's enabled accounts. `folder` is sent by the frontend and ignored.
- **200.** `{ "messages": ThreadMessage[] }`, oldest first (ties by account, then id). Includes every
  folder (Sent replies, Trash copies, drafts), deleted rows excluded. Copies of one email in the same
  account (same Message-ID) collapse to one, the INBOX copy first, else the oldest; copies in two
  different accounts both stay: the thread is the key in every account of the scope, as in the
  threaded list (INV-15). Each row adds `is_draft` (Draft flag or a drafts folder) and
  `in_trash` (in the account's trash folder).
- **Cap.** At most 500 messages: past that, the newest 500 (still oldest first) and `"truncated": true`.
  The key is absent on every thread that fits. New: the old backend returned every row, and a
  mailing-list subject can thread thousands of them.
- **200 empty.** `{ "messages": [] }` when the user has no account in scope or nothing matches.
- **400.** `{ "error": "threadId required" }` when `id` is missing or empty.
- **500.** `{ "error": "Failed to load thread" }`.
- **Side effects.** Reactions whose emoji is not read yet are read from the server (best effort).

Source: `backend/src/routes/mail.js:288-358,388`, `backend/src/utils/mailUtils.js:43-64`.

## mail.getThreadByPath

`GET /api/mail/thread/:threadId`

Same as `mail.getThread` with the id in the path. Kept for old clients; the current frontend uses the
query form. Same answers.

Source: `backend/src/routes/mail.js:389`.

## mail.getMessage

`GET /api/mail/messages/:id`

One message row (no body), for opening a message by id.

- **200.** A `MessageDetail` (see the field table, column `M`). Deleted rows are not found.
- **400.** `{ "error": "Invalid message ID" }` (note the capital `ID`).
- **404.** `{ "error": "Message not found" }`.
- **500.** `{ "error": "Failed to load message" }`.

Source: `backend/src/routes/mail.js:193-214`, `backend/src/services/ownership.js:48-55`.

## mail.resolveMessage

`GET /api/mail/resolve-message?ref=<ref>&accountId=<uuid>`

Finds a message by a durable reference, for deep links: message row UUIDs change when a message moves.

- **Query.** `ref` (required): a Message-ID header value, or a legacy row UUID. `accountId` (optional
  uuid) restricts the search to that account.
- **Resolution.** First by `message_id = ref` among the user's non-deleted messages (any account,
  enabled or not), preferring the INBOX copy, then the newest. If none and `ref` is a UUID, by row id.
- **200.** A `MessageDetail` plus `thread_id` (column `R`).
- **400.** `{ "error": "Missing ref" }`, `{ "error": "Invalid accountId" }`.
- **404.** `{ "error": "Message not found" }`.
- **500.** `{ "error": "Failed to resolve message" }`.

Source: `backend/src/routes/mail.js:216-271`.

## mail.messageByMessageId

`GET /api/mail/messages/by-message-id?messageId=<Message-ID>`. Auth: session. New route (#49): the old
backend has none (its `/api/mail/messages/:id` answers `400` for this path).

Where a synced message is, for a link that carries only its Message-ID (a task pointing at a mail).

- **Query.** `messageId` (required, 1-1000 characters): a Message-ID header value, with or without its
  angle brackets. Whitespace (a folded header) is removed, then one surrounding pair of `<` `>`.
- **Matching (RFC 5322 3.6.4).** The part left of the last `@` is compared exactly (case-sensitive); the
  domain right of it case-insensitively. Stored values are the header as received (brackets kept,
  sender's case). First pass, on the `(account_id, message_id)` index: the exact spellings `<id>` and
  `id`, with the domain as given and in lowercase, and the same cut at 500 characters (the old backend's
  column width, `STORED_ID_LIMIT`). Only when it finds nothing, a second pass reads the user's rows whose
  lowercased Message-ID matches and keeps those whose stored id, brackets removed and domain lowercased,
  equals the asked one (finds `<a@Example.ORG>` for `a@example.org`). Sharp edge: the second pass costs a
  scan of the user's message ids, so a 404 (not synced) is the slow case; and a copy found by the first
  pass wins over a copy that only the second pass finds, even outside INBOX.
- **Scope (INV-24).** Only rows of accounts of the session's user, not soft-deleted
  (`is_deleted`), any account (enabled or not). Another user's message answers `404`, like a missing one.
- **Several copies** (the same mail in INBOX and Archive, or in two accounts): one is picked,
  deterministically: the INBOX copy first (folder exactly `INBOX`), then the most recent `date` (rows
  without a date last), then the smallest row `id`. Same order as `mail.resolveMessage`.
- **200.** `{ "id": uuid, "accountId": uuid, "folder": string, "subject": string | null }` (camelCase,
  unlike the snake_case message rows): `id` is the row id that `mail.getMessage` and `mail.getBody` take.
- **400.** `{ "error": "messageId required" }` when absent or empty; `{ "error": "Invalid messageId" }`
  when longer than 1000 characters, empty once the brackets are removed, or still holding `<` or `>`.
- **404.** `{ "error": "Message not found" }`: not synced (yet), deleted, or not the user's.
- **500.** `{ "error": "Failed to find message" }`.

Source: none (new route); ordering from `backend/src/routes/mail.js:240-251` (`resolve-message`).

## mail.getBody

`GET /api/mail/messages/:id/body`

The message's sanitized HTML, text and attachment list, ready for the reading pane.

- **Query.**
  - `remoteImages=1`: show remote images for this view whatever the user's preference.
  - `original=1`: do not shrink large inline images (for forwarding).
  - `prefetch=1`: a hover prefetch (see below).
  - `inlineImages=url`: the images kept apart from the body (see **Inline (cid) images**) are URLs of
    `mail.getInlineImage` instead of `data:` URIs. Absent, the answer is what it was before the parameter.
- **Remote images.** Blocked by default. Not blocked when the user's preference
  `blockRemoteImages` is `false`, when the sender address is in `imageWhitelist.addresses`, or when
  the sender domain (or a parent domain) is in `imageWhitelist.domains` (preferences of `users`,
  compared lowercase), when the sender is known and the preference `remoteImagesKnown` is not `false`, or
  with `remoteImages=1`. A known sender is one the user has a contact for (`primary_email` or one of
  `emails`, compared lowercase; a contact only collected from received mail, `is_auto` with no
  `send_count`, does not count), which includes everyone the user wrote to from Plimail, or one of the
  user's own account or alias addresses. The From address is what is compared, unless the
  server reports a failure of the sender (`failed` of [mail-sender-verified.md](mail-sender-verified.md#three-states)):
  then nobody is known, and only the whitelist counts. In a Junk
  folder neither a known sender nor the whitelist counts. A draft has no known sender: the
  remote images it quotes are those of the mail it answers. Exception: when the user's `remoteImages` preference is `never`
  (with `blockRemoteImages` not `false`, see auth.md#authgetpreferences), remote images stay blocked
  whatever the whitelist or `remoteImages=1` say (new backend; the old one had no `never`). When blocked, remote image references are removed
  from the served HTML. When not blocked, every remote image reference is rewritten to the image proxy
  (`/api/mail/messages/<id>/image?u=<encoded reference>[&w=<width>]`, see `mail.getImage`), and known
  tracking pixels are dropped and counted. The stored HTML always keeps the original references; the
  blocking and rewriting happen per response, on the whole stored body, its dark-scheme CSS
  included (`darkCss` is blocked or proxied like the HTML).
- **Local references.** In image attributes (`src`, `srcset`, `background`), inline styles and
  `<style>` text (dark-scheme CSS included) only absolute http(s), `cid:` and `data:` URLs stay. A
  relative one (`image?u=...`, `attachments/2`, `/\host`, `#x`) would load from Plimail itself (the
  page showing the body is same-origin), e.g. this message's image proxy with images blocked: it is
  removed when the body is stored, and again when a body stored before is served. A
  protocol-relative one is stored as https. CSS that would still load a local URL once its escapes
  are decoded is dropped whole. Exception: the composer's `/api/signature-images/<uuid>` path.
  New backend only (the old one kept relative references).
- **Inline (cid) images.** There is no cid route: when the body is fetched, `cid:` references are
  replaced in the HTML by `data:` URIs of the parts. Unless `original=1`, data images over 256 KiB are
  shrunk for reading (`inlineImagesFitted: true` when any was). New backend: no shrinking yet (no image
  library), so `inlineImagesFitted` is always `false`; inline images over 10 MiB (30 MiB per body) and
  non-raster parts (SVG included) are not embedded and keep their `cid:` reference; a part that is not
  embedded stays in `attachments` (the old backend embedded SVG parts and left them out of the list).
  In the database these images are not in the body: `mail_inline_images` holds each once, and
  `messages.body_html` starts with `<!--plimail-inline:1-->` and names them (`plimail-inline:<sha256>`).
  A body without that start is whole and names nothing, whatever its text says: one stored before, one
  without an image of 2 KB of base64 or more, one over 64 M characters. The images are put back as
  `data:` URIs in the answer, which never shows the marker nor a reference of ours: an image that could
  not be found again is `data:,`, and so are all those of a body that names more than 64 M characters.
  With `inlineImages=url` each becomes `/api/mail/inline/<sha256>?s=<signature>`, wherever the body holds
  it (attribute, `srcset`, CSS), and its bytes are not read. These keep a `data:` URI: base64 that stayed
  in the body, an image that is not a raster one by its bytes (SVG), one just fetched whose storing
  failed, and every image of a mail that has both such a one and a CSS `@import`.
- **Dark mode.** Dark-scheme CSS found in the email is split out of the HTML into `darkCss`;
  `lightOnly` is true when the email declares itself light only (then `darkCss` is null).
- **Where the body comes from.**
  1. A stored body (HTML or text present) that needs no repair is served from the database.
  2. A stored body whose images may now resolve (unresolved `cid:` references, `http://` images from
     before an upgrade, images the email carries itself) is fetched again from IMAP, waiting at most
     8 s, then the stored one is served anyway; a failed repair is not retried for 10 minutes. Drafts
     are never repaired this way. A stored body whose images are missing from `mail_inline_images` is
     logged and repaired the same way, drafts included: saved again without them, a draft would lose them.
  3. No stored body: fetched from IMAP (at most 40 s), sanitized, stored with its attachment list and
     snippet, then served.
     Serving a stored body may also rewrite it in the database (head stripped, eBay image links
     unwrapped, bare-domain links fixed, a missing or garbled snippet regenerated).
- **200.** `MessageBody`:

  ```json
  {
    "html": "<div>...</div>", "darkCss": null, "lightOnly": false,
    "inlineImagesFitted": false,
    "text": "...",
    "attachments": [{ "part": "2", "filename": "invoice.pdf", "type": "application/pdf",
                      "encoding": "base64", "size": 48213, "disposition": "attachment" }],
    "pgp": null,
    "hasBlockedRemoteImages": true, "remoteImagesBlocked": true, "remoteImagesProxied": false,
    "trackersBlocked": 3, "trackersBlockedByKind": { "pixels": 1, "links": 2 },
    "senderEmail": null, "senderName": null,
    "forwardedFromEmail": null, "forwardedFromName": null, "forwardedVia": null,
    "bccAddresses": []
  }
  ```

  - `html`: string or null (text-only message). `text`: string or null.
  - `attachments`: always an array (`[]` when none). Each entry has `part` (IMAP part id, the key for
    `mail.getAttachment`), `filename`, `type` (MIME type), `size` (bytes, 0 when unknown), and usually
    `encoding` and `disposition` (lowercase, `""` when absent). Inline images referenced by the HTML
    are not listed; unreferenced ones are.
  - `hasBlockedRemoteImages`: blocking removed something from this HTML.
    `remoteImagesBlocked`: blocking applies to this message (the frame then forbids remote loads).
    `remoteImagesProxied`: the opposite of `remoteImagesBlocked`.
    `trackersBlocked`: trackers kept from the reader, `pixels + links` of `trackersBlockedByKind`:
    `pixels` the distinct open-tracking images (2x2 px or less, or a known tracking address), which
    never load whether remote images are blocked or proxied; `links` the links whose click-tracking
    query parameters (`utm_*`, `gclid`, `fbclid`, `mc_eid`, `_hsenc`, `mkt_tok`, ...) were removed,
    the rest of each href kept as written. A signed link (its query carries `sig`, `signature`,
    `token`, `hmac`, `expires`, `policy`, `key-pair-id`, `awsaccesskeyid`, `x-amz-signature`,
    `x-amz-credential`, `x-amz-security-token`, `x-goog-signature` or `x-goog-credential`, any case)
    is left whole and not counted, since its signature may cover those parameters. Computed when the
    body is served, never stored.
    `trackersBlockedByKind` is optional (absent from older servers).
  - `senderEmail`, `senderName`: the `Sender` header when it differs from `From` (null otherwise).
    `forwardedFromEmail`, `forwardedFromName`, `forwardedVia`: the original sender of a message
    forwarded by a service, and which service. All null when unknown.
  - `bccAddresses`: the Bcc Plimail recorded for a message it sent or a draft it saved (address[]),
    `[]` otherwise.
  - `pgp`: `"encrypted"`, `"signed"` or `null`. The server only recognizes OpenPGP mail, with no key:
    decrypting and verifying stay in the browser, from `mail.getRaw`. Nothing is stored for it but the
    snippet, so the first open and every later one agree: an encrypted message (PGP/MIME `multipart/encrypted`
    at the root, or a text body that starts with `-----BEGIN PGP MESSAGE-----` and has its END line) has the
    snippet `-----BEGIN PGP MESSAGE-----`, written at sync and at body fetch, and that snippet alone gives
    `"encrypted"` (it is also what the list gives for it; a client shows « Message chiffré » in its place). Otherwise `"signed"` for PGP/MIME
    `multipart/signed`, for a text body that starts with a `-----BEGIN PGP SIGNED MESSAGE-----` block, or for
    any message with an `application/pgp-signature` attachment; a signed text next to an HTML body is not
    `"signed"` (the HTML is what is shown, nothing signs it). Armor quoted below other text is not OpenPGP
    mail. Autocrypt headers are not part of the response (the old backend read them into its key store on
    the first fetch; the key routes are V1.1-empty).
- **204 (prefetch only).** With `prefetch=1`, a stored body is served as usual (200); otherwise the
  server may decline with `204`, no body, and header `X-Prefetch` set to `later` (the provider is
  being backed off), `never` (prefetches are off for this account) or `repair` (the stored body is
  due a repair, which the real click does). A prefetch never counts as user activity.
  New backend: a prefetch that fetches calls `MailEngine.fetchBody(ref, { background: true })` (low
  priority, no user-activity stamp); a real read calls it with `background: false`. `later` is answered
  while the engine's health reports a connection cooldown (`cooldownUntil`); `never` is not answered (no
  per-provider prefetch profile).
- **400.** `{ "error": "Invalid message id" }`.
- **404.** `{ "error": "Message not found" }`. Deleted rows are still served if they belong to the user.
- **503.** Fixed sentences, never the raw error, checked in this order:
  `{ "error": "The mail server is temporarily throttling access. Please wait a few minutes and try again.", "throttled": true }`
  (the error text contains `THROTTL`, any case);
  `{ "error": "The mail server is limiting connections for this account. Plimail is backing off and will retry automatically; please try again shortly.", "providerLimited": true }`
  (the engine's `providerRefusing` error, or a connection-refusal text);
  `{ "error": "This account is busy with other mail operations. Please try again in a moment.", "busy": true }`
  (the engine's `poolExhausted` error: our own connection pool is full);
  `{ "error": "The mail server could not be reached. Please try again in a moment.", "unreachable": true }`
  (last: the network path to the server failed, e.g. imapflow's "Failed to receive greeting from server
  in required time" when the server accepts the connection and never answers, a reset, a refusal, a DNS
  or TLS failure, or a stalled connection; found by the 8 h soak, it used to be a 500. New backend only,
  the old one answered 500). Only the body load does this: other routes keep their 500.
- **504.** `{ "error": "This message is taking too long to load, the mail server may be temporarily unreachable. Please try again.", "timeout": true }`
  when the IMAP fetch exceeds 40 s. The old text had a dash where the comma is. It must not contain
  `timed out`: the front retries a body error matching that (`utils/messageBody.js`), up to 3 x 40 s.
- **500.** `{ "error": <raw error message> }` for any other fetch failure.
- **Side effects.** IMAP FETCH of the body (marks user activity so background sync backs off), DB
  write of `body_html`, `body_text`, `attachments`, `snippet`, after the images of the body
  (`mail_inline_images`), which are saved first and apart. Does not set `\Seen` (marking read is a separate PATCH in mail-actions).
  No WS event.

Source: `backend/src/routes/mail.js:273-286,443-747`, `backend/src/services/messageBodyStore.js:22-49`,
`backend/src/services/emailSanitizer.js:390-418` (`splitDarkScheme`),
`backend/src/services/imageProxy.js:29-39`, `backend/src/services/inlineImageFit.js:12-16`,
`backend/src/services/imapManager.js:6775-7096` (`fetchMessageBody`, cid to data URI),
`backend/src/services/imapManager.js:1195-1300` (attachment entries).

## mail.renderBody

`GET /api/mail/messages/:id/render`

New route (no old-backend equivalent). The body of `mail.getBody` as a page of its own, for the reading
pane's sandboxed iframe (`<iframe src=... sandbox="allow-same-origin allow-popups
allow-popups-to-escape-sandbox">`). The frontend never renders the HTML itself.

- **Auth.** Session. Ownership as `mail.getBody` (INV-24): an id that is not the user's is 404, and
  nothing reaches the engine.
- **Query.**
  - `theme`: `dark` (default) or `light`. Anything else is a 400.
  - `remoteImages=1`: show remote images for this view, as in `mail.getBody`.
  - `inlineImages=url`: the images of the body as URLs, as in `mail.getBody`. The page then holds one more
    `<style>`, ahead of the email's own, that gives each `<img>` its natural size before it is loaded
    (`contain-intrinsic-size` from the width and height in `mail_inline_images`), so the page has its final height at
    once. The markup is the one of `mail.getBody`: a client that shows that HTML itself reserves no room. Not
    covered, and moving once when the image arrives: an unknown size (BMP, AVIF, and files whose metadata browsers
    read differently), an `<img srcset>`, and an email whose CSS sets `aspect-ratio`, `image-orientation`,
    `contain-intrinsic-*` or an image as `content`.
- **Body.** The same stored body and the same pipeline as `mail.getBody`: a missing body is fetched from
  IMAP (at most 40 s) and stored, a stored body due a repair gets the same 8 s repair; same sanitized
  HTML, same local-reference and remote-image rules (blocked by default, allowed by the user's preference, the sender
  whitelist or `remoteImages=1`, and then rewritten to the image proxy, a same-origin URL). With no HTML,
  the text part, HTML-escaped, in `<div class="plimail-text">` (`white-space: pre-wrap`). With neither,
  an empty body.
- **Emoji alone.** A body of one to ten emoji, counted by grapheme (a family, a flag or a skin tone is one), spaces and
  line breaks allowed, is drawn large: 1 to 3 at 48 px, 4 to 10 at 32 px. The page then has `class="plimail-emoji-huge"`
  or `plimail-emoji-big` on `<body>` and one more `<style>` that sets that size over any size of the email's own. An HTML
  body counts only when it is made of paragraphs, line breaks and plain inline tags (`p div span br b i u strong em`):
  a picture, a link, a table or any text beside the emoji leaves the mail exactly as it is. No animation in a mail.
- **200.** `text/html; charset=utf-8`, a whole document:

  ```html
  <!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="dark">
  <meta name="referrer" content="no-referrer"><style>@font-face{...} html{...} body{...}</style>
  <style>/* darkCss, dark theme only */</style></head><body>...</body></html>
  ```

  - Base style: `@font-face` `"Inter Variable"` from `RENDER_BODY_FONT_PATH`
    (`/fonts/inter-latin-wght-normal.woff2`, served by the web app; nothing is fetched from another
    origin), then `body{margin:0;font:15px/1.65 "Inter Variable",Inter,system-ui,...,sans-serif}`. When
    the font file is missing the system stack applies.
  - `theme=dark`: `html{color-scheme:dark;background:transparent}`, text `#d4d7dc`, then the email's
    `darkCss` (see `mail.getBody`) in its own `<style>`. A `darkCss` that contains `</style` is dropped.
  - `theme=light`: `html{color-scheme:light;background:#ffffff}`, text `#1f2329`, no `darkCss`.
  - The page does not choose the theme from `lightOnly`: the frontend reads `lightOnly` from
    `mail.getBody` and asks for `theme=light` when it wants to.
- **Headers (200).**
  - `Content-Security-Policy: sandbox allow-same-origin allow-popups allow-popups-to-escape-sandbox;
    default-src 'none'; script-src 'none'; img-src 'self' data:; style-src 'unsafe-inline';
    font-src 'self' data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'` (exactly, `RENDER_BODY_CSP`).
    The `sandbox` directive keeps the page inert when the URL is opened directly in a tab.
  - `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store, no-transform` (`no-transform` keeps a
    proxy such as Cloudflare's email obfuscation from rewriting addresses into `[email protected]`),
    `X-Frame-Options: SAMEORIGIN` (instead of the app's `DENY`, so the app can frame it).
- **400.** `{ "error": "Invalid message id" }` for a bad id; `{ "error": "Invalid query: ..." }` for a bad
  `theme`, `remoteImages` or `inlineImages`.
- **401.** `{ "error": "Not authenticated" }`, as every session route.
- **404.** `{ "error": "Message not found" }`.
- **500, 503, 504.** As `mail.getBody` (JSON). No prefetch: never 204.
- **Side effects.** As `mail.getBody` (IMAP fetch and DB write of a missing body). No WS event.

Source: none (new). FRONTEND-PLAN D3 (Mail rendering), issue #49.

## mail.getHeaders

`GET /api/mail/messages/:id/headers`

The raw header block, for the "show original headers" dialog.

- **200.** `{ "headers": string, "subject": string | null }`. `headers` is the raw header section
  fetched from IMAP; when the fetch fails or is empty, headers rebuilt from the stored row (From, To,
  Cc, Reply-To, Subject, Date, Message-ID...). `subject` is the stored subject; only when the stored
  one is missing or `"(no subject)"` is it decoded from the fetched headers, and then also saved.
- **400.** `{ "error": "Invalid message id" }`. **404.** `{ "error": "Message not found" }`.
- **500.** `{ "error": "Failed to fetch message headers" }`.
- **Side effects.** IMAP FETCH of the headers; DB write of `subject` in the repair case only.

Source: `backend/src/routes/mail.js:749-794`, `backend/src/services/messageParser.js:451-490`.

## mail.getBcc

`GET /api/mail/messages/:id/bcc`

The Bcc of a draft, for reopening it in the composer. Failing must be an error, never `[]`: saving the
reopened draft would erase its Bcc.

- **200.** `{ "bcc": [{ "name": string, "email": string }] }`. From the stored `bcc_addresses` when
  the row has them (drafts Plimail saved); otherwise parsed from the `Bcc` headers fetched from IMAP
  (40 s limit): every `Bcc` line, encoded words decoded, addresses lowercased, entries without an
  address (`undisclosed-recipients:;`) left out.
- **400.** `{ "error": "Invalid message id" }`. **404.** `{ "error": "Message not found" }`.
- **409.** `{ "error": "This draft changed on the mail server. Refresh the folder and try again." }`
  when the UID now holds a message with another Message-ID (compared without angle brackets,
  whitespace, case). A row without a Message-ID is never answered 409.
- **502.** `{ "error": "Could not read this draft's Bcc recipients from the mail server." }` when the
  headers are empty or the fetch fails.

Source: `backend/src/routes/mail.js:796-834`.

## mail.getReactions

`GET /api/mail/messages/:id/reactions`

The emoji reactions (RFC 9078) to one message, for the single-message view.

- **200.** `{ "reactions": Reaction[] }`: the non-deleted messages of the same account whose
  `in_reply_to` is this message's Message-ID and that are reactions, one per reaction Message-ID
  (INBOX copy preferred), at most 200. Each: `id`, `uid`, `folder`, `account_id`, `message_id`,
  `in_reply_to`, `from_name`, `from_email`, `date`, `is_read`, `reaction_emoji` (string). Reactions
  whose emoji is still unknown after a best-effort read are left out. `{ "reactions": [] }` when the
  message has no Message-ID. A deleted target is still answered (the lookup ignores `is_deleted`).
- **400.** `{ "error": "Invalid message ID" }`. **404.** `{ "error": "Message not found" }`.
- **500.** `{ "error": "Failed to load reactions" }`.

Source: `backend/src/routes/mail.js:359-386`.

## mail.getAttachment

`GET /api/mail/messages/:id/attachments/:part[?inline=1]`

One attachment's bytes, as a download, or inline for the reading pane's preview.

- **Params.** `part`: the attachment's `part` from the body's list, URL-encoded.
- **Query.** `inline`: absent, or `1` for the preview (below). Any other value:
  `400 { "error": "Invalid inline flag" }`.
- **200.** The decoded bytes. `Content-Type`: the attachment's type, or `application/octet-stream`.
  A client whose `Accept` names `application/octet-stream` and neither the attachment's type nor a wildcard gets
  `application/octet-stream`: that is what a client generated from the contract asks for, and it refuses any other.
  `Content-Disposition: attachment; filename="<ascii>"; filename*=UTF-8''<encoded>` where the name has
  slashes replaced by `_`, control and bidi characters removed, at most 255 characters, `attachment`
  when empty; the ASCII form replaces non-ASCII, `"` and `\` by `_`. `Content-Length` set.
  Stricter than the old backend on purpose (the bytes are the sender's, served under Plimail's
  origin): `Content-Security-Policy: sandbox; default-src 'none'; base-uri 'none'`, `X-Content-Type-Options: nosniff`
  and `Cross-Origin-Resource-Policy: same-origin` on every answer, and an active type (HTML, XHTML,
  SVG, XML, XSL, CSS, JavaScript or any `*script` type, or a malformed one) is served as
  `application/octet-stream`, so a `<script src>` or `<link>` can never load it. The frontend reads
  the type from the body's list and sniffs the bytes for its viewer, never from this header. The
  ZIP (`mail.getAttachmentsZip`) and the raw source (`mail.getRaw`) carry the same headers.
- **Errors from the mail server.** The message is no longer at that UID (moved or deleted since the
  row was read): `404 { "error": "Attachment not found" }`. The mail server cannot be reached or is
  too slow: `503` or `504`, as `mail.getBody` answers, never a bare 500.
- **Inline preview (`inline=1`).** New, not in the old backend. A file served inline is a document of
  Plimail's origin, and the PDF viewer's iframe cannot carry a `sandbox` attribute (Chromium then shows an
  error page instead of the PDF), so only types that can hold no script are served inline:
  - **Allowlist.** The attachment's type in the body's list (parameters dropped, case ignored) must be
    `application/pdf`, `image/png`, `image/jpeg` (`image/jpg` and `image/pjpeg` are taken as it),
    `image/gif`, `image/webp` or `image/avif`. Anything else, SVG, HTML, `*+xml`, `text/*` and BMP
    included: `415 { "error": "Not previewable" }`, decided before any IMAP connection. The frontend then
    offers the download (the same URL without `inline`).
  - **Magic bytes.** The fetched bytes must start like the allowlisted type: `%PDF-`; PNG signature
    `89 50 4E 47 0D 0A 1A 0A`; JPEG `FF D8 FF`; `GIF87a` or `GIF89a`; `RIFF` then `WEBP` at offset 8; an
    ISO BMFF `ftyp` box whose major or compatible brand is `avif` or `avis`. Otherwise
    `415 { "error": "Not previewable" }`: the sender's declared type is not trusted alone.
  - **200.** The bytes, with `Content-Type` set by the server to the allowlisted type (never the
    sender's string, no parameters), `Content-Disposition: inline; filename="<ascii>";
    filename*=UTF-8''<encoded>` (same cleaned name as the download), `Content-Length`,
    `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`,
    `Cache-Control: private, no-store`, and
    `Content-Security-Policy: default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; sandbox; frame-ancestors 'self'`
    (the browser's own image document and nothing else, an opaque origin, framed only by Plimail).
    Chromium's PDF viewer renders under this header, `sandbox` included, top level and in an iframe
    without a `sandbox` attribute (checked in Chromium 159); only the iframe attribute breaks it.
  - The 400, 404, 413 and 500 answers are the download's; ownership comes first (INV-24): another user's
    message is `404 Message not found` whatever its attachment's type.
- **400.** `{ "error": "Invalid message id" }`, `{ "error": "Invalid attachment part identifier" }`
  (undecodable `part`), `{ "error": "Invalid inline flag" }`.
- **404.** `{ "error": "Message not found" }`, `{ "error": "Attachment not found" }` (no such part in
  the stored list), `{ "error": "Account not found" }`, `{ "error": "Could not fetch attachment" }`.
- **413.** `{ "error": "Attachment exceeds the 50 MB download limit." }` when its known size is over
  50 MiB (checked before any IMAP connection; size 0 means unknown and passes).
- **415.** `{ "error": "Not previewable" }`, with `inline=1` only (see above).
- **500.** `{ "error": "Failed to fetch attachment" }`.
- **Streaming.** New, not in the old backend (mobile apps). The bytes are never held whole in memory: the
  part is read from IMAP in windows of 1 MiB (`BODY.PEEK[part]<start.length>`, each window its own short
  IMAP lease with the UID, UIDVALIDITY and Message-ID checks of a read, each under the 40 s body fetch
  deadline), and the next window is asked only when the HTTP client has taken the previous one. A slow
  client never holds an IMAP session. A server with BINARY (RFC 3516, part of IMAP4rev2) removes the
  transfer encoding itself; otherwise base64 and quoted-printable are decoded here. A server that refuses
  FETCH BINARY on the part is read without it. An error after the headers were sent cuts the connection
  (the client sees a short body). An engine without windows (`readPartWindow`) falls back to one
  whole-part fetch, as before.
- **Validators.** Every 200 carries `Accept-Ranges: bytes` and a strong `ETag` (a hash of the row id, the
  account, folder, UIDVALIDITY, UID, Message-ID and part: the bytes behind it never change).
  `If-None-Match` naming it (a list, `W/` and `*` accepted): **304** with no body and the same headers.
  No `Cache-Control` on the download (as before); the preview keeps `private, no-store`.
- **Content-Length.** Sent once the decoded size is known: the BODYSTRUCTURE size counts encoded bytes
  and is never used for it. The size is learned from the first stream that reaches the part's end and
  kept in memory (per process, 5000 parts, oldest out). The very first download of a part is therefore
  sent without `Content-Length` (chunked).
- **206 (Range).** One `bytes=` range (`a-b`, `a-`, `-n`) counted in decoded bytes; a multi-range,
  another unit or a malformed header is ignored (200 with the whole file). An `If-Range` that is not the
  ETag also gives the whole file. When the size is not known yet, the part is read once to the end
  without sending it to learn it (one extra IMAP transfer, then remembered). The answer:
  `206`, `Content-Range: bytes <first>-<last>/<size>`, `Content-Length`, the same type, disposition and
  security headers. On a BINARY server the range is read straight from its offset; without BINARY a
  base64 or quoted-printable part is decoded from its start and the bytes before the range dropped. With
  `inline=1`, a range starting after byte 0 checks the magic bytes with a separate read of the first window.
- **416.** `{ "error": "Range not satisfiable" }` with `Content-Range: bytes */<size>`, for a range starting
  at or past the end (or a suffix range of an empty part).

Source: `backend/src/routes/mail.js:912-956`, `backend/src/utils/contentDisposition.js`.

## mail.getAttachmentThumbnail

`GET /api/mail/messages/:id/attachments/:part/thumbnail[?size=128|256|512]`

New, not in the old backend (mobile apps: attachment lists and image grids). A small JPEG of an image
attachment.

- **Params.** As `mail.getAttachment`. **Query.** `size`: the longest side in pixels, one of `128`, `256`
  (default), `512`; anything else: `400 { "error": "Invalid thumbnail size" }`.
- **Order of checks.** Ownership first (INV-24): another user's message is `404 Message not found`.
  Then `404 Attachment not found`. Then, from the stored list and before any IMAP read: a declared type
  other than `image/png` or `image/jpeg` (`image/jpg`, `image/pjpeg` folded): `415 Not thumbnailable`
  (GIF, WebP, AVIF, SVG, PDF and the rest are not made: no permissive pure JavaScript decoder or PDF
  renderer without native code); a stored size over 20 MiB of decoded bytes (the stored size is
  encoded, so a third more is allowed): `413 Image too large for a thumbnail`.
- **Making it.** The part is streamed as for the download and read whole up to 20 MiB (past it: 413).
  The magic bytes must be the declared type (else 415). The width and height are read from the PNG IHDR
  or the JPEG frame header, before decoding: over 24 megapixels is `413` (decompression bomb), without
  decoding anything. Decoding (jpeg-js, pngjs), box scaling and JPEG encoding (quality 80) run in a
  worker thread, one per job, at most 2 at once, 16 waiting; the thread is killed after 10 s (`413`, too
  costly). Transparency is laid over white. A JPEG's EXIF orientation is applied. The result fits in
  `size` x `size`, keeps the aspect ratio and is never larger than the image.
- **Cache.** On disk, in `<tmpdir>/plimail-thumbnails-<uid>` (created mode 0700; a directory owned by
  someone else or a link is not used; nor a directory that cannot be created, as under a read-only root
  file system without a writable `/tmp`: the thumbnails are then kept in memory, 32 MiB at most), files named by a hash of
  the key, 128 MiB in all, least recently used out first, an entry older than 7 days made again. A hit
  reads nothing from IMAP. Concurrent requests for the same thumbnail share one job.
- **200.** The JPEG: `Content-Type: image/jpeg`, `Content-Length`, `Content-Disposition: inline`,
  `ETag` (per attachment and size), `Cache-Control: private, max-age=604800`, and the security headers of
  the download (`nosniff`, `sandbox` CSP, `Cross-Origin-Resource-Policy: same-origin`).
- **304.** `If-None-Match` naming the ETag.
- **404.** `{ "error": "Message not found" }`, `{ "error": "Attachment not found" }`,
  `{ "error": "Could not fetch attachment" }`.
- **413.** `{ "error": "Image too large for a thumbnail" }`.
- **415.** `{ "error": "Not thumbnailable" }` (type, magic bytes, or an image the decoder refuses).
- **500.** `{ "error": "Failed to make the thumbnail" }` (IMAP failure).
- **503.** `{ "error": "Thumbnails are busy, try again shortly" }` with `Retry-After: 5`, when 16 jobs
  already wait, or when 32 more requests of this user already wait for one of their 4 slots. A user's
  request takes one of the 4 slots before the image is read from IMAP; past them it waits (holding no
  image) and goes on in order when one frees up, so a reader that asks for every thumbnail of a message at
  once gets them all, and one user cannot make everyone else get 503 (the queue is shared by the
  instance). A request for a thumbnail already being made joins that job.

Source: none (new route).

## mail.getAttachmentScan

`GET /api/mail/messages/:id/attachment-scan`

New, not in the old backend. "Analysé par Plimail": what each attachment's name and bytes say about it, for
the reading pane's badges and the question before a download. A heuristic run on the server, not an
antivirus: it reads names, magic bytes and container headers, runs nothing, and sends nothing anywhere.

- **Params.** `id` as the other message routes. Not under `/attachments/:part`, where `attachment-scan`
  would be read as a part.
- **Order of checks.** Ownership first (INV-24): another user's message is `404 Message not found`, before
  any IMAP read.
- **200.** `{ "attachments": [{ "part", "verdict", "reasons", "scanned" }] }`, one entry per attachment of
  the body's stored list, in its order (`[]` when there is none). `reasons` are listed in the order below,
  each at most once.
- **Reasons.** From the name, always (the name without direction controls, without the spaces and dots
  Windows drops at its end; the last extension, lower case):
  - `dangerousExtension`: the last extension is in the BLOCK tier of the risky list
    (`packages/imap/src/body/riskyExtensions.ts`: `exe`, `scr`, `js`, `bat`, `msi`, `iso`, `lnk`...).
  - `riskyExtension`: the last extension is in the WARN tier (`html`, `svg`, `docm`, `xlsm`, `rtf`...).
  - `doubleExtension`: a BLOCK or WARN extension right after a document, image, media or archive one
    (`pdf`, `docx`, `jpg`, `mp4`, `zip`...), padding spaces and dots between them tolerated
    (`facture.pdf.exe`, `facture.pdf      .exe`, `facture.pdf..exe`).
  - `hiddenName`: bidirectional controls or marks in the name (U+061C, U+200E, U+200F, U+202A to U+202E,
    U+2066 to U+2069), which make it read as something else on screen.
  - `macros`, by name: a macro-enabled Office extension (`docm`, `dotm`, `xlsm`, `xltm`, `xlam`, `pptm`,
    `potm`, `ppam`, `ppsm`, `sldm`).

  From the bytes, when they were read:
  - `typeMismatch`: the extension promises magic bytes the file does not have: `%PDF-` within the first
    KiB for `pdf`; a ZIP for the OOXML, OpenDocument, `epub`, `zip`, `jar` and `apk` extensions; an OLE
    compound file for `doc`, `xls`, `ppt` and their templates and `msg`; the signatures of `png`, `jpg`,
    `gif`, `rar`, `7z`, `gz`. An extension not listed promises nothing; an empty file is not checked.
    Not added when the bytes are a program (`executableContent` says more).
  - `executableContent`: a Windows PE (`MZ`, then `PE\0\0` where the DOS header points, or the DOS stub's
    message), an ELF or a Mach-O, under a name whose extension is neither in the BLOCK tier nor a native
    code one (`so`, `dylib`, `sys`, `bin`...).
  - `macros`: a `vbaProject.bin` entry in a ZIP, or a `_VBA_PROJECT` stream name in an OLE file.
  - `encryptedArchive`: a ZIP entry with the encryption bit (general purpose flag bit 0); a RAR 4 with
    encrypted headers or an encrypted file; a RAR 5 with an archive encryption header or a file encryption
    record; a 7z whose header (where the start header points) names the AES coder `06 F1 07 01`. A 7z
    whose header is itself compressed hides its coders and is not seen as encrypted. Its content could not
    be checked, which is what the reason says.
  - `encryptedDocument`: an OOXML extension over an OLE file holding `EncryptedPackage` (an Office file
    saved with a password). Without `EncryptedPackage` it is a `typeMismatch`.
  - `archiveExecutable`: a ZIP with an entry whose last extension (folders and end padding dropped) is in
    the BLOCK tier. Not for `epub` (books carry scripts by design). Only the first level is read.
  - `pdfScript`: a PDF naming `/JavaScript`, `/JS`, `/OpenAction`, `/AA` or `/Launch`, as a whole name
    (`/JSON` is another name), `#xx` escapes decoded (`/J#61vaScript`). Looked for in the file's text and
    in its Flate object streams (`/Type /ObjStm`), at most 256 of them tried, 8 MiB each and 32 MiB in all once
    inflated, a stream that does not inflate counting too.

  A ZIP is read from its central directory (the End Of Central Directory record searched over the last
  64 KiB, ZIP64 read, an archive after other data found from the directory's end), else from its local
  headers. At most 10000 entries. Any bytes are looked at this way, not only those that start as a ZIP
  (a self-extractor, a file with an archive appended). Every reader checks each offset against the
  length and caps its loops: damaged or hostile input gives fewer reasons, never an error.
- **Verdict.** `danger` when a reason is `dangerousExtension`, `doubleExtension`, `executableContent` or
  `archiveExecutable`; else `warn` when there is any reason; else `ok`.
- **`scanned`.** `true` when the bytes were read and checked. `false` when only the name was: a stored
  size over 25 MiB decoded (the stored size counts encoded bytes, so up to a third more plus 64 KiB is
  still read; over it, no IMAP read), bytes over 25 MiB once read, the server not returning the part, a
  failed or timed out fetch (40 s, as a body), a check not finished within 10 s, or past the first 100
  attachments of the message. A failed
  part never fails the answer and never hides the others; it is logged as a warning (message id and part).
  The frontend must show `scanned: false` as "not analysed", never as safe.
- **Reading.** Each part is fetched whole (`fetchParts`), at most 4 parts at once in the process, and
  dropped once scanned. A PDF, and any part over 256 KiB, is scanned in a worker thread.
- **Cache.** In memory, per process: the verdicts of 5000 parts, least recently used out first, keyed as
  the download's ETag (row id, account, folder, UIDVALIDITY, UID, Message-ID, part). Never the bytes. A
  failed fetch is not kept, so the next request tries again. Two requests for the same part at once share
  one fetch.
- **400.** `{ "error": "Invalid message id" }`.
- **404.** `{ "error": "Message not found" }`.
- **500.** `{ "error": "Internal server error" }` (database failure).
- **API tokens.** Allowed with the `mail:read` scope.

Source: none (new route).

## mail.getAttachmentsZip

`GET /api/mail/messages/:id/attachments.zip`

All attachments in one ZIP.

- **200.** `Content-Type: application/zip`, `Content-Disposition` as above with the name
  `<subject, at most 100 chars, or "attachments">-attachments.zip` (a cut never splits an emoji).
  Streamed, the files stored without compression, `Content-Length` known. The 150 MB total is checked first, over every known size, then
  attachments over 50 MiB are skipped. Entry names are cleaned like download names (path separators
  become `_`, control and bidi characters removed). Duplicate names get ` (2)`, ` (3)`... before the
  extension (the new backend compares them case-insensitively).
  Parts the server did not return are skipped.
  The 150 MB limit is checked a second time on the bytes really read, part by part (a declared size can
  be wrong): over it, `413` with the same message, nothing sent. Entry names (and download names) also
  replace `:` with `_`, turn `.` and `..` into `attachment`, and get a `_` after a Windows device name
  (`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`, `LPT1-9`, with or without extension: `nul.txt` becomes `nul_.txt`).
- **400.** `{ "error": "Invalid message id" }`, `{ "error": "Too many attachments (max 100)" }`.
- **429.** `{ "error": "A ZIP is already being prepared, try again shortly" }`: one ZIP at a time per user
  (its files are read in memory before the first byte is sent; the slot is per process and freed once they are).
- **404.** `{ "error": "Message not found" }`, `{ "error": "No attachments" }`,
  `{ "error": "Account not found" }`, `{ "error": "Could not fetch attachments" }`.
- **413.** `{ "error": "Total attachment size exceeds the 150 MB ZIP limit." }`,
  `{ "error": "All attachments exceed the 50 MB per-file limit." }`.
- **500.** `{ "error": "Failed to create ZIP" }` (only if nothing was sent yet).

Source: `backend/src/routes/mail.js:836-910`.

## mail.getImage

`GET /api/mail/messages/:id/image?u=<reference>&w=<width>&s=<signature>`

The remote image proxy. The body route rewrites allowed remote images to this URL so the sender's
server never sees the reader.

- **Query.** `u` (required, at most 8192 chars): the image reference exactly as the message's HTML
  writes it. `w` (optional): shown width, used only when an integer 1..4000. `s`: the signature the body
  route wrote with the URL (an HMAC of user, message and reference under a key derived from
  `ENCRYPTION_KEY`, new backend); a reference without the right one answers `404` and nothing is fetched,
  so only a URL the server served with the images allowed loads. `s` is declared in openapi.json (at most
  64 chars) so that the apps' generated clients send it back: an app that loads the image itself, with its
  device token, passes `u`, `w` and `s` exactly as the body wrote them.
- **Rules.** Only a reference present in that message's stored HTML (or in the HTML as served) is
  fetched; it is not an open proxy. The fetch refuses private and reserved addresses on every redirect
  and plain HTTP, sends no cookie and no referrer, must start answering within 8 s and finish within
  15 s, at most 10 MiB, at most 6 fetches at once per user. Only raster images recognized by their
  bytes are served (never SVG), resized to `w` when given.
- **200.** Image bytes, `Content-Type` from the sniffed type, `Cache-Control: private, max-age=2592000,
  immutable`, an `ETag`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src
  'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer`.
- **304.** Same headers, no body, when `If-None-Match` equals the ETag.
- **`remoteImages: never`** (user preference, see `mail.getBody`): `404`, nothing fetched, not cached
  as a failure (new backend).
- **Errors have no body.** `400` (bad id, missing or too long `u`), `404` (message or reference not
  found, or upstream 404/410), `413` (too large), `415` (not a raster image), `502` (upstream failed).
  Fetch failures carry `Cache-Control: private, max-age=600` and are remembered for that time.

New backend: images are not resized yet (no image library in the workspace), `w` only takes part in
the cache key and the ETag. Recent images are kept in memory (32 MiB); the old backend kept a disk cache.

Source: `backend/src/routes/mail.js:958-1034`, `backend/src/services/imageProxy.js:1-120`.

## mail.getInlineImage

`GET /api/mail/inline/:hash?s=<signature>`

New route (no old-backend equivalent). One image of a stored body (`mail_inline_images`). `mail.getBody` and
`mail.renderBody` write this URL with `inlineImages=url`. It names the image, not the message: all the mails of
a user that hold the same logo give the same URL, so a browser downloads and keeps it once.

- **Auth.** Session, and the signature. Not open to API tokens, and refused behind the screen lock, as
  `mail.getImage`.
- **`:hash`.** The sha256 of the image, 64 lowercase hex digits. **`s`.** An HMAC of user and hash under a key
  derived from `ENCRYPTION_KEY` for this use only (a signature of `mail.getImage` is not one). The body routes
  give one only for an image a stored body of that user holds, never for a reference the sender wrote.
- **200.** Image bytes, `Content-Type` from the first bytes (raster types only, never SVG), `Content-Length`,
  `Cache-Control: private, max-age=31536000, immutable`, an `ETag`, `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`,
  `Referrer-Policy: no-referrer`.
- **304.** Same headers, no body, when `If-None-Match` equals the ETag.
- **401.** `{ "error": "Not authenticated" }`, as every session route.
- **404.** No body, `Cache-Control: no-store`. One answer for a missing or wrong signature, a malformed hash and
  an image the table does not hold: the table is shared by all users, so the route never says which images exist.

Source: none (new).

## mail.getRawMessage

`GET /api/mail/messages/:id/raw.eml`

The message source exactly as the server stores it ("Download .eml").

- **200.** `Content-Type: message/rfc822`, `Content-Disposition` as above with
  `<subject, at most 80 chars, or "message">.eml`, `Content-Length`.
- **400.** `{ "error": "Invalid message id" }`.
- **404.** `{ "error": "Message not found" }`, `{ "error": "Account not found" }`,
  `{ "error": "Could not fetch message source" }`.
- **413.** `{ "error": "Message source exceeds the 150 MB download limit." }`: before any fetch when the
  stored attachment sizes already add up to more than 150 MiB, else once the fetched source is over it.
  New: the old backend had no cap (the source is buffered whole before it is sent).
- **429.** `{ "error": "A message source is already being downloaded, try again shortly" }`: one source
  download at a time per user (in memory, per process), as the ZIP. New.
- **500.** `{ "error": "Failed to fetch message source" }`.

Source: `backend/src/routes/mail.js:1036-1063`.

## search.messages

`GET /api/search?q=<query>&accountId=<uuid>&folder=<path>&limit=<n>&offset=<n>&window=<id>`

Message search with operators.

- **Rate limit.** 60 requests per minute per user, shared with `search.contacts`. Over it:
  `429 { "error": "Too many search requests. Try again shortly." }` with `Retry-After` in seconds.
- **Query.**
  - `q`: the search text. Empty or blank: `200 { "messages": [] }` (no `query` key). Over 500
    characters after trimming: `400 { "error": "Search query too long" }`.
  - `accountId`: one account (same fallback to the unified scope as the list).
  - `folder`: exact folder path to search in, used when `q` has no `in:`.
  - `limit`: default 50, clamped to 1..200. `offset`: default 0.
- **Operators** (case-insensitive name, value lowercased, quotes allowed `from:"John Smith"`, a leading
  `-` negates; a negated condition also matches rows where the column is null):
  - `from:` sender name or address contains. `to:` To or Cc (name or address) contains.
    `subject:` subject contains.
  - `label:<name>` / `label:"two words"`: new backend only. Messages carrying the user's label of that name
    (case and accents ignored); `-label:<name>` the others. See `specs/api/labels.md`.
  - `has:attachment` / `has:attachments`. `is:unread`, `is:read`, `is:starred` (other values ignored).
  - `after:<date>` (date at or after), `before:<date>` (strictly before); unparsable dates ignored.
  - `in:<name>`: folder whose path equals `<name>` or ends with `/<name>`, case-insensitive; `in:all`
    searches every folder. `in:` wins over the `folder` parameter; negation ignored.
- **Free text.** Up to 10 words or quoted phrases (`"two words"` is matched as a whole); words of 1
  character are ignored. Every word must be contained in the subject, the sender name or address, the
  snippet or the first 50 000 characters of the body text, ignoring case and accents (`eleve` finds
  `élève`), in any script (a Chinese or Japanese word is found inside a sentence without spaces). An
  English word of 4 letters or more also matches through its stem (`invoices` finds `invoice`).
  `-word` must match none. `from:`, `to:` and `subject:` ignore accents too.
- **Engine.** The query language and the WHERE clause are the engine's (`planSearch` in
  `packages/imap/src/search`), on the folded text of the core search functions migration,
  backed by the trigram index `idx_messages_search_trgm` (and one each for the subject, the sender and the
  recipients), built in the background at startup. Until
  it is built, search is correct but slower. A body never fetched is not searched.
  The newest 500 mails are read first: a common word fills the page there. Otherwise the share of them that matched says
  whether reading further back is shorter than every mail the index names (`findPage`). A search has 10 s in all.
- **A search nobody waits for stops.** When the client closes the request, the query is cancelled in PostgreSQL
  (`pg_cancel_backend`), whatever leg it was in. `window` is a random id of the window and of the place it searches from
  (at most 80 characters): a newer search of the same user with the same `window` stops the one before, answered
  `409 { "error": "A newer search took its place", "code": "search_replaced" }`. Another tab or a phone has another id, or
  none, and is left alone. Neither is logged. `search.contacts` stops with its request too.
- **No condition.** When neither an operator nor a word gives a condition (for example `q=in:inbox`):
  `200 { "messages": [], "query": "<q>" }`.
- **Scope.** Deleted rows excluded. Without a folder scope (no `in:` and no `folder`), messages in trash
  folders (special use `\Trash`, or a name containing `trash` or `deleted`) are excluded.
- **200.** `{ "messages": SearchResult[], "query": "<q as sent, untrimmed>" }`, newest first. Fields:
  column `S` of the field table.
- **By meaning.** When the semantic index is on and its model loads (`PLIMAIL_SEMANTIC`, specs/search-semantic.md),
  a query with words also reads the messages nearest in meaning (any language) inside the same scope and
  operators, and the page is cut from both lists fused by rank (RRF) instead of newest first. The shape of the
  answer does not change. Without the model, or with `PLIMAIL_SEMANTIC=0`, the search is the full-text one above.
- **200 empty.** `{ "messages": [] }` when the user has no account in scope.
- **500.** `{ "error": "Search failed" }`.
- **503.** `{ "error": "Search took too long. Try a more specific query." }` when Postgres cancels the
  query past its timeout (10 s, `statement_timeout` local to the search's transaction, so the pooled
  connection is not held): `SearchTimeoutError`, from the API's search or the engine's. New, the old
  backend had no timeout. The frontend shows its own text on any 503.

Source: `backend/src/routes/search.js:1-268`.

## search.contacts

`GET /api/search/contacts?q=<text>`

Recipient autocomplete in the composer.

- **Query.** `q`: fewer than 2 characters after trimming gives `{ "contacts": [] }`; over 100:
  `400 { "error": "Query too long" }`. Same rate limit as `search.messages`.
- **200.** `{ "contacts": [{ "email": string, "name": string | null }] }`, at most 10, matching `q`
  in name or address (contains, case-insensitive), in this order: contacts the user wrote to or created
  (by send count, then last sent), then auto-collected contacts, then senders of the user's messages
  that are not contacts, skipping bulk mail and `noreply`, `no-reply`, `donotreply`, `mailer-daemon`,
  `notification(s)`, `bounce*` addresses. `{ "contacts": [] }` when the user has no enabled account.
- **500.** `{ "error": "Failed to fetch contacts" }`.

Source: `backend/src/routes/search.js:270-350`.

## Known differences

Deliberate or accepted differences from the old backend, found by the route-by-route audit (#25). The
front does not depend on any of them.

- **Body repair (getBody).** Unresolved `cid:` references and old `http://` images go through the 8 s
  repair with the stored body as fallback, as written above; the old route sent those bodies to the
  full 40 s fetch (503/504/500 on failure, prefetch verdict `later`). Legacy rows only.
- **Stored body writes (getBody).** Serving a stored body rewrites nothing: the new sanitizer does at
  store time what the old route patched at serve time. A stored `''`, or a body of attachments only,
  counts as stored (S/MIME), where the old route fetched again. The snippet of a fetched body is
  built from its text part only.
- **Prefetch and user activity: closed.** `prefetch=1` passes `fetchBody(ref, { background: true })`, so a
  hover prefetch no longer counts as user activity in the engine. getBcc no longer marks activity.
- **Reactions with an unknown emoji** are not read from the server again (V1.1; the new sync always
  stores the emoji with the reaction).
- **Threads.** Rows without a Message-ID are kept one by one (the old `DISTINCT ON` merged them), and a
  null date sorts last.
- **Search.** Null dates sort last; `%` and `_` in a word match themselves; `to:` matches one address
  entry, not the JSON text, and To or Cc that is not a JSON array counts as no recipient (no error).
  Free words are substrings of the folded text (accents and case ignored, any script) instead of the
  old full-text match, so `inv` finds `invoice` and a stop word like `the` is searched too; a quoted
  phrase is one term (the old route split it and kept the quotes); the body is searched up to 50 000
  characters (old: 600 000); a search over 10 s is a 503 (old: no limit). Contact suggestions lowercase addresses, filter bulk mail per message and
  use a broader machine-address pattern.
- **Input strictness.** A repeated query key, `remoteImages=0`, `original=true` or an empty
  `accountId` is a 400 (the old routes ignored them). A non-UUID account id on listFolders is 404 (old:
  500). An undecodable attachment `part` is 404 `Attachment not found` (Hono decodes once and never
  throws). The control-character check of `folder` runs after the `sort` and `dir` checks.
- **Dark-scheme CSS** is blocked or proxied with the rest of the body, then split out (the old route
  split it first and left it as stored). Relative image and CSS URLs are dropped (see getBody,
  "Local references").
- **Rendering (found by the render differential, G2).** An encoded-word whose base64 is invalid
  (`=?UTF-8?B?not base64!?=`) stays as written in the subject, where the old route showed the decoded
  noise. In a `multipart/mixed` message the inline parts are concatenated in order (RFC 2046) into
  `html.text`, `text` and the snippet, where the old route took the HTML alone and the last text part.
- **Raw source.** A zero-byte source is 404 `Could not fetch message source` (old: an empty file).

## mail.newsletters

The page that lists who writes mailing-list mail and lets the person leave. Source: `apps/api/src/mail/newsletters.ts`.
Both routes need a session, are closed to API tokens, and share a budget of 60 calls a minute per user (429 with
`Retry-After`). Neither asks anything of a third party.

`GET /api/mail/newsletters`.

- 200 `{ "senders": [...], "truncated": boolean }`: one entry per account and sender address (lower case) of the mails
  of the last 90 days that carry `List-Unsubscribe`, in the user's enabled accounts, not deleted, outside Junk, Sent
  and Drafts. `count` and `read` leave Trash out, and a mail in two folders counts once. A sender whose mails are all
  in Trash is listed only when something was done with it. At most 300, `truncated` when there are more: those with a
  state first, then by unread mails.
- Discussion lists (`List-Post` with a `mailto:`) are left out. `list_id` and `list_post` are kept at sync since
  migration 0109; for the mail of before, one call reads again the headers of the last mail of up to 20 senders, from
  the mail server, and keeps them.
- `method`, from the headers of the last mail alone: `one-click`, `page` (`site` is its host), `mail`, or `none`
  (no https link nor mailto, or `sender_failed`, then `doubtful`). `unchecked`: the sender is neither vouched for nor
  forged. `recipients`: To, Cc and delivery addresses of the last mail.
- `state`, `stateAt`: what `mail.unsubscribe` and `mail.unsubscribeDone` did with this sender (table
  `newsletter_senders`). A `done` keeps its date for 10 days, whatever is tried again. `writesAgain`: days between
  `done` and a mail received more than 10 days after it. A done sender with no mail left stays for 90 days
  (`count` 0, `lastMessageId` null).
- `blocked`: the address is on the user's block list.

## mail.newsletterMessages

`GET /api/mail/newsletters/messages?accountId=&address=&to=archive|trash`: the mails of one sender that the list
counts and that can still go there, newest first, at most 500. The client moves them with `mail.bulkArchive` or
`mail.bulkDelete` and asks again.

- 200 `{ "ids": [...] }`. Never a mail of Trash (deleting it again would erase it); `to=archive` also leaves out the
  archive.
- 400 `accountId, address and to required`. 404 `Account not found`.
