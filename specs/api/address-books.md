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
- No WebSocket event. No periodic sync: a sync runs when an account is added (in the background) and on
  `addressBooks.syncAccount`.

### Address book writes switched off

With `CARDDAV_READ_ONLY` on (fails closed: any value but empty, `0` or `false`; docs/CONFIG.md), the shadow
run never writes to a CardDAV server. `createContact`, `updateContact` and `deleteContact` answer
`503 { "error": "Address book writes are turned off on this server (CARDDAV_READ_ONLY).", "code": "carddav_read_only" }`
after the ownership check and before anything else: nothing is written locally either. The CardDAV transport
refuses every write verb again before any DNS lookup or socket (`apps/api/src/addressBooks/transport.ts`).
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

`AddressBook`: `{ id, accountId, accountName, name, description: string|null, readOnly, contactCount }`.

`RemoteContact` (lists): `{ id, bookId, uid: string|null, etag: string|null, formattedName, name, emails,
phones, organization: string|null, categories: string[], hasPhoto }`. `name` is null or
`{ family, given, additional, prefixes, suffixes }`; `emails` and `phones` are `[{ value, types, pref }]`
with `types` lowercased (`work`, `home`, `cell`, ...). The detail adds `photo`: a `data:` URI for an inline
PNG, JPEG, GIF or WebP photo, else null. A photo given as a link is never fetched nor returned.

`RemoteContactInput` (writes, all optional): `formattedName` (max 500), `name` (null clears it; given parts
replace those parts), `emails` (max 50, each `{ value (1-320), types? (max 5, `[a-z0-9-]{1,30}`), pref? }`),
`phones` (same, value max 100), `organization` (null or empty clears it), `categories` (max 50, each 1-100).
A field left out keeps the card's value. Everything else on the card (birthday, addresses, notes, photo,
other clients' properties, the group of a value that is kept) is written back unchanged. With no
`formattedName`, it is built from the name, then the organization, then the first email address.

---

## addressBooks.listAccounts

`GET /api/address-books/accounts`. Auth: session.

200: `[CarddavAccount]`, oldest first. The password is never returned.

## addressBooks.addAccount

`POST /api/address-books/accounts`. Auth: session. Body `{ serverUrl, username, password, name? }`.

- Any of the three missing or empty: `400 { "error": "Server URL, username, and password are required" }`.
- Server URL refused by the host policy: `400` with the reason (`Invalid server URL`, `Server URL must use
  HTTPS.`, ...). A URL with credentials in it: `400 { "error": "Put the username and password in their own fields" }`.
- The server is asked first (discovery, then the listing of the address book home). Any failure (no answer,
  401, not CardDAV, a redirect to another origin): `400 { "error": <the client's message> }`, nothing stored.
- 200: the `CarddavAccount`. `name` defaults to the server's host name (trimmed, max 100). The same server and
  username again replaces the password and name and clears `lastError`. The first sync runs in the
  background, so `bookCount` may still be 0.

Sharp edge: the password is checked by the discovery only; a server that lists an empty home is accepted.

## addressBooks.updateAccount

`PATCH /api/address-books/accounts/:id`. Body `{ name?, password? }`. A blank name is ignored; a new password
clears `lastError`. 200: the account. Unknown or foreign id: 404.

## addressBooks.syncAccount

`POST /api/address-books/accounts/:id/sync`. Runs a sync and waits for it.

- 200 `{ ok: true, account }` or `{ ok: false, error, account }` (the error is also stored in `lastError`).
- A sync of this account already running (the background first sync, or another call): `409 { "error": "A sync is already in progress" }`.
- Sync: discovery, then the address books of the home. A book on another origin is left out. A book the home
  no longer lists is dropped with its cards. Each book is brought up to date with sync-collection, or ctag and
  etags when the server lacks it; a card is removed locally only when the server says it is gone. A book's
  changes and its new sync state are written in one transaction, after the server answered.

## addressBooks.removeAccount

`DELETE /api/address-books/accounts/:id`. 200 `{ ok: true }`; its books and cards go with it (local only,
nothing is deleted on the server). Unknown or foreign id: 404.

## addressBooks.list

`GET /api/address-books`. 200: `[AddressBook]` of every account, by account then name. `contactCount` leaves
out cards that could not be read.

## addressBooks.listContacts

`GET /api/address-books/:id/contacts?q=`. 200 `{ contacts: [RemoteContact] }` sorted by name (else first
address). `q` (trimmed, max 200) keeps the cards whose name, organization, an address or a number contains it,
ignoring case and accents. Cards that could not be read are left out. Unknown or foreign book: 404.

## addressBooks.getContact

`GET /api/address-books/contacts/:id`. 200: `RemoteContact` plus `photo`. Unknown, foreign or unreadable: 404.

## addressBooks.createContact

`POST /api/address-books/:id/contacts`. Body `RemoteContactInput`.

- Unknown or foreign book: 404. `CARDDAV_READ_ONLY`: 503. A book the server marks read-only:
  `400 { "error": "This address book is read-only", "code": "read_only_book" }`.
- No name, organization, address or number: `400 { "error": "Give a name, an organization, an email address or a phone number" }`.
- Invalid body: `400 { "error": "Invalid body: ..." }`.
- The card is a vCard 3.0 with a new UID, written as `<uid>.vcf` with `If-None-Match: *`. 201: the new
  `RemoteContact`. `etag` is null when the server rewrote the card; the next sync fetches it.
- A card already at that address: 409 `conflict`. Any other refusal or network failure: `502 { "error" }`.

## addressBooks.updateContact

`PUT /api/address-books/contacts/:id`. Body `RemoteContactInput` plus `etag` (the one the client read).

- Unknown or foreign card: 404. `CARDDAV_READ_ONLY`: 503. Read-only book: 400 `read_only_book`.
- `etag` is not the stored one, or the stored one is null (the server did not say which version it kept):
  `409 { "error": "This contact changed on the server: sync the address book and try again", "code": "conflict" }`,
  nothing sent.
- The stored card is edited (see Conventions) and written with `If-Match`. The server answering 412: the same
  409, nothing changed. Gone on the server: 404. Other failure: 502.
- 200: the `RemoteContact` with its new etag.

## addressBooks.deleteContact

`DELETE /api/address-books/contacts/:id?etag=`. Same checks as the update (404, 503, 400 `read_only_book`,
409 when `etag` differs). Deleted with `If-Match`; a 412 is a 409. Already gone on the server counts as
deleted. 200 `{ ok: true }`, the local row removed.

## addressBooks.suggest

`GET /api/address-books/suggest?q=&limit=&exclude=`. Recipient autocompletion over the synced cards
(`suggestRecipients` of `packages/carddav`). `q` trimmed, max 200; empty gives `{ suggestions: [] }`.
`limit` 1-50, default 10. `exclude` (repeatable, at most 500 kept): addresses already in the recipient list.
200 `{ suggestions: [{ name, email, uid }] }`, best first, one per address: every word typed must start a
word of the name, organization or address, or appear inside the address; case and accents ignored.
