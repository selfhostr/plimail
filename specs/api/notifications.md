# Notifications API

Server notifications: what the browser cannot see by itself, kept per user so the web client can show them
in a feed. New in the rewrite (the old backend had none); asked by the web client on #49 (2026-12-02 18:22,
branch `noe/web-sync-status`). Contract: `packages/contract/src/api/notifications.ts`.

Kinds:

- `rule_failed`: an inbox rule could not do its work during a sync. `title` is the rule's name, `detail` the
  cause, `ref` the rule id, `accountId` the account the mail arrived on. Produced by the mail engine's
  `onRuleProblem` hook (`@plimail/imap`, `RuleProblem`), turned into a notification by
  `ruleProblemNotifier` (`apps/api/src/notifications/store.ts`): a stored regex the engine refuses to run
  (unsafe, or too many patterns; said once per rule, pattern and reason per process), a move the server
  refused or that failed (the destination folder in `detail`), a forward rule with no forward sender, and
  a forward not sent because a machine wrote the message or the rule reached its hourly cap (at most once an hour
  per rule and cause). A forward the mail server did not confirm is told for each mail: `detail` names its subject and
  sender, and `ref` is `<rule id>:<message id>`.
- `ai_quota`: reserved for the AI assistant (a provider or instance limit reached); nothing produces it yet.
- `new_sign_in`: a device or a browser was signed in with a QR code ([QR sign-in](auth.md#qr-sign-in)).
  `title` "New sign-in from a QR code", `detail` the device or browser and its address, `ref` null. Added
  when the flow completes. The web client must accept the kind before the backend produces it.
- `security`: the ways into the account changed ([security notices](auth.md#security-notices)). `ref` says what
  (`password_changed`, `passkey_added`, `totp_enabled`, `totp_disabled`, `still_acting`) and the client words it;
  `detail` is the address it came from, or for `still_acting` how many things there are to look at.
- `calendar_share`: a calendar the user shares by address ([calendar.md](calendar.md#sharing)). `title` is the calendar's
  name, `detail` the address, `ref` what happened and the calendar's id: `moved:<id>`, the share went to another person who
  proved the address; `ask:<id>`, somebody else proved it and whether the first one still holds it could not be told. The
  client words it in one line.

A client that does not know a `kind` (an open tab older than the server) still lists the notification: a neutral title,
the server's `title` and `detail`, no link.

Storage: `user_notifications` (migration `0013_user_notifications`, a new table the old backend ignores).
Kept 30 days and at most 200 per user (expired ones are deleted before a new one is added, the oldest past
200 after it, and neither is ever listed).
A new notification equal to an unread one (same `kind`, `ref` and `detail`) only moves that one's `at` (and
takes the new `title` and `accountId`): no new line and no event, so a rule failing on every new mail is said once until the user reads it. This holds
for concurrent adds too: one `INSERT ... ON CONFLICT` against a partial unique index on the unread rows
(`user_id, kind, coalesce(ref, ''), md5(coalesce(detail, ''))`). `title` is cut at 200 characters,
`detail` at 1000.

Each added notification is announced on `/ws` to its user as `{ "type": "notification", "id", "kind" }`
(`specs/ws.md#notification`); the web reads `notifications.list` again.

`ServerNotification`: `{ id, kind, at (ISO), title, detail: string | null, accountId: uuid | null,
ref: string | null, read: boolean }`.

Every route needs a session (401 otherwise) and only ever reads or changes the session user's rows (INV-24).

## notifications.list

`GET /api/notifications?limit=50`. `limit`: digits, at least 1, default 50, capped at 200; anything else is
400 `Invalid limit`.

200 `{ "notifications": ServerNotification[], "unread": number }`, most recent first (`at`, then `id`);
`unread` counts every unread notification of the user, not only the listed ones.

## notifications.markRead

`POST /api/notifications/read`. Body `{ "ids": uuid[] }` (1 to 200) or `{ "all": true }`. An id that is not
a uuid, an empty list or any other body is 400 `Invalid ids`. Ids that are not the user's are ignored.

200 `{ "ok": true }`.

## notifications.clear

`DELETE /api/notifications`. Deletes every notification of the user, read or not.

200 `{ "ok": true }`.

Source: none in the old backend (new routes); the rule problems come from `packages/imap/src/rules/apply.ts`.
