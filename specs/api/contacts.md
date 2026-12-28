# API: contacts and CardDAV

Scope: `/api/contacts` (V1) and the CardDAV **server** mounted at `/carddav` (V1). `contact-groups` is in
`contact-groups.md`; `/api/search/contacts` (autocomplete) belongs to the search spec. Source root: `backend/src/`
of the old backend; `routes/contacts.js`, `routes/carddav.js`, `utils/vcard.js` unless named.

## Conventions

- Auth for `/api/contacts`: session cookie, else `401 { "error": "Not authenticated" }` (`middleware/auth.js`).
- Errors are `{ "error": string }`, except the two image routes, which answer with an empty body on error.
- Data model: one `address_books` row per user (`Personal`, created on demand by the first write), `contacts`
  rows hold the vCard text (source of truth for CardDAV) and denormalized columns for the web UI. Email
  uniqueness is per address book on `primary_email` (lowercased first email), so a duplicate is `409`.
- Field names in responses are **snake_case** (raw column names) while request bodies are camelCase. The front
  reads: `id, uid, display_name, first_name, last_name, primary_email, emails, phones, organization, notes,
  is_auto, send_count, last_sent, etag, created_at, updated_at, has_contact_photo` (list), plus `photo_data`
  and `vcard` (detail only). Timestamps are ISO strings (JSON of a Postgres timestamptz).
- `emails`: array of `{ value, type, primary }` (`type` like `home`, `work`, `other`); `phones`: array of
  `{ value, type }` (`mobile`, ...). Stored as JSON, returned as is. Additional keys are kept.
- No WebSocket event is emitted by contacts or CardDAV. Every write bumps the address book's `sync_token`
  (a new random text), which CardDAV clients see as a changed ctag / sync-token.
- Contacts also come from sending mail (auto-harvest, `is_auto = true`, `send_count`, `last_sent`): that
  code lives in the send path, see the mail-send spec. A manual edit turns `is_auto` to false.

## Port notes for issue #20

Port as is: `utils/vcard.js` (parse and generate vCard 3.0/4.0, `photoContentType`, vCard unfold and escaping,
photo handling: inline data URI kept with a safe type, vCard 3.0 `ENCODING=b` base64 turned into a data URI,
http(s) URL photos dropped). `routes/carddav.js` is a WebDAV server written with plain string XML: port the
behaviour (below) with the same XML shapes; do not introduce a new DAV framework. `services/safeFetch.js`
(pinned-IP fetch) is owned by core. `services/contactGroups.js` is V1.1: in V1 the CardDAV server must
accept and ignore `KIND:group` cards without failing (see `carddav.putCard`).

---

## contacts.list

`GET /api/contacts?q=&limit=&offset=&is_auto=`. Auth: session.

Query: `q` (optional; trimmed; case-insensitive substring over display name, primary email, organization, any
email value, any phone value; `%` and `_` in `q` match themselves, where the old code let them act as LIKE
wildcards), `limit` (integer, default 50, max 500; non-numeric or 0 gives 50), `offset`
(integer >= 0, default 0); a `limit` or `offset` sent twice (`?limit=1&limit=2`) reads as the old route read it,
`parseInt` of its text (`1`), not a 400 (`routes/contacts.js` l. 52-55), `is_auto` (`true` or `false`; anything else, including empty, means no filter).

Response 200 `{ "contacts": [Contact], "total": number }`; `total` ignores `limit`/`offset`. Order: manual
contacts first (`is_auto` false), then by `send_count` descending, then name or email case-insensitively.
List rows carry `has_contact_photo` (boolean) and **not** `photo_data` or `vcard`.

```json
{
  "contacts": [
    {
      "id": "uuid",
      "uid": "uuid",
      "display_name": "Ann Lee",
      "first_name": "Ann",
      "last_name": "Lee",
      "primary_email": "ann@example.org",
      "emails": [{ "value": "ann@example.org", "type": "work", "primary": true }],
      "phones": [{ "value": "+41791234567", "type": "mobile" }],
      "organization": "Acme",
      "notes": null,
      "is_auto": false,
      "send_count": 3,
      "last_sent": "2026-02-01T10:00:00.000Z",
      "etag": "md5hex",
      "created_at": "2026-01-01T10:00:00.000Z",
      "updated_at": "2026-02-01T10:00:00.000Z",
      "has_contact_photo": false
    }
  ],
  "total": 1
}
```

