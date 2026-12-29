# Team chat decorations API (removed)

The decorations around the chat photos were removed: their images could not be licensed. No client of this repository
draws or offers one, the server has no image and reads no folder (`PLIMAIL_DECORATIONS_DIR` is no longer read; setting
it only brings a warning from `--check-config` and the start log). `chat.me`, the profiles and the member lists carry no
decoration field, and the image route is gone.

Two routes are **kept for the apps already installed** (iPhone 0.1.40, Android 0.1.37), which may still call them.
Contract: `packages/contract/src/api/chat-decorations.ts`; server: `apps/api/src/routes/chatDecorations.ts`. Both need
a session (the write needs `X-Requested-With`), answer a user in no organisation
`404 { "error": "Not found", "code": "chat_not_found" }`, and are not reachable with a personal API token.

The database keeps `chat_decorations` (migrations `0091` and `0100`) as it is, unused; backups still carry it.

## chat.decorationDirectory

`GET /api/chat/decorations/directory`. 200 `{ "version": "", "entries": [], "taken": [] }`: nobody wears anything.

## chat.wearDecoration

`PUT /api/chat/profile/decoration`, body `{ "decoration": string | null }`. Always
`404 { "error", "code": "decorations_unavailable" }`, which the installed apps read as « no decoration here ».

## The address of a member

An organisation admin may give a member a mail address (`chatAdmin.setMember`, field `email`, returned by
`chatAdmin.listMembers`; [chat.md](chat.md)). It is stored in `chat_member_addresses` in one form, `normalizeAddress`
of `apps/api/src/accounts/addressVerification.ts`. One address belongs to one member per organisation (another member
with the same one is `409 chat_email_taken`, a text that is no address `400 chat_email_invalid`), and it goes with the
membership. It was used to draw decorations beside mails: nothing shows it now, and it opens no access.
