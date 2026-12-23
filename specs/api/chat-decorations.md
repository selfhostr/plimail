# Team chat decorations API

The decoration a user wears around their avatar, drawn by the clients all over the app, and the table that tells which
mail address is which member, so that a mail shows its sender's decoration. Server only here; the web and the apps draw
them. New in the rewrite, no old route. Contract: `packages/contract/src/api/chat-decorations.ts`. Server:
`apps/api/src/routes/chatDecorations.ts`, `apps/api/src/chat/decorations.ts`, `decorationFiles.ts` and
`memberAddress.ts`. Storage: `chat_decorations` and `chat_member_addresses` (migration `0091_chat_decorations`, new
tables).

## Model

- **The fifteen**, in the order the picker shows them: `cuivre`, `argent`, `or`, `emeraude`, `amethyste`, `diamant`,
  `ocean`, `foudre`, `inferno`, `phenix`, `cyber`, `samourai`, `faucheuse`, `cosmos`, `mythique`. Nothing is unlocked
  or reserved: everyone chooses among them, or none (`null`), in their profile customisation, next to the photo.
- **Unique in an organisation.** A decoration is worn by one person of an organisation at a time, first come first
  served, for all fifteen, Mythique included, in every organisation. It is freed as soon as that person wears another
  one, takes it off, leaves the organisation (the row goes with the membership) or their account is deleted. Nobody
  can take it from them, an administrator included. The guarantee is the database's, not a check before the write: a
  unique index on `(org_id, worn)` of `chat_decorations` (migration `0100_chat_decoration_unique`; `org_id` is the
  organisation of the user, filled by a trigger, so that any writer gets it). Two people choosing the same one at the
  same moment: one gets it, the other is refused with `409 decoration_taken` and keeps the one they wore. Changing
  decoration is one statement, hence one transaction. Where several people already wore the same one when the rule
  came, the migration keeps it to the one who chose it first (`updated_at`), the others have none; it can run again.
- **Images are files of the server, not of the code or of the Docker image** (their licence does not allow
  republishing them): `<id>.webp` (480 px, transparent) and `<id>-small.webp` (about 128 px), in the folder
  `PLIMAIL_DECORATIONS_DIR` (default `/data/decorations`). The hole for the photo has a radius of 480 / 4.9 pixels, so
  the image is drawn 2.29 times the size of the avatar, centred on it, and overflows around.
- **Availability.** A decoration exists for the server only when both its files are there (a regular file, not empty,
  at most 2 MB; the folder is read again every 30 seconds). Without it the decoration cannot be worn
  (`404 decorations_unavailable`), is not sent as `decoration` of a member, is not in the directory and its image is a
  404. With no decoration at all the feature is off: `chat.me` says `features.decorations: null`, the clients show
  neither a frame nor a choice, and the directory and `chat.wearDecoration` answer `404 decorations_unavailable`. What
  a user chose is kept: it shows again when the image returns.
- **Where it shows.** Everywhere an avatar of a person is drawn (the left bar, menus, lists and reading of mails,
  conversations, recipients, agenda participants, contacts, administration, voice rooms), for the members of the
  organisation of the person who wears it. The photo of the Messagerie is another matter and stays in the Messagerie:
  elsewhere the avatar is the usual one (initial, colour, sender logo), with the decoration around it.

## The address of a member

An organisation admin gives each member a mail address (`chatAdmin.setMember`, field `email`, shown on the member's
line as `email` by `chatAdmin.listMembers`). It is stored in `chat_member_addresses` in one form, `normalizeAddress`
of `apps/api/src/accounts/addressVerification.ts` (lower case, ASCII domain). One address belongs to one member per
organisation (compared in that form): another member with the same address is `409 chat_email_taken`, a text that is
no address `400 chat_email_invalid`. The address goes with the membership.

It serves **only** to draw: when it appears as the sender or a recipient of a mail, the members of the same organisation
see that person's decoration. It proves nothing about who sent the mail and opens no access. A sender can be spoofed,
so a client draws the decoration of the sender of a mail only when the server says the sender is verified
(`sender_verified` is true, [mail-sender-verified.md](mail-sender-verified.md)): never for junk, never for a mail whose
authentication failed or is not known. A recipient's decoration is not drawn in a mail at all.

## Visibility and security

- Every route below answers a user in no organisation `404 { "error": "Not found", "code": "chat_not_found" }`.
- The decoration worn is part of what a member shows (`decoration` on `ChatProfile` and `ChatMember`, `null` for none),
  and the directory lists the addresses of the members who wear one, to the members of their organisation only, like the
  photo.
- The names of the images come from the fixed list above, never from a client: a name outside it is `400`.
- Personal API tokens reach none of these routes (none is in the allowlist, [api-tokens.md](api-tokens.md)).
- A user outside the organisation's circle (an external person of the coming `chat-external` work) must be sent only
  the decorations and addresses of the people they share a conversation with: `directoryOf` and the member queries are
  the places to filter, next to the profile filtering.

Every route below needs a session (`401` otherwise), and the writes need `X-Requested-With` like every write.

## chat.decorationImage

`GET /api/chat/decorations/images/:file`, `file` being `<id>.webp` or `<id>-small.webp` for one of the fifteen ids (else
`400`). Needs a session and an organisation (`404 chat_not_found` otherwise); `404 decorations_unavailable` when the
server has no such image. 200 `image/webp` with `ETag`, `Cache-Control: private, max-age=31536000, immutable` (the `v`
of the URL, from `chat.me` `features.decorations.version`, changes when a file does), `X-Content-Type-Options: nosniff`
and the photo's other headers; `If-None-Match` naming the ETag answers `304`.

## chat.decorationDirectory

`GET /api/chat/decorations/directory`. 200 `{ "version": string, "entries": [{ "userId", "address": string | null, "decoration": id }], "taken"?: [id] }` (`version`: that of the images, for their URLs):
the members of the caller's organisation who wear a decoration the server has, with the address an admin gave them,
and `taken`, every decoration worn in the organisation, the wearers the caller does not know of included (an external
person knows only some people, see [chat.md](chat.md#external-people)): the picker greys those as « already taken »,
with no name and no photo. The picker shows a decoration worn by someone the caller knows of greyed, with that
person's photo (or initials) inside and their name under it, from `chat.members` (`decoration`); the caller's own stays
selected.
The clients load it once per session and read it again on the `profile` event; there is no request per mail.

## chat.wearDecoration

`PUT /api/chat/profile/decoration`. Body `{ "decoration": id | null }`, null for none; `400` for an id outside the
fifteen. 200 `{ "decoration": id | null }`; everyone who may know of the caller gets a `profile` event (so that an open
picker follows who takes and frees a decoration). `409 { "error", "code": "decoration_taken", "takenBy": { "userId" } | null }`:
someone else wears it; `takenBy` is that person when the caller may know of them (an external person otherwise gets
null), and the caller keeps the decoration they wore. The client says « <name> just took it. »

## WebSocket

The `profile` event of [chat-profile.md](chat-profile.md#websocket), `{ "type": "chat", "kind": "profile", "userId" }`,
is sent to every member of the organisation when a member wears another decoration or none, and when an admin changes
their address. Read `chat.members`, `chat.profiles` and `chat.decorationDirectory` again.

Source: none in the old backend (new feature, asked by Noé, 2026-12-23).