Errors: 500 `{ "error": "Failed to fetch contacts" }`. Source: `routes/contacts.js` 50-117.

## contacts.photo

`GET /api/contacts/photo?email=<address>`. Auth: session. Declared before `/:id` so `photo` is not an id.

Returns the stored photo of the user's contact whose `primary_email` equals the lowercased `email`. Response
200: image bytes with `Content-Type` an allowed image type (anything else is served as `image/jpeg`; stored
`data:` URIs are decoded from base64), `Cache-Control: private, max-age=86400`, weak `ETag` hashing type and
bytes, and the safety headers `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none';
sandbox`, `Cross-Origin-Resource-Policy: same-origin`. A stored value that is not a `data:` URI is treated as
raw base64 JPEG. The new decoding is stricter: it needs `;base64,` and the standard base64 alphabet (the old
code also took base64url and data URIs without the marker) and answers 404 for zero bytes (old: 200 with an
empty body); the front's `<img>` falls back on any error. No 304 on `If-None-Match` (Express sent one).

Errors, all with an empty body: 400 (missing or non-string `email`), 404 (no contact, no photo, or malformed
data URI), 500. Source: `routes/contacts.js` 119-166, `utils/vcard.js` 63-71.

There is no upload route: a photo enters through CardDAV `PUT` only (a web edit never changes it, see
`contacts.update`).

## contacts.gravatar

`GET /api/contacts/gravatar?email=<address>`. Auth: session. Opt-in: the front calls it only when the user
turned on the Gravatar preference.

`email` trimmed and lowercased, max 254 chars, shape `x@y.z`; else 400 with empty body. The server fetches
`https://www.gravatar.com/avatar/<sha256 hex>?d=404&s=80&r=g` through the pinned-IP safe fetch (6 s timeout,
User-Agent `Plimail/1.0`), so the browser never contacts Gravatar. Cache in memory: hits 24 h, misses 6 h, max
2000 entries (oldest evicted). Response 200: image bytes, same headers as `contacts.photo`, the upstream
`Content-Type`. 404 (empty) when Gravatar has none; 502 (empty) on an upstream failure, a non-image type, an empty
body or a body over 512 KiB. 429 (empty, `Retry-After` in seconds) once the user made 120 Gravatar fetches in
the minute: only lookups that miss the cache count, cached answers are always served (new, the old route had no
limit). Source: `routes/contacts.js` 168-214.

## contacts.get

`GET /api/contacts/:id`. Auth: session.

Response 200: the full row of the user's contact: the list fields (without `has_contact_photo`) plus
`photo_data` (data URI string or null) and `vcard` (text). 404 `{ "error": "Contact not found" }` for an unknown
or foreign id. Sharp edge: the old code does not validate the id, so a non-UUID id surfaces as
`500 { "error": "Failed to fetch contact" }` (database cast error). The new implementation answers 404.
Source: `routes/contacts.js` 216-232.

## contacts.create

`POST /api/contacts`. Auth: session.

Body (camelCase): `displayName`, `firstName`, `lastName`, `organization`, `notes` (strings, all optional, empty
becomes null), `emails` (array, default `[]`), `phones` (array, default `[]`). No length limits beyond the
global body limit. `primary_email` is `emails[0].value` trimmed and lowercased (null if none). A body that is a
JSON list reads as `{}` (the old route destructured it), so `[]` answers `A name or email address is required`;
on `contacts.update` it changes nothing and answers 200.

Rules: `emails` or `phones` present and not an array: 400 `emails must be an array` / `phones must be an array`;
neither `displayName` nor a first email (trimmed, so blanks do not count): 400 `A name or email address is required`; same primary email already in
the address book: 409 `A contact with that email already exists`.

