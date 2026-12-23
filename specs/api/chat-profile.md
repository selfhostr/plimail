# Team chat profile API

What the team chat ([chat.md](chat.md)) shows of a member besides their messages: their name, a photo, a custom
status and a job title. Server only here; the web and the apps draw them. New in the rewrite, no old route. Contract:
`packages/contract/src/api/chat-profile.ts`. Server: `apps/api/src/routes/chatProfile.ts` and
`apps/api/src/chat/profile.ts`. Storage: `chat_profile_photos` (migration `0076_chat_profile`, new table) and `chat_profile_details` (migration
`0079_chat_profile_custom`, new table).

## Model

- **Name.** The chat shows the account's display name (`users.display_name`), else the username. It is edited
  in "Mon compte" with [auth.updateProfile](auth.md#authupdateprofile) (`PATCH /api/auth/profile`, at most 100
  characters, empty for none); there is no second name for the chat. A message keeps the name its author had
  when it was sent (`authorName`); the member lists (`chat.members`, `peer`) show the current one.
- **Photo.** A member of an organisation may set a photo for the chat. It is shown in the chat only: never on
  the account (`AuthUser.avatar` is another thing and stays as it is), the mail accounts, the headers or
  signatures of a mail, or the contacts. It belongs to the membership: a member who leaves the organisation, or
  whose user is deleted, loses it.
- **Custom status.** A short text, one emoji and an optional end, for example `🏖️` "En vacances jusqu'au 3
  janv." ending on 3 January. It is shown next to the member's name in the chat. Once its end is past the server
  no longer returns it (null, as if there were none): no job clears it and no event says so, so a client that
  shows it hides it itself at `expiresAt`. Setting a new status replaces the whole status.
- **Job title.** A short text such as "Gérant", shown with the member's name and photo.
- Status and title belong to the membership like the photo: a member who leaves the organisation loses them.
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

- `ChatProfile`: `{ userId, photoUrl: string | null, customStatus: ChatCustomStatus | null, jobTitle: string |
  null }`. `photoUrl` is `/api/chat/photos/<userId>?v=<version>`, where `version` changes with the photo; null
  when the member has none. `customStatus` is null when there is none or it has expired.
- `ChatCustomStatus`: `{ text, emoji: string | null, expiresAt: string | null }`. `text` is empty for an emoji
  alone; `expiresAt` is an ISO 8601 instant, null for a status that lasts until it is changed.
- `decoration`: the id of the decoration worn around the photo, null for none ([chat-decorations.md](chat-decorations.md)); `ChatMember` ([chat.md](chat.md)) carries it too, and the same `customStatus` and `jobTitle`, in `chat.members`, the
  members of a team and the `peer` of a direct conversation. (Both fields are optional in the schema so that
  older fixtures stay valid; this server always sends them.)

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

## chat.updateProfile

`PATCH /api/chat/profile`. Sets the caller's own custom status and job title; there is no route to change
another member's. Body `{ customStatus?: { text?, emoji?, expiresAt? } | null, jobTitle?: string | null }`: a
field left out stays as it is, `null` clears it, an empty body is `400`.

- **Cleaning.** `text` and `jobTitle` are trimmed, every run of white space (line breaks included) becomes one
  space, and control and invisible format characters (bidi overrides, zero-width spaces) are removed. A
  `jobTitle` empty after that clears the title. `emoji` is trimmed; empty means none.
- **Limits.** `text` at most 100 characters (graphemes) after cleaning, else `400 { "code":
  "chat_status_too_long" }`. `emoji` exactly one emoji (one grapheme with a pictographic character, a flag or
  a keycap), else `400 { "code": "chat_status_emoji_invalid" }`. A status needs a text or an emoji, else `400 {
  "code": "chat_status_empty" }`. `expiresAt` (ISO 8601 with an offset) must be in the future, else `400 {
  "code": "chat_status_expired" }`, and at most 365 days ahead, else `400 { "code":
  "chat_status_expiry_too_far" }`. `jobTitle` at most 60 characters after cleaning, else `400 { "code":
  "chat_job_title_too_long" }`. Every such 400 also has an `error` text.
- Raw strings over the schema's bounds (1000 characters for `text` and `jobTitle`, 64 for `emoji`) or a malformed
  `expiresAt` are the schema's `400` without a `code`.

200 `{ "profile": ChatProfile }`, the caller's profile after the change. Every member of the organisation gets a
`profile` event.

## chat.deletePhoto

`DELETE /api/chat/profile/photo`. Removes the caller's photo (none is fine). 200 `{ "ok": true }`; when there was
one, every member of the organisation gets a `profile` event.

## chat.photo

`GET /api/chat/photos/:userId`. The photo of a member of the caller's organisation, `image/jpeg`, with its
`ETag`. `If-None-Match` naming it answers `304`. The `v` query parameter is ignored (it only makes the URL new).
A malformed id is `400`.

## WebSocket

`{ "type": "chat", "kind": "profile", "userId" }` ([ws.md](../ws.md#chat)), to every member of the organisation
(the member's own sockets too), when that member's photo is set, replaced or removed, their custom status or
job title is changed (`chat.updateProfile`), their decoration is changed (`chat.wearDecoration`), or their display name changes (`auth.updateProfile`). A status
reaching its `expiresAt` sends nothing. Read `chat.profiles` and `chat.members` again.

An [external person](chat.md#external-people) reads, and is told of, the people they know only: any other photo is `404`.

Source: none in the old backend (new feature, asked by Noé, 2026-12-17).
