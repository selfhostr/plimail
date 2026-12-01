# Signatures API

The user's signature library: named HTML signatures that can be assigned to any of the user's accounts
and aliases, plus the images a signature can embed. Mounted at `/api/signatures` and
`/api/signature-images`. Every route needs a session (`401 { "error": "Not authenticated" }` otherwise).
Errors are `{ "error": string }`; an unexpected failure is `500 { "error": "Failed to <list|create|assign|update|delete> signature" }`.

Contract: `packages/contract/src/api/signatures.ts`. Sending with a signature (inlining its images into the
message as `cid:` parts) belongs to the send spec; this file covers only the library and the image store.

## Model

- A library entry: `{ id, name, html, created_at, updated_at }`. `name` is at most 200 chars. `html` is
  sanitized HTML, possibly empty.
- Assignment is a column on the account or alias: `signature_id` (uuid or null). Assignment is a link, but
  every send, draft and scheduled-send path reads a **copy** kept in `signature` on the account row and the
  alias row. The library is the only writer of that copy and rewrites it in the same transaction as every
  change to the library, so the copy never differs from the entry it was assigned. The copy is NULL (not
  an empty string) for an empty entry.
- An alias with no signature (null) sends with its account's signature. Assigning "none" to an alias means
  "use the account's"; assigning "none" to an account means no signature.
- Limits: 100 entries per user.
- `signature_enabled` on the account (see `accounts.md`) is a separate switch that turns the signature off
  in the composer without unassigning it.

### Sanitizing

`html` goes through the signature sanitizer on write, and again on read (list and assign), in case it was
tightened since. Allowed tags: `a b strong i em u s del p br div span img ul ol li h1 h2 h3 hr table thead
tbody tr th td font center`. Allowed attributes: `style class` everywhere; `a`: `href target rel`; `img`:
`src alt width height`; `font`: `color size face`; `td`: `colspan rowspan align valign width height bgcolor`;
`th`: `colspan rowspan align valign`; `table`: `width cellpadding cellspacing border align bgcolor`.
Link schemes `https mailto tel sms cid`; `http://` links are upgraded to `https://`; every `a` gets
`rel="noopener noreferrer" target="_blank"`. Image `src` may be `https:` or `data:`, a protocol-relative
`//host/x` (made `https:`), or exactly `/api/signature-images/<uuid>` (an uploaded image); any other
relative `src` is removed. Disallowed tags are discarded (content kept).

## signatures.list

`GET /api/signatures`. `200` array of entries ordered by lowercased name then creation date. Empty array for
a new user. The front (Settings > Signatures) treats a failure as "could not load" and shows nothing else.

Source: `backend/src/routes/signatures.js` l. 16-23; `services/signatureLibrary.js` l. 46-51.

## signatures.create

`POST /api/signatures`. Body `{ name: string, html?: string | null }`.

- `201` the new entry.
- `400 A signature needs a name`: name missing, not a string or blank. Name is trimmed.
- `400 A signature name may be at most 200 characters`.
- `400 html must be a string`: `html` present and not a string. `null` or absent mean empty.
- `409 You can keep at most 100 signatures`. The count check and the insert are one statement, so a burst of
  requests cannot exceed the cap.

Source: `backend/src/routes/signatures.js` l. 25-32; `services/signatureLibrary.js` l. 25-66.

## signatures.assign

`PUT /api/signatures/assignment`. Body `{ accountId: uuid, aliasId?: uuid | null, signatureId?: uuid | null }`.
Declared before `/:id` so `assignment` is not read as an id. `signatureId` null (or absent) assigns none.
`aliasId` null (or absent) targets the account itself.

- `200 { accountId, aliasId, signatureId, signature }` where `signature` is the sanitized copy now stored
  on the account or alias (null for none or an empty entry). The front then reloads `GET /api/accounts`.
- `404 Account not found`: `accountId` is not a UUID, or not one of the user's accounts.
- `404 Alias not found`: `aliasId` is not a UUID, or not an alias of that account.
- `404 Signature not found`: `signatureId` is not a UUID or not one of the user's entries.

The entry is read with a shared lock so a concurrent edit of it waits for the assignment and then rewrites
the copy too. Validation of the three ids happens in the order account, alias, signature before any query;
ownership is checked in SQL, so another user's id answers as missing.

Source: `backend/src/routes/signatures.js` l. 34-43; `services/signatureLibrary.js` l. 111-141.

## signatures.update

`PUT /api/signatures/:id`. Body `{ name?: string, html?: string | null }`; send at least one. `:id` is not
validated as a UUID by the router: a non-UUID answers `404`, not 400.