Header: `X-Idempotency-Key` (optional), one UUID per contact, so that a retry does not make a second one: the same row
again (201), or a 409 with a `code`; see [Create keys](calendar.md#create-keys). The 409 of an address already there has
no `code`.

Response **201** with the new row (list fields without `has_contact_photo`; no `photo_data`, no `vcard`).
Side effects: creates the default address book if absent; generates a vCard 3.0 and its etag (md5 of the card);
`uid` is a random UUID, or comes from the key; `is_auto = false`; bumps the sync token. Errors 500 `Failed to create contact`.
Source: `routes/contacts.js` 234-283, `utils/vcard.js` `generateVCard`.

## contacts.update

`PATCH /api/contacts/:id`. Auth: session. Partial update: a field that is absent keeps its value; present
(even empty) replaces it, and empty strings are stored as null.

Body: same fields as create. `emails: []` makes `primary_email` null. Errors: 400 `emails must be an array`,
`phones must be an array`; 404 `Contact not found`; 409 `A contact with that email already exists`; 500
`Failed to update contact`. Response 200: the updated row (same fields as create's). A non-UUID id: 404
(the old code answered `500 Failed to update contact`, a database cast error), as in `contacts.get`.

Side effects: rewrites the vCard (keeping the contact's `uid` and, as CATEGORIES, the names of its groups whose
`source` is `category`, ordered by `lower(name)`; `local` groups are not categories; it does **not**
include the photo, so the `vcard` text loses its PHOTO line while `photo_data` is untouched: CardDAV clients
then see a card without photo), recomputes the etag, sets `is_auto = false` (this is how a harvested contact is
promoted), bumps the sync token. Source: `routes/contacts.js` 285-353.

## contacts.delete

`DELETE /api/contacts/:id`. Auth: session. Response 200 `{ "ok": true }`; 404 `Contact not found`; 500
`Failed to delete contact` (a non-UUID id is 404, old: 500). Bumps the sync token. The key that made
it ([Create keys](calendar.md#create-keys)) does not make it again, here and in `carddav.deleteCard`. Source: `routes/contacts.js` 355-372.

---

# CardDAV server (`/carddav`)

Not under `/api`: no session cookie. It is **server only** (Plimail serves address books to Apple Contacts,
Thunderbird, DAVx5); there is no CardDAV client in the old code, so contacts are not pulled from remote
servers (migration `0027` columns `source` and `external_url` are unused). HTTP methods and XML are not
expressible as `RouteContract`: the contract is `packages/contract/src/dav.ts` (`davRoutes`, `DavRouteContract`).
Source: `routes/carddav.js` (line numbers below).

## carddav.discovery

- `ALL /.well-known/carddav` -> `308` to `/carddav/` (any method, PROPFIND probes included; `index.js` 216-217).
- `OPTIONS *` -> 200 with `Allow: OPTIONS, GET, PUT, DELETE, PROPFIND, REPORT` and `DAV: 1, 2, 3, addressbook`
  (l. 245-251). Reached after auth like everything else under `/carddav`.
- `PROPFIND /carddav/` -> 207 multistatus with `current-user-principal` = `/carddav/<userId>/` (l. 254-269).
- `PROPFIND /carddav/<userId>/` -> 207 with the principal, `addressbook-home-set` = the user's first address book
  `/carddav/<userId>/<bookId>/` (or the principal path if none) (l. 271-298).
- `PROPFIND /carddav/<userId>/<bookId>/` -> 207: collection with `displayname`, `sync-token`, `getctag` (both the
  book's token). `Depth: 0` (default) stops there; `Depth: 1` adds one response per contact: `getetag` (quoted),
  `getcontenttype: text/vcard;charset=utf-8` (l. 300-345).
- In all of them `<userId>` must equal the authenticated user, else 403; an unknown or foreign book is 404.
- The three collection paths also answer without their trailing slash (`/carddav`, `/carddav/<userId>`,
  `/carddav/<userId>/<bookId>`): Express routing was not strict, and clients configured with `/carddav` rely on it.

## carddav.auth

HTTP Basic against the `users` table (bcrypt), realm `Plimail CardDAV` (l. 63-152). `username` is the Plimail
username, `password` the account password.

- Missing or malformed header: 401 with `WWW-Authenticate: Basic realm="Plimail CardDAV"`.
- Per-address ceiling of 500 requests per window (`CARDDAV_MAX_REQUESTS`, window = `auth_window_minutes`), 429 with
  `Retry-After`. The login check is the web sign-in's, not a copy: same limiter instance, same keys, so CardDAV and
  the web form share one budget. The username is lowercased and trimmed like the web does. Before the password,
  one hit is taken on the address budget (`auth:<address>`, `auth_max_attempts` per `auth_window_minutes`) and one
  on the account budget (`login:<user>:<address>`, `login:<user>`); a right password hands them back, so a syncing
  client does not use up the budget, a wrong one keeps them. Limited: 429 with `Retry-After` (empty body).
  The address is the one every route uses (`TRUST_PROXY_HOPS`, `X-Forwarded-For` read from the right), so a
  forged header changes nothing.
- Constant time for unknown users (a dummy bcrypt compare); a wrong credential writes an `auth_events` row of type
  `carddav_auth_fail` (`success` false, username, user id when known, address). The old backend wrote the same type.
- 403 (plain text reason, so clients do not retry) when: password login is disabled (`internal_auth_disabled`
  = `true`, checked before the password), the account has TOTP enabled, or `mfa_enforcement` = `required`. There
  are no app-specific passwords in V1.

## carddav.report

`REPORT /carddav/<userId>/<bookId>/` (l. 347-394). Body read raw (max 50 MiB, else 413). The book (and its
token) is read before the cards; every writer bumps the token after its change (the CardDAV PUT and DELETE in
the same transaction), so a token handed out never covers a change missing from the cards sent with it.

- Body containing `sync-collection` (RFC 6578): the answer is a multistatus without the `CS` namespace that ends
  with `<D:sync-token>` (the book's token). The server keeps no change history (no tombstones), so:
  - empty or absent `sync-token` (initial sync): every card;
  - the book's current token: no response, the same token;
  - any other token (older, unknown, foreign): **403** with
    `<D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>`. DAVx5 and iOS then sync from scratch and drop
    the cards they no longer see, which is how a card deleted elsewhere (web, another device) leaves them.
- Body containing `addressbook-multiget`: one response per `D:href` sent, in order and as sent (absolute URL or
  path): the card, or a bare `HTTP/1.1 404 Not Found` status when it is gone. An href sent twice is answered once.
  Past 100 million characters of cards, the rest get a bare `HTTP/1.1 507 Insufficient Storage`.
- A REPORT body over 4 MiB is **413**.
- Otherwise (addressbook-query): a plain multistatus with every card of the book; filters are ignored.

Cards come with `getetag`, `getcontenttype` and `C:address-data` (the stored vCard text, XML-escaped).

## carddav.getCard

`GET /carddav/<userId>/<bookId>/<uid>.vcf` (l. 396-422). 200 `text/vcard;charset=utf-8` with `ETag: "<etag>"`
and the stored vCard. Looks up by `uid` (the `.vcf` suffix removed, case-insensitive); 404 if absent.

## carddav.putCard

`PUT /carddav/<userId>/<bookId>/<uid>.vcf` (l. 424-527). Body: vCard text (max 50 MiB, else 413; empty or
whitespace: 400; **decision:** a body without `BEGIN:VCARD` ... `END:VCARD` is also 400, the old code stored
anything verbatim). The card is **stored verbatim**; the columns are filled from a parse (display name, first and
last name, emails, phones, organization, notes, photo, categories). `primary_email` = first email lowercased.
The etag is the md5 of the body.

- Conditions (RFC 9110 section 13), checked under a row lock in the transaction that writes and bumps the token:
  - existing `uid`: `If-None-Match: *` (or naming its etag) is 412; `If-Match` other than `*` must name the
    stored etag, else 412; update, answer **204** with `ETag`;
  - new `uid`: any `If-Match` (even `*`) is 412, so a stale client never brings back a card deleted elsewhere;
    insert, answer **201** with `ETag`. Two creates of the same `uid` at once: the loser is 412 when it sent
    `If-None-Match: *`, else 409.
  - In both write cases `is_auto = false` and the sync token is bumped.
- Duplicate primary email in the book: 409.
- `KIND:group` card: handled by the groups code (V1.1). V1 contract: accept it and answer 201/204 without
  creating a contact, or refuse with 409; it must never 500 and never create a contact from it.
- 404 for an unknown or foreign book, 500 otherwise.

## carddav.deleteCard

`DELETE /carddav/<userId>/<bookId>/<uid>.vcf` (l. 529-566). 204 and token bump on success; 404 if no such card
(a group card is deleted first and alone, V1.1), whatever the conditions. An `If-Match` that names neither `*`
nor the current etag is 412 and keeps the card; the check, the delete and the token bump are one transaction.
