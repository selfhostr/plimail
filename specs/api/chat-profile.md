# Team chat profile API

What the team chat ([chat.md](chat.md)) shows of a member besides their messages: their name and a photo. Server
only here; the web and the apps draw them. New in the rewrite, no old route. Contract:
`packages/contract/src/api/chat-profile.ts`. Server: `apps/api/src/routes/chatProfile.ts` and
`apps/api/src/chat/profile.ts`. Storage: `chat_profile_photos` (migration `0076_chat_profile`, new table).

## Model

- **Name.** The chat shows the account's display name (`users.display_name`), else the username. It is edited
  in "Mon compte" with [auth.updateProfile](auth.md#authupdateprofile) (`PATCH /api/auth/profile`, at most 100
  characters, empty for none); there is no second name for the chat. A message keeps the name its author had
  when it was sent (`authorName`); the member lists (`chat.members`, `peer`) show the current one.
- **Photo.** A member of an organisation may set a photo for the chat. It is shown in the chat only: never on
  the account (`AuthUser.avatar` is another thing and stays as it is), the mail accounts, the headers or
  signatures of a mail, or the contacts. It belongs to the membership: a member who leaves the organisation, or
  whose user is deleted, loses it.
- **Resizing.** The server keeps only a square JPEG of 256 x 256 pixels (quality 80), the centre of the upload
  turned the way its EXIF orientation says and scaled down (never up past the upload's own size). The upload
  itself, and its metadata (EXIF, GPS position, comments), are not kept. The decoding is the mail thumbnails'
  (`apps/api/src/mail/thumbnails.ts`): dimensions read from the header first, in a worker thread with a deadline,
  at most two at a time.

## Visibility and security

- Chat profiles are for users in an organisation: every route below answers a user in none `404 { "error":
  "Not found", "code": "chat_not_found" }`.
- A photo is served to the members of its owner's organisation only, the owner included. The photo of a user of
  another organisation, of a user in none, or of a member without a photo, is the same `404 chat_not_found`.
- The photo is served with `Content-Type: image/jpeg`, `Cache-Control: private, max-age=86400` (a new photo has
  a new URL), `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and
  `Cross-Origin-Resource-Policy: same-origin`.
- Personal API tokens reach none of these routes (none is in the allowlist, [api-tokens.md](api-tokens.md)).

## Shapes

- `ChatProfile`: `{ userId, photoUrl: string | null }`. `photoUrl` is `/api/chat/photos/<userId>?v=<version>`,
  where `version` changes with the photo; null when the member has none.

Every route below needs a session (`401` otherwise), and the writes need `X-Requested-With` like every write.

## chat.profiles

`GET /api/chat/profiles`. 200 `{ "profiles": ChatProfile[] }`: one entry per member of the caller's
organisation, the caller included.

## chat.uploadPhoto

`PUT /api/chat/profile/photo`. The body is the image itself, raw (not JSON, not a form), with `Content-Type:
image/jpeg` or `image/png`. Sets or replaces the caller's photo.

- Another declared type: `415 { "error": "The photo must be a JPEG or PNG image" }`. Bytes that are not the
  declared kind, or an image that cannot be read: `400 { "error": "The photo cannot be read" }`. An empty body:
  `400 { "error": "The photo is empty" }`.
- More than 5 MB: `413 { "error": "The photo may be at most 5 MB", "maxBytes": 5242880 }`. More than
  24 000 000 pixels, or an image too costly to decode in time: `413 { "error": "The photo is too large" }`.
- The checks run in this order: a body over 5 MB (413, refused as it comes in), organisation (404), rate
  (429), declared type (415), image.
- Ten uploads a minute per user; past that `429 { "error": "Too many requests", "code": "rate_limited" }` with
  `Retry-After`. The decoding threads all busy: `503` with `Retry-After: 5`.

200 `{ "profile": ChatProfile }`. Every member of the organisation gets a `profile` event.

## chat.deletePhoto

`DELETE /api/chat/profile/photo`. Removes the caller's photo (none is fine). 200 `{ "ok": true }`; when there was
one, every member of the organisation gets a `profile` event.

## chat.photo

`GET /api/chat/photos/:userId`. The photo of a member of the caller's organisation, `image/jpeg`, with its
`ETag`. `If-None-Match` naming it answers `304`. The `v` query parameter is ignored (it only makes the URL new).
A malformed id is `400`.

## WebSocket

`{ "type": "chat", "kind": "profile", "userId" }` ([ws.md](../ws.md#chat)), to every member of the organisation
(the member's own sockets too), when that member's photo is set, replaced or removed, or their display name
changes (`auth.updateProfile`). Read `chat.profiles` and `chat.members` again.

Source: none in the old backend (new feature, asked by Noé, 2026-12-17).