- `200` the updated entry (`updated_at` set to now). An edit of `html` rewrites the copy on every account and
  alias the entry is assigned to, in the same transaction, so the edit reaches them at once. A rename alone
  does not.
- `400 Nothing to update` (neither key present), `400 A signature needs a name` (name present but blank),
  `400 A signature name may be at most 200 characters`, `400 html must be a string`.
- `404 Signature not found`.

Source: `backend/src/routes/signatures.js` l. 45-52; `services/signatureLibrary.js` l. 68-84, 99-109.

## signatures.delete

`DELETE /api/signatures/:id`. `200 { "ok": true }`. The accounts and aliases it was assigned to are left
with no signature (`signature_id` and `signature` set to null), as if "none" had been assigned, rather than
keeping a copy nothing in the library names. `404 Signature not found` (also for a non-UUID id).

Source: `backend/src/routes/signatures.js` l. 54-62; `services/signatureLibrary.js` l. 86-97.

## Legacy signature input on accounts

Accounts and aliases created with a `signature` in the body (an API client or an old cached settings
form) get it adopted into the library, see `accounts.create` and `accounts.createAlias`. Updating a
`signature` through `PUT` on an account or alias is refused with `409` `code: "signature_moved"`, see
`accounts.update`. The old backend also ran a one-time migration that turned every existing account and
alias signature into a library entry named `Name (address)`; a fresh database has nothing to migrate.

## signatureImages.upload

`POST /api/signature-images`. The body is the image file itself with its own `Content-Type: image/*`
(not JSON, not multipart; the global JSON parser leaves it alone). The front sends the `File` as is and reads
the answer. Limits are per user.

- `201 { id: uuid, url: "/api/signature-images/<id>", width: integer, height: integer }`. The front checks
  that `url` matches `^/api/signature-images/[0-9a-f-]+$` and inserts `<img src="<url>" alt="" width="N">`
  with N at most 240 or the returned width.
- `400 No image was uploaded` (empty body); `400 The image could not be read` (not decodable, zero size).
- `413 The image may be at most 5 MB` (upload cap 5 MiB, also when the body parser rejects it as too large);
  `413 The image is still over 1 MB once scaled down; use a smaller one` (stored cap 1 MiB).
- `415 Use a PNG, JPEG, GIF or WebP image`: the type is sniffed from the file's bytes, not from the
  `Content-Type` the browser sent; a body that is not an image buffer (for example a JSON body) is 415 too.
- `409 { "error": "...", "code": "signature_image_quota" }`: the user already has 50 images or 20 MiB. The
  front reads `code` to show a dedicated message. The count, size and insert are one statement.
- `429 { "error": "Too many uploads. Try again in a minute." }` with `Retry-After`: 30 uploads per minute per
  user (`signature-image-upload:<userId>`), checked before the body is read.

Processing: input capped at 40 million pixels. PNG and JPEG are re-encoded (this drops metadata such as a
phone photo's location and applies the EXIF rotation); WebP becomes JPEG when it has no alpha, else PNG;
GIF is kept as is (animation preserved). Everything except GIF is scaled down to 600 px wide at most, never
enlarged; JPEG quality 85, PNG compression 9. Stored: `content_type`, bytes, `width`, `height` (height of
one frame for an animated GIF).

Images that no signature (library entry, account copy or alias copy) names, and that no unsent scheduled
message of the user could still need, are deleted by a background job 7 days after upload (it runs at start
and every 6 hours). So an image uploaded into an editor that was then abandoned is cleaned up.

Source: `backend/src/routes/signatureImages.js` l. 79-108; `services/signatureImages.js` l. 13-90, 138-175;
`frontend/src/components/SignatureEditor.jsx` l. 185-210.

## signatureImages.get

`GET /api/signature-images/:id`. Serves the stored bytes with `Content-Type` set to the stored type and
`Cache-Control: private, max-age=31536000, immutable` (an image never changes, a new upload is a new id).
Because it is served from the app's own origin it is locked down: `X-Content-Type-Options: nosniff`,
`Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`.

- `200` image bytes.
- `404` empty body (no JSON): the id is not a UUID, or no such image, or it belongs to another user (another
  user's id is indistinguishable from a missing one).

The signature editor and the composer show signature images with `<img src="/api/signature-images/<id>">`
under the session cookie, so the route is session-authenticated like the rest.

Source: `backend/src/routes/signatureImages.js` l. 110-118; `services/signatureImages.js` l. 91-103.
