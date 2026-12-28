# API: remote CardDAV address books (V1.1)

Scope: `/api/address-books`, the address books a user keeps on a CardDAV server of their own (Nextcloud,
Radicale, Fastmail, ...), read and written through `packages/carddav`. Not to be confused with the CardDAV
**server** Plimail serves at `/carddav` (specs/api/contacts.md) or the local contacts of `/api/contacts`.

Source: none. The old backend had no CardDAV client: `backend/src/routes/carddav.js` is the server side,
`backend/src/routes/contacts.js` the local contacts, and `frontend/src/utils/api.js` calls no route of this
file. These routes are new, additive, and called by no frontend today (the frontend plan lists the contacts
page as "later"). Their shapes follow the calendar routes (specs/api/calendar.md) and the models of
`packages/carddav`.

## Conventions

- Auth: session cookie, else `401 { "error": "Not authenticated" }`. Writes need `X-Requested-With` like
  every other write (CSRF guard).
- Errors are `{ "error": string }`, some with a `code` the front tells apart: `conflict` (409),
  `read_only_book` (400), `carddav_read_only` (503).
- Fields are camelCase. Timestamps are ISO strings.
- Ownership (INV-24): every id (account, address book, contact) is resolved by a row filtered on the session's
  user. Another user's id, or a malformed one, answers `404 { "error": "Not found" }` and no CardDAV request
  leaves.
- Storage: `carddav_accounts` (password encrypted with `ENCRYPTION_KEY`, as CalDAV), `carddav_books` (one per
  address book the server lists, with the `SyncState` of `packages/carddav` stored as is) and `carddav_cards`
  (the vCard text as the server sent it, its etag, and a summary for lists and suggestions). Migration
  `0008_carddav_address_books` (apps/api); the old backend ignores the three tables after a rollback.
- Host policy: the one of the calendar accounts. The server URL is http(s); plaintext HTTP only to a private
  address and only when the admin allows private hosts (`allow_private_hosts`); the host must pass the admin
  host policy. The client checks again at every connection (pinned IP, redirects included) and sends the
  password to the server URL's origin only.
- No WebSocket event. A sync runs when an account is added (in the background), on
  `addressBooks.syncAccount`, and on its own every 15 minutes (see "Periodic sync" below).
- Text inputs (`RemoteContactInput`, account `name`, `serverUrl`, `username`) refuse any control character
  (`\x00`-`\x1f`, `\x7f`): `400 { "error": "Invalid body: ..." }`, nothing sent. Leading and trailing white
  space (line breaks included) is trimmed first.
- Errors: the messages of the CardDAV client (`packages/carddav`) and of the sync limits are shown as they are;
  anything unexpected is logged and answered with a generic line (`Could not check the CardDAV server`,
  `Sync failed`), never its own message.
- What comes from the server is stored without NUL (Postgres refuses it in text and JSON): vCard text, book
  name and description, etag, sync state. A `%00` in an address is dropped from its key.

### Periodic sync

`apps/api/src/addressBooks/refresher.ts` (`CarddavRefresher`, started and stopped by `main.ts`) looks every
minute for the CardDAV accounts that are due and syncs them one at a time, through the same `AddressBookSync`
as the routes: at most `MAX_PARALLEL_SYNCS` (2) account syncs run in the process, the scheduler takes at most
one of them, so a sync the user asks for always finds a free slot, and an account already syncing is skipped.
Each run is the incremental sync of every book: `sync-collection` (RFC 6578) when the server offers it, else
the ctag and etag listing (`packages/carddav`).

- Interval: 15 minutes after the last successful sync (`CARDDAV_SYNC_MS`). The `syncInterval` preference is
  not used: it is the IMAP poll (15 to 120 seconds), far too often for a CardDAV listing, and a CardDAV
  account has no interval of its own (adding one needs a table, not done).
