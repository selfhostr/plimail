# Labels API

New backend only (the old backend has the five categories and the star, nothing free-form). A label is a
free-form tag a user creates, names, colours and puts on any number of messages. It is carried as an **IMAP
keyword** on the server, so it survives a resync and shows in other clients that display keywords. A folder
that cannot keep a keyword refuses the label, and the API says so: nothing is kept in Plimail alone. The five
categories (`specs/api/categories.md`) and the star are unchanged and independent.

Contract: `packages/contract/src/api/labels.ts` (`labelsRoutes`). Mounted at `/api/labels`. Every route
needs a session (`401 { "error": "Not authenticated" }` otherwise) and a mutating one `X-Requested-With`.
Errors are `{ "error": string }`.

## Model

- A label: `id` (a UUID), `name` (1 to 50 characters, trimmed, no control character; unique per user, case
  and accents ignored), `color` (`#rrggbb`, lowercase; a new label without one takes the next of a fixed
  palette), `keyword`, `created_at`. At most 100 per user. Labels belong to the user, not to an account: one
  label is used on mail of every account.
- **No table of its own.** The list is `users.preferences.mailLabels`, an array of those objects, oldest
  first, written under a `FOR UPDATE` lock on the user row. `PATCH /api/auth/preferences` cannot write the
  key (it keeps known keys only). An entry that is not well formed is ignored on read. It goes with the user
  in a backup, like every preference.
- `keyword`: `$plimail_` and 12 lowercase hex characters, chosen once at creation and never changed, so a
  rename or a recolour touches no message. The name lives in Plimail: another mail client sees the opaque
  keyword, not the name.
- A label is **on** a message when the message's synced IMAP flags (`messages.flags`) contain the label's
  keyword. The `labels` array of a message row is the ids of the labels that are on it, oldest label first.
- **Reading keywords from IMAP.** Nothing extra is fetched: the engine's sync already stores every server
  flag, keywords included, in `messages.flags` (`FETCH FLAGS`, CONDSTORE when offered). A keyword set by
  another client shows on the next sync, and one removed there goes away. No extra IMAP connection exists
  for labels: writes go through `MailEngine` (`setKeywords`, the connection pool the flag writes use).
- **Where a keyword can be kept.** After selecting the folder, the engine reads the mailbox's
  `PERMANENTFLAGS`: `\*` (any keyword), or the keyword named explicitly, means it can be stored. Otherwise,
  or when the server sent no `PERMANENTFLAGS` at all, the folder is `unsupported`: nothing is stored and the
  message fails with that reason (a keyword a server silently drops would look stored and vanish; a label
  kept in Plimail alone would be lost on a resync and unseen by other clients).
- The engine checks UIDVALIDITY and Message-ID before the STORE, as for any flag (a ref that no longer names
  its message is refused and never touched).

## labels.list

`GET /api/labels`. `200 { "labels": Label[] }`, oldest first. `Label`: `{ id, name, color, keyword,
created_at }`.

## labels.create

`POST /api/labels`. Body `{ name, color? }`. `201 { "label": Label }`. `400` invalid name or colour, or 100
labels already. `409 A label with this name already exists`.

## labels.update

`PATCH /api/labels/:id`. Body `{ name?, color? }`, at least one. `200 { "label": Label }`. `400` invalid,
`404 Label not found` (also for a label of another user or a malformed id), `409` the name is taken.

## labels.delete

`DELETE /api/labels/:id`. `200 { "ok": true }`, `404 Label not found`. Removes the label. The keyword
**stays** on the server's messages: nothing names it any more, and stripping it would be a STORE on every
message that ever carried it. A later label never reuses it (keywords are random).

## labels.apply

`POST /api/labels/apply`. Body `{ ids: uuid[1..500], add?: uuid[0..20], remove?: uuid[0..20] }`, at least one
label in `add` or `remove`, none in both (`400`). `404 Label not found` when a label is not the user's.

For the user's live messages among `ids`:

1. `add`: one `setKeywords` per folder. A message the server confirmed gets the keywords in its row's
   `flags`.
2. `remove`: only messages whose flags hold one of the keywords are sent to the server; a confirmed one
   loses them from its row's `flags`. A message that failed the `add` is not sent.
3. `message_flags` goes out on the WebSocket with `changes: [{ id, labels }]` for the changed rows.

`200 { ok: true, updated: id[], failed: [{ id, reason }] }`. A message can be in both when the addition went
through and the removal did not. `reason`: `not_found` (not the user's, or deleted), `unsupported` (the
folder cannot keep keywords: the UI says the server does not accept labels there), `imap` (the server did
not confirm: the row is not written, so the list never shows a label the server lacks), `changed` (the UID
no longer names that message). There is no durable retry: the caller shows the failure.

## Filters

- `GET /api/mail/messages?label=<id>`: that label's rows (`specs/api/mail-read.md`). With no `folder`, every
  folder of the scope but Trash and Junk, each message once (as the Suivis list); with one, that folder only.
  No index serves it: the rows of the scope are scanned for the keyword.
- `GET /api/search?q=label:name`: `label:name` or `label:"two words"` (case and accents ignored),
  `-label:name` for the others, combinable with the other operators. It is handled by the API, ahead of the
  engine's query language.

## Not in this slice

Per-label unread counts in the sidebar, label rules (a Sieve or inbox rule that labels), the mobile apps
(iOS and Android show `labels` of a row and filter by `label` in a later step), labelling a whole thread in
one call (the client sends the thread's message ids), stripping the keyword from the server on delete, a
Plimail-only fallback for servers without keywords (it would need a table, hence a migration).