- Failures (the account's error, or a book's): the wait doubles after each one in a row, from 30 minutes up
  to 6 hours (`BACKOFF_MAX_MS`), and goes back to 15 minutes after a sync that goes through. A sync the user
  asks for that goes through resets the schedule from its time; a cleared error (a new password) makes the
  account due at the next tick.
- Every wait is drawn within 10% of its value (`JITTER`). After a restart, an account already due is synced
  within 5 minutes (`START_SPREAD_MS`, drawn per account), not all at the first tick; one that never synced is
  due at once.
- The schedule is in memory only (no table): a restart starts from `last_sync_at`.
- A removed account is never synced again: the account is read again just before its run, and its schedule is
  dropped at the next listing.
- `CARDDAV_READ_ONLY` does not stop it: a sync only reads.
- Health: every CardDAV account is in `system.health` (`davAccounts`, specs/api/system.md#systemhealth).

### Address book writes switched off

With `CARDDAV_READ_ONLY` on (fails closed: any value but empty, `0` or `false`; the configuration reference (https://selfhostr.io/plimail/docs/configuration/)), the shadow
run never writes to a CardDAV server. `createContact`, `updateContact` and `deleteContact` answer
`503 { "error": "Address book writes are turned off on this server (CARDDAV_READ_ONLY).", "code": "carddav_read_only" }`
after the ownership check and before anything else: nothing is written locally either. The CardDAV transport
refuses every write verb again before any DNS lookup or socket (`apps/api/src/addressBooks/transport.ts`).
If the switch turns on between the route's check and the request, the transport's refusal (kept by the client
as the error's code and cause) answers the same 503, not a 502.
Reads, discovery and sync still work. At boot, `CARDDAV_READ_ONLY_BOOT_LINE` is logged.

### Shapes

`CarddavAccount`:

```json
{
  "id": "uuid",
  "name": "dav.example.org",
  "serverUrl": "https://dav.example.org/",
  "username": "ann",
  "lastSyncAt": "2026-12-02T10:00:00.000Z",
  "lastError": null,
  "bookCount": 1,
  "contactCount": 42
}
```

`AddressBook`: `{ id, accountId, accountName, name, description: string|null, readOnly, contactCount,
lastError: string|null }`. `lastError` says why the last sync of this book failed or left cards out; null when
it went through.

`RemoteContact` (lists): `{ id, bookId, uid: string|null, etag: string|null, formattedName, name, emails,
phones, organization: string|null, categories: string[], hasPhoto }`. `name` is null or
`{ family, given, additional, prefixes, suffixes }`; `emails` and `phones` are `[{ value, types, pref }]`
with `types` lowercased (`work`, `home`, `cell`, ...). The detail adds `photo`: a `data:` URI for an inline
PNG, JPEG, GIF or WebP photo of at most 512 KiB of base64 (`PHOTO_MAX_BASE64`, about 384 KB of image), else
null (`hasPhoto` stays true). A photo given as a link is never fetched nor returned.

`RemoteContactInput` (writes, all optional): `formattedName` (max 500), `name` (null clears it; given parts
replace those parts), `emails` (max 50, each `{ value (1-320), types? (max 5, `[a-z0-9-]{1,30}`), pref? }`),
`phones` (same, value max 100), `organization` (null or empty clears it), `categories` (max 50, each 1-100).
`addresses` (max 20, each `{ street? (multi-line, 500), city?, region? (200), postalCode? (50), country? (200),
types? }`), `birthday` (`YYYY-MM-DD` or `--MM-DD`; null or empty clears it), `note` (multi-line, max 10 000;
null or empty clears it), `photo` (see below; null removes only a photo the detail shows, and the data URI
the detail showed, sent back, keeps the photo unchanged without checking it again).
A field left out keeps the card's value. Everything else on the card (other clients' properties, the group of
a value that is kept) is written back unchanged. With no `formattedName`, it is built from the name, then the
organization, then the first email address.

- A value equal to what the detail showed keeps the card's line as it is, so a client that sends back the whole
  detail loses nothing the detail could not show.
- `addresses` replaces every `ADR` the detail shows. An address equal to one the card had (street, city, region,
  postal code and country, case-insensitive) keeps that line's group (`item1.`) and its PO box and extended
  parts, which the model does not show; an address that matches none takes those of the shown address at the
  same position, if that one is not matched otherwise (an edited postal code keeps the rest). The label lines
  (`X-ABLabel`, `X-ABADR`) of an address that goes are removed with it. An `ADR` the detail does not show (only
  a PO box or an extended part) is kept verbatim. The new lines take the place of the first old one. Addresses
  with every part empty are dropped.
- `birthday: null` removes only a `BDAY` the detail could read; a text or reduced one (`BDAY;VALUE=text:...`,
  `BDAY:1985`) shows as null and is kept.
- `birthday` and `note` equal to what the card has leave its line as written (an Apple birthday without a year,
  `BDAY;X-APPLE-OMIT-YEAR=1604:1604-02-03`, stays so). Otherwise the line is replaced: `BDAY:1980-02-03` /
  `BDAY:--02-03` in a 3.0 card, `BDAY:19800203` / `BDAY:--0203` in a 4.0 one.
- `photo`: a `data:image/(png|jpeg|gif|webp);base64,...` URI of at most `PHOTO_MAX_BASE64` characters of base64,
  whose first decoded bytes are those of the declared type (PNG signature, JPEG SOI, `GIF87a`/`GIF89a`,
  `RIFF....WEBP`). Anything else (SVG, HTML, a link, a type that does not match the bytes) answers
  `400 { "error": "photo must be a data: URI of a PNG, JPEG, GIF or WebP image, at most 524288 characters of base64" }`
  before anything is sent. The card stores it inline (`PHOTO;ENCODING=b;TYPE=PNG:` in 3.0, a `data:` URI in 4.0).

The detail (`RemoteContactDetail`) adds to `RemoteContact`: `photo`, `addresses: [{ street, city, region,
postalCode, country, types }]` (from `ADR`; PO box and extended parts are not shown; an address with every
part empty is left out), `birthday: "YYYY-MM-DD" | "--MM-DD" | null` (the first `BDAY`; `VALUE=text`, an
invalid date or none gives null; a date-time keeps its date; `X-APPLE-OMIT-YEAR` equal to the year gives
`--MM-DD`), `note: string | null` (the first `NOTE`, unescaped). Requested by the new frontend on #49 (no old
backend equivalent: the old one had no CardDAV client).

---

## addressBooks.listAccounts

`GET /api/address-books/accounts`. Auth: session.

200: `[CarddavAccount]`, oldest first. The password is never returned. `contactCount` leaves out the cards that
are not listed (unreadable, or past the size cap), as `addressBooks.list` does.

## addressBooks.addAccount

`POST /api/address-books/accounts`. Auth: session. Body `{ serverUrl, username, password, name? }`.

`mailAccountId` (optional) stands for the password: the mail account's stored password is used, and its username
when `username` is empty. With it: a `password` too is `400 { "error": "Send either a password or a mail account,
not both" }`; an id that is not the user's mail account is `404 { "error": "Not found" }`; an OAuth account or one
without a password is `400 { "error": "This mail account has no password to connect with" }`; a `serverUrl`
whose host is not one the mail password may go to (specs/api/dav-discovery.md#davdiscover, last points) is
`400 { "error": "The mail account's password is only sent to its own servers; type the password for this one",
"code": "mail_password_host" }`, nothing sent. An SRV target outside the mail domain also needs `confirmPassword`, as in
`calendar.addAccount` (400 `mail_password_confirm`, 429 past 5 tries a minute).

- Any of the three missing or empty: `400 { "error": "Server URL, username, and password are required" }`.
- Server URL refused by the host policy: `400` with the reason (`Invalid server URL`, `Server URL must use
  HTTPS.`, ...). A URL with credentials in it: `400 { "error": "Put the username and password in their own fields" }`.
- A new account counts as a sync in the limit of `addressBooks.syncAccount` (10 per user and minute, shared):
  past it, `429 { "error": "Too many syncs, try again in a minute" }` with `Retry-After` (seconds); nothing sent,
  nothing stored.
- The server is asked first (discovery, then the listing of the address book home). Any failure (no answer,
  401, not CardDAV, a redirect to another origin): `400 { "error": <the client's message> }`, nothing stored.
  A server that cannot be reached (refused, reset, timed out) is always
  `400 { "error": "Could not reach the CardDAV server" }`, without the socket reason (logged): the URL may name
  any public host and port, and the reason would tell which ports are open. The old backend appended it.
  An unexpected failure: `400 { "error": "Could not check the CardDAV server" }`.
- 200: the `CarddavAccount`. `name` defaults to the server's host name (trimmed, max 100). The same server and
  username again replaces the password and name and clears `lastError`. The first sync runs in the
  background, so `bookCount` may still be 0.

Sharp edge: the password is checked by the discovery only; a server that lists an empty home is accepted.

Memory bound: `addAccount`, `syncAccount`, `createContact`, `updateContact` and `deleteContact` ask the server,
each answer buffered up to 10 MB and a sync up to 128 MB per book. They run at most 2 at once per user, shared
with the task routes (`apps/api/src/addressBooks/davSlots.ts`); the next one waits for a slot. Account syncs,
background first syncs included, run at most 2 at once in the API process (`MAX_PARALLEL_SYNCS`); a waiting one
already counts as running for the 409 of `syncAccount`.

## addressBooks.updateAccount

`PATCH /api/address-books/accounts/:id`. Body `{ name?, password? }`. A blank name is ignored; a new password
clears `lastError`. 200: the account. Unknown or foreign id: 404.

## addressBooks.syncAccount

`POST /api/address-books/accounts/:id/sync`. Runs a sync and waits for it.

- 200 `{ ok: true, account }` or `{ ok: false, error, account }` (the error is also stored in `lastError`).
  When discovery or the listing fails, `error` is that failure. When books fail, the others still sync (INV-14)
  and `error` is `"<n> address book(s) not synced: <book>: <its error>; ..."` (max 500 characters); each failed
  book keeps its own error in `AddressBook.lastError`. `lastSyncAt` moves only on a run without error.
- A sync of this account already running (the background first sync, or another call): `409 { "error": "A sync is already in progress" }`.
  "Running" is known to the API process only (`isSyncing`); one process serves the app.
- More than 10 syncs started by the user in a minute: `429 { "error": "Too many syncs, try again in a minute" }`
  with `Retry-After` (seconds); nothing sent.
- Sync: discovery, then the address books of the home. A book on another origin is left out. A book the home
  no longer lists is dropped with its cards. Each book is brought up to date with sync-collection, or ctag and
  etags when the server lacks it; a card is removed locally only when the server says it is gone. A book's
  changes and its new sync state are written in one transaction, after the server answered, 50 rows per
  statement and at most 1000 keys per `IN (...)` list.
- Limits (`SYNC_LIMITS`, apps/api/src/addressBooks/sync.ts): a book of more than 20000 cards, or whose stored
  vCards would exceed 64 MB, fails with an error saying so and keeps nothing of that run. One book's sync
  downloads at most 128 MB, listings included (counted across the requests, so the memory of a run is bounded
  before anything is stored); past it the book fails. A vCard over 1 MB is kept as a placeholder (no text,
  left out of lists and counts) so the sync state stays true, and the book's error says how many were left out.
- A route write during a sync (create, update, delete of a card of that book) wins: the sync leaves alone every
  row whose etag changed since it started (or that appeared or went away), and the next sync settles it with
  the server, which has the route's version.

## addressBooks.testAccount

`POST /api/address-books/accounts/:id/test`. Body `{ password? }`. Signs in to the account's own server (never another
one) with that password, or the stored one, and lists its address books. Nothing is saved or synced. 200 `{ ok: true }`
or `{ ok: false, error }`, worded as in `addressBooks.addAccount`. Unknown or foreign id: 404. More than 10 tests a
minute, CalDAV ones included: 429 with `Retry-After`.

## addressBooks.removeAccount

`DELETE /api/address-books/accounts/:id`. 200 `{ ok: true }`; its books and cards go with it (local only,
nothing is deleted on the server). Unknown or foreign id: 404.

## addressBooks.list

`GET /api/address-books`. 200: `[AddressBook]` of every account, by account then name. `contactCount` leaves
out cards that could not be read.

## addressBooks.listContacts

`GET /api/address-books/:id/contacts?q=`. 200 `{ contacts: [RemoteContact], truncated: boolean }` sorted by
name (else first address). `q` (trimmed, max 200, control characters dropped) keeps the cards whose name,
organization, an address or a number contains it, ignoring case and accents; `%` and `_` are plain characters.
The filter runs in SQL on a folded search text stored with the card, and the list stops at 5000 cards by name
(`CONTACTS_MAX`), `truncated` then true. Cards that could not be read are left out. Unknown or foreign book:
404.

## addressBooks.getContact

`GET /api/address-books/contacts/:id`. 200: `RemoteContactDetail`. Unknown, foreign or unreadable: 404.

## addressBooks.createContact

`POST /api/address-books/:id/contacts`. Body `RemoteContactInput`. Header `X-Idempotency-Key` (optional), one UUID per
card, so that a retry does not make a second one: the same card again, as it is now (201), or a 409 `busy`,
`create_changed` or `create_gone`; see [Create keys](calendar.md#create-keys).

- Unknown or foreign book: 404. `CARDDAV_READ_ONLY`: 503. A book the server marks read-only:
  `400 { "error": "This address book is read-only", "code": "read_only_book" }`.
- No name, organization, address or number: `400 { "error": "Give a name, an organization, an email address or a phone number" }`.
- Invalid body: `400 { "error": "Invalid body: ..." }`.
- A refused `photo`: 400 (see Conventions), nothing sent.
- The card is a vCard 3.0 with a new UID (from the key when there is one), written as `<uid>.vcf` with `If-None-Match: *`. 201: the new
  `RemoteContactDetail`. `etag` is null when the server rewrote the card; the next sync fetches it.
- A card already at that address: 409 `conflict`. Any other refusal or network failure: `502 { "error" }`.

## addressBooks.updateContact

`PUT /api/address-books/contacts/:id`. Body `RemoteContactInput` plus `etag` (the one the client read).

- Unknown or foreign card: 404. `CARDDAV_READ_ONLY`: 503. Read-only book: 400 `read_only_book`.
- `etag` is not the stored one, or the stored one is null (the server did not say which version it kept):
  `409 { "error": "This contact changed on the server: sync the address book and try again", "code": "conflict" }`,
  nothing sent.
- The stored card is edited (see Conventions) and written with `If-Match`. The server answering 412: the same
  409, nothing changed. Gone on the server: 404. Other failure: 502.
- A refused `photo`: 400, nothing sent.
- 200: the `RemoteContactDetail` with its new etag.

## addressBooks.deleteContact

`DELETE /api/address-books/contacts/:id?etag=`. Same checks as the update (404, 503, 400 `read_only_book`,
409 when `etag` differs). Deleted with `If-Match`; a 412 is a 409. Already gone on the server counts as
deleted. 200 `{ ok: true }`, the local row removed.

## addressBooks.exportContacts

`GET /api/address-books/:id/export`. Auth: session. Unknown or foreign book: 404 `{ "error": "Not found" }`.

200: every listed card of the book (unreadable and over-cap cards left out, as from the lists), sorted by name,
as one vCard 3.0 document. Headers: `Content-Type: text/vcard; charset=utf-8`,
`Content-Disposition: attachment; filename="<ascii>"; filename*=UTF-8''<book name>.vcf` (control characters,
`/ \ : * ? " < > |` and leading dots removed, at most 100 characters, `contacts.vcf` when nothing is left; the
ASCII form drops accents and turns other characters into `_`), `X-Content-Type-Options: nosniff`,
`Cache-Control: no-store`. Each card is written again by the vCard model as 3.0: the fields Plimail reads are
converted, every other property is copied as stored (a 4.0-only property of a 4.0 card stays as it was).
Reads the synced copy: nothing reaches the CardDAV server, and it works under `CARDDAV_READ_ONLY`.

## addressBooks.importContacts

`POST /api/address-books/:id/import`. Auth: session. Body `{ vcf: string }` (1 to 5 MiB; the route's body limit
is 6 MB, `413 { "error": "The file may be at most 5 MB" }` past it, read only for a signed-in session).

- Unknown or foreign book: 404, nothing sent. `CARDDAV_READ_ONLY`: 503 `carddav_read_only`. Read-only book:
  400 `read_only_book`. These three are answered before the rate limit.
- One import per user at a time: `409 { "error": "An import is already in progress" }`. At most 5 imports per
  user per minute: `429 { "error": "Too many imports, try again in a minute" }` with `Retry-After`.
- No `BEGIN:VCARD` ... `END:VCARD` block: `400 { "error": "This file has no vCard" }`. More than 1000 cards:
  `400 { "error": "At most 1000 contacts per import" }`. Nothing is written in either case.
- Each card, in file order, one request at a time: skipped when it does not parse, is larger than 1 MiB, has no
  name, organization, email address or number, or has a UID the book already holds (synced cards) or an
  earlier card of the file had, or the server answers 412 to `If-None-Match: *` (a card at that address).
  A card without UID gets one derived from the SHA-256 of the book id and the card text (UUID layout,
  version 5), so importing the same file again skips those cards instead of creating them twice. It is written
  again by the vCard model at its own version (unknown properties verbatim), as `<uid>.vcf`, then stored like
  a `createContact`.
- A server failure counts the card as failed and goes on; after 3 failures in a row the import stops and the
  remaining cards count as failed. Nothing imported and at least one failure: `502 { "error" }` with the last
  server message (or 503 when the transport's `CARDDAV_READ_ONLY` refusal was the cause).
- 200 `{ imported, skipped, failed }`. `failed` is not in the frontend's proposal (#49); it is extra, so the
  frontend's schema still parses.

### Deviations from the frontend's proposal (#49, 2026-12-02 13:51Z)

- A read-only book answers 400 `read_only_book` on every write, import included (the convention of the routes
  above), not 503; 503 stays `carddav_read_only`, the server-wide switch.
- `createContact` and `updateContact` answer the full `RemoteContactDetail` (the proposal had the detail on
  create, the list shape on update; the detail is a superset of both).
- `deleteContact` still requires `etag` (400 without it): a delete without precondition could remove a card
  changed elsewhere.
- `importContacts` adds `failed` to its answer, and answers 409 and 429 as described.

## addressBooks.suggest

`GET /api/address-books/suggest?q=&limit=&exclude=`. Recipient autocompletion over the synced cards
(`suggestRecipients` of `packages/carddav`). `q` trimmed, max 200; empty gives `{ suggestions: [] }`.
`limit` 1-50, default 10. `exclude` (repeatable, at most 500 kept): addresses already in the recipient list.
200 `{ suggestions: [{ name, email, uid }] }`, best first, one per address: every word typed must start a
word of the name, organization or address, or appear inside the address; case and accents ignored. SQL keeps
the cards with an address whose search text holds every word typed (at most the first 10 words), at most 500
of them, which are then ranked.
