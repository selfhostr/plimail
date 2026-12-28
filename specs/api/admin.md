# Admin API: users, invites, sign-in settings

Routes under `/api/admin`. V1 covers user management and what sign-in depends on (sign-in settings,
invites, system email, security log). Session, cookie, tables and common rules are in
[auth.md](auth.md).

## Common rules

- Every route requires an admin (`requireAdmin`): no session user gives
  `401 { "error": "Not authenticated" }`; a user whose `is_admin` **in the database** is false gives
  `403 { "error": "Admin access required" }` (the session flag is not trusted, so a demoted admin loses
  access at once). Each admin request records activity (`last_seen_at`).
  (Source: `backend/src/middleware/auth.js:25-50`)
- A `:id` that is not a uuid answers `400 { "error": "Invalid id" }` before any query
  (`:identityId`: `"Invalid identityId"`). (Source: `backend/src/routes/admin.js:24-26`, `backend/src/utils/uuid.js`)
- Changes an admin makes to another account (password, recovery email, 2FA, delete, role) are written
  to `auth_events` with `actor_username` = the admin's current username read from the database.
  (Source: `backend/src/routes/admin.js:68-79`)
- CSRF header and screen lock rules of [auth.md](auth.md#request-chain) apply.

There is no "create user" route: an admin creates accounts through invites (or by opening
registration). "Reset" means setting a password for the user ([admin.setUserPassword](#adminsetuserpassword))
or turning off their 2FA ([admin.disableUserTotp](#admindisableusertotp)).

## admin.listUsers

`GET /api/admin/users?limit=&offset=`. `limit` defaults to 100, at most 200 (a non-number gives 100);
`offset` defaults to 0, never negative. A key sent twice (`?limit=1&limit=2`) reads as the old backend
read it, `parseInt` of its text (`1`), not as a 400. A negative `limit` reads as 1 (the old backend answered 500).

`200 { "users": AdminUser[], "total": number }`, ordered by `created_at` ascending. `AdminUser`:

| Field           | Type                 | Notes                                                                        |
| --------------- | -------------------- | ---------------------------------------------------------------------------- |
| `id`            | uuid                 |                                                                              |
| `username`      | string               |                                                                              |
| `created_at`    | ISO string           | snake case, as the old backend sends it                                      |
| `avatar`        | string or `null`     | only a `data:image/(jpeg                                                     | png | webp | gif);base64,...`value, anything else is`null` |
| `avatarColor`   | integer, optional    | palette index of the avatar ([auth.md#avatar-colour](auth.md#avatar-colour)) |
| `isAdmin`       | boolean              |                                                                              |
| `totpEnabled`   | boolean              |                                                                              |
| `lastSeenAt`    | ISO string or `null` |                                                                              |
| `recoveryEmail` | string or `null`     |                                                                              |
| `hasPassword`   | boolean              |                                                                              |
| `aiEnabled`     | boolean              | AI is removed; the column stays and the toggle still writes it               |

The admin page loads 100 and appends pages while `users.length < total`.

Source: `backend/src/routes/admin.js:30-66`, `frontend/src/components/AdminPanel.jsx:4448-4465`

## admin.updateUser

`PATCH /api/admin/users/:id`. Body: any of `{ isAdmin?: boolean, aiEnabled?: boolean, username?: string, recoveryEmail?: string | null }`.

- The admin sets `isAdmin: false` on themselves: `400 "Cannot remove your own admin status"`.
- `isAdmin` / `aiEnabled` not boolean: `400 "isAdmin must be true or false"` / `"aiEnabled must be true or false"`.
- `username`: same rules as registration (lower case, trimmed, 1-120, no control characters), errors
  `400 "Username required"` (not a string), `"Username must be between 1 and 120 characters"`,
  `"Username contains invalid characters"`.
- `recoveryEmail`: trimmed, lower case, empty or null clears; not like `a@b.c`: `400 "Invalid email address"`.
  Another account already has it: `409 "This recovery email is already used by another account."`
  and nothing in the request is written (the frontend shows `Save failed: <message>`); see
  [auth.updateRecoveryEmail](auth.md#authupdaterecoveryemail).
- Nothing given: `400 "Nothing to change"`. User missing: `404 "User not found"`.
- `isAdmin` or `recoveryEmail` given: the request needs the administrator's [confirmation](#adminbackupconfirm): else `403 reauth_required`
  (nothing written). The username and `aiEnabled` do not.
- Duplicate username: `409 "Username already taken"`.

In one transaction: update the columns; when the recovery email changed, delete the user's reset
tokens and email codes. After commit, a changed recovery email sends the same background notice to the
old address as [auth.updateRecoveryEmail](auth.md#authupdaterecoveryemail). An admin renaming themselves also updates `session.username`. Event
`admin_user_update`, whose `detail` says what changed (`administrator: yes`, `username: a → b`, `recovery address
changed`, `assistant: off`; never the address). Taking the role away locks the administrators' rows first: an
administrator who no longer is one by then gets `403 "Admin access required"`, so two of them cannot remove each
other and leave none ([admin.deleteUser](#admindeleteuser) alike). The target's session keeps its old `isAdmin` until its next `/auth/me`, but admin
routes re-check the database anyway.

`200 { "ok": true }`.

Source: `backend/src/routes/admin.js:100-189`

## admin.deleteUser

`DELETE /api/admin/users/:id`.

- Self: `400 "Cannot delete your own account"`. Missing: `404 "User not found"`.
- It needs the administrator's [confirmation](#adminbackupconfirm): else `403 reauth_required`.
- Stop the user's mail connections first (they look up the user's accounts), then delete the user:
  the cascade removes accounts, messages, sessions, passkeys, trusted devices and the rest.
- New: the user's sessions are also ended (the store's `destroyUser`, beyond the cascade) and their sockets
  closed. The deletion is the one a user's own deletion runs (`deleteUserAccount`, see
  [Account deletion](auth.md#account-deletion)).
- Once the user is gone, the filters and out-of-office replies Plimail put on their mail servers are stopped, in the
  background, as `accounts.delete?serverFilters=off` does; the server's log says the outcome for each account. A user's own
  deletion does the same. Nothing else is sent to the user's mail or DAV servers.
- Event `admin_user_delete` with `user_id` NULL and the deleted username (the row is gone).
- The user's Google accounts: their refresh tokens are read before the delete and revoked at Google after it,
  in the background, with the rules of `specs/api/oauth.md` ("Removal").

`200 { "ok": true }`.

Source: `backend/src/routes/admin.js:267-284`

## admin.disableUserTotp

`POST /api/admin/users/:id/totp/disable`. No body.

- Self: `400 "Use your account settings to manage your own 2FA."`. Missing: `404 "User not found"`.
- It needs the administrator's [confirmation](#adminbackupconfirm): else `403 reauth_required`.
- In one transaction: clear `totp_secret`, `totp_enabled = false`, delete **all** the user's API
  tokens (V1.1 table) and, new, all the user's TOTP recovery codes
  ([auth.md#totprecoverycodes](auth.md#totprecoverycodes)), and the user's trusted devices. Every session and device
  token of the user ends, as with [admin.revokeUserSessions](#adminrevokeusersessions): whoever turned it on may still
  be signed in. Event `admin_totp_disable`.

`200 { "ok": true }`.

Source: `backend/src/routes/admin.js:81-98`

## admin.setUserPassword

`POST /api/admin/users/:id/password`. Body: `{ password: string, pgpKeys?: array }`.

- `pgpKeys` for another user: `400 "Only your own keys can be re-encrypted"`.
- Password policy ([auth.md](auth.md#password-policy)): `400`. Missing user: `404 "User not found"`.
- It needs the administrator's [confirmation](#adminbackupconfirm): else `403 reauth_required`,
  for anyone's password, one's own included. Only an administrator who has none yet (a restore without secrets) sets
  their own first one without it: nothing could confirm them.
- In one transaction: lock the user row, store `pgpKeys` when given (V1.1, see auth.md open
  question 4), set the hash, delete the user's trusted devices, reset tokens, email codes, linked
  identities (V1.1), API tokens, the recovery address still waiting for its link and, for another user, passkeys. A
  mail then tells their recovery address.
- After commit: end every session of the user and their sockets, except the admin's current session
  when the admin targets themselves. Events `admin_password_set` (and `identity_unlinked` per removed
  identity).

`200 { "ok": true }`.

Source: `backend/src/routes/admin.js:191-240`

## admin.listUserIdentities

`GET /api/admin/users/:id/identities`. **V1.1-empty**.

V1: missing user `404 "User not found"`, else `200 { "identities": [] }`.

Source: `backend/src/routes/admin.js:242-248`

## admin.unlinkUserIdentity

`DELETE /api/admin/users/:id/identities/:identityId`. **V1.1-empty**.

V1: missing user `404 "User not found"`, else `404 "Identity not found"`.

Source: `backend/src/routes/admin.js:250-265`

## admin.getSettings

`GET /api/admin/settings`.

`200 { "settings": Record<string, string> }`: every `system_settings` row, values as stored text
(`'true'`, `'false'`, `'10'`, ...). The admin page reads `registration_open`, `internal_auth_disabled`,
`auth_max_attempts`, `auth_window_minutes`, `mfa_enforcement`, `mfa_device_trust`, `custom_css`,
`allow_private_hosts`, `allow_insecure_tls`, `allow_nonstandard_ports`. `system_email_config` is one of
the rows; its password is encrypted, as the old backend returned it.

Source: `backend/src/routes/admin.js:288-293`

## admin.updateSettings

`PATCH /api/admin/settings`. Body: any of the keys below; each is upserted on its own, in this order,
so a refused key after an accepted one leaves the earlier ones saved.

| Key                                                                    | Accepted                                                                                                                                  | Refusal (400)                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `registration_open`                                                    | boolean, else ignored                                                                                                                     |                                                                                                                                                                                                                                                                  |
| `api_tokens_enabled`                                                   | boolean, else ignored (API tokens on or off)                                                                                              |                                                                                                                                                                                                                                                                  |
| `internal_auth_disabled`                                               | boolean, else ignored                                                                                                                     | `true` with no enabled OIDC provider: `"Cannot disable password login: no enabled SSO providers are configured."`; with no identity linked to the admin: `"Cannot disable password login: link your account to an SSO provider first so you can still sign in."` |
| `auth_max_attempts`                                                    | integer 1-100 (parsed), unless null                                                                                                       | `"auth_max_attempts must be between 1 and 100"`                                                                                                                                                                                                                  |
| `auth_window_minutes`                                                  | integer 1-1440 (parsed), unless null                                                                                                      | `"auth_window_minutes must be between 1 and 1440"`                                                                                                                                                                                                               |
| `allow_private_hosts`, `allow_insecure_tls`, `allow_nonstandard_ports` | boolean, else ignored                                                                                                                     |                                                                                                                                                                                                                                                                  |
| `backup_include_mail`                                                  | `false`, else ignored: nothing is stored, and a row saved by an older version is deleted. Backups never include mail (see Backup format). | `true`: `"backup_include_mail cannot be turned on: backups never include mail, which stays on the IMAP server"`                                                                                                                                                  |
| `mfa_enforcement`                                                      | `off`, `required`, unless null                                                                                                            | `"mfa_enforcement must be \"off\" or \"required\""`                                                                                                                                                                                                              |
| `mfa_device_trust`                                                     | `never`, `7d`, `30d`, `permanent`, unless null                                                                                            | `"mfa_device_trust must be \"never\", \"7d\", \"30d\", or \"permanent\""`                                                                                                                                                                                        |
| `custom_css`                                                           | string up to 50000 characters, NUL removed                                                                                                | not a string: `"custom_css must be a string"`; longer: `"custom_css must not exceed 50,000 characters"`                                                                                                                                                          |

Every key but `backup_include_mail` and `custom_css` decides who gets in or how the servers are reached: a request that
holds one of them (not null) needs the administrator's [confirmation](#adminbackupconfirm), checked before the first key
is saved, else `403 reauth_required`.

Booleans are stored as `'true'` / `'false'`, numbers as their decimal string. Side effects: new rate
limit values apply at once (no restart); turning `internal_auth_disabled` on or `mfa_enforcement` to
`required` also revokes API tokens no longer allowed (V1.1, empty table). Connection policy caches are
refreshed.

In V1 no OIDC provider exists, so `internal_auth_disabled: true` is always refused with the first
message: password sign-in cannot be turned off.

Event `admin_settings_update` when something changed, also when a later key was refused: `detail` names each key with
its old and new value (`mfa_enforcement: required → off`), `custom_css` by its name alone.

`200 { "ok": true }`.

Source: `backend/src/routes/admin.js:309-447`

## admin.getAuthEvents

`GET /api/admin/auth-events?limit=&offset=&kind=&from=&to=`. `limit` default 100, at most 500; `offset` default 0.
`kind`: `all` (default), `failed`, `admin` (types that start with `admin_`) or `signin` (the others). `from`
(included) and `to` (excluded): ISO date-times. `400` for a value that is none of these.

`200 { "events": AuthEvent[], "total": number }`, newest first; `total` counts what the filter keeps. `AuthEvent` is the raw row:
`{ id: number | string, event_type, username: string | null, user_id: uuid | null, actor_username: string | null, ip: string | null, success: boolean, created_at: ISO string, detail: string | null }`.
`detail`: what an administrator's action on an account was about (admin-user-accounts), else null.
`id` is a `BIGSERIAL`; node-postgres returns it as a **string**, which the frontend only uses as a key.

Source: `backend/src/routes/admin.js:295-307`

## admin.exportAuthEvents

`GET /api/admin/auth-events/export?format=csv|json&separator=comma|semicolon&kind=&from=&to=`. The same events as a
file (`Content-Disposition: attachment`, `plimail-audit-<date>.<format>`), newest first, written while they are read:
at most 50 000, the most recent ones.

- `csv` (default): UTF-8 with a byte order mark, `created_at_utc` (`YYYY-MM-DD hh:mm:ss`), `event_type`, `username`,
  `actor_username`, `ip`, `success`, `user_id`, `detail`. Cells are quoted, and one a spreadsheet would run as a formula
  (`=`, `+`, `-`, `@`, tab) starts with an apostrophe. `separator`: Excel splits on the semicolon in most European
  settings; default comma.
- `json`: an array of `AuthEvent`.

The log holds no user agent, so the file has none. The download itself is logged first, as `admin_audit_export`.
`429` past 20 downloads in 10 minutes per admin.

## admin.listInvites

`GET /api/admin/invites?limit=&offset=`. `limit` default 100, at most 200.

`200 { "invites": Invite[], "total": number }`, newest first. `Invite` is the raw row joined with the
user who used it: `{ id, email, token, created_at, expires_at, used_at: string | null, used_by_username: string | null }`.
The page splits pending (`!used_at && expires_at > now`) from used or expired invites. An invite, used or not, is
deleted 30 days after its expiry (checked every hour).

Invite tokens stay stored in clear, unlike reset tokens (SHA-256): the page builds each pending
invite's "Copy link" from `token` in this list (`AdminPanel.jsx:4852`), so a hash would make that
button copy a dead link. Open decision from the security audit: keep it, or hash tokens and accept that
the list can no longer give the link back (the link is still in the creation answer and the email).
If hashed, the lookups in `auth.register` and `auth.validateInvite` must accept both forms until the
invites created before (7 days at most) have expired.

Source: `backend/src/routes/admin.js:451-467`, `frontend/src/components/AdminPanel.jsx:4574-4575`

## admin.createInvite

`POST /api/admin/invites`. Body: `{ email: string, expiresInDays?: 1 | 3 | 7 | 30 }` (7 by default, and for any other
value).

- Missing or not like `a@b.c` after trim: `400 "Valid email address required"`.
- Inserts the invite (email trimmed, lower case; random 32-byte hex token; expires after those days;
  `created_by` = admin) **before** checking `APP_URL`: without `APP_URL` the row is kept and the answer
  is `500 "APP_URL is not configured, set it in .env before sending invites."` (the old text joins the
  two parts with a long dash). The new backend checks `APP_URL` first and does not insert; it keeps the
  status, which the admin page shows as an error.
- Link: `<APP_URL>/register?invite=<token>`.
- Sends `You've been invited to Plimail` through the system email, else the admin's first enabled
  account with SMTP. A send failure does not fail the request.
- Event `admin_invite_create`, with the address as its user; `admin_invite_delete` when it is revoked.

`200 { "ok": true, "inviteUrl": string, "emailSent": boolean, "emailError": string | null }`.
`emailError` is `"Mail server error. Check your SMTP account settings."` for connection and
authentication errors, else `"Failed to send invite email."`, and `null` when sent or when no transport
exists (then `emailSent: false`). With sending switched off (`SMTP_DISABLED`, see [mail-send](mail-send.md#sending-switched-off-smtp_disabled)) the invite
is created and `emailError` is `"Sending mail is turned off on this server (SMTP_DISABLED)."`.

Source: `backend/src/routes/admin.js:469-600`

## admin.deleteInvite

`DELETE /api/admin/invites/:id`. Deletes the row if any (no 404). `200 { "ok": true }`.

Source: `backend/src/routes/admin.js:602-605`

## admin.getSystemEmail

`GET /api/admin/system-email`.

`200 { "config": null }` when unset or unreadable, else
`200 { "config": { host, port, tls, user, pass, fromName, fromEmail } }` where `pass` is
`"••••••••"` when a password is stored, else `""`. The stored password is never returned.

With a `config`, `lastFailure` is `{ at: ISO instant, message }`, the last send or test with it that failed since
the server started (the SMTP error as it came, 500 characters at most; a refused recipient does not count), or
`null` once a send or a test worked or the configuration was replaced or deleted. Kept in memory, nothing is
written. Absent from an older server.

Source: `backend/src/routes/admin.js:609-621`

## admin.saveSystemEmail

`POST /api/admin/system-email`. Body: `{ host: string, port?: number | string, tls?: string, user: string, pass?: string, fromName?: string, fromEmail?: string }`.

- `host` or `user` missing: `400 "SMTP host and username are required"`.
- Host refused by the host check (private hosts allowed only when `allow_private_hosts`): `400` with
  the host check message.
- It needs the administrator's [confirmation](#adminbackupconfirm): else `403 reauth_required`
  (this server carries the reset links and sign-in codes of everyone).
- `pass` empty or equal to the placeholder `"••••••••"` keeps the stored password; otherwise it is
  stored encrypted (AES-256-GCM, `ENCRYPTION_KEY`). Without `tls`, the stored one stays. The stored password is only kept while `host`, `port`, `tls` and
  `user` stay the same: else `400 { error, code: "password_required" }`, nothing written.
- Event `admin_system_email_update`, `detail` the server and user (`old:587 → new:587, user`).
- Stored JSON: `port` parsed, default 587; `tls` default `STARTTLS`; `fromName` default `Plimail`;
  `fromEmail` default `user`.

`200 { "ok": true }`.

Source: `backend/src/routes/admin.js:623-665`

## admin.testSystemEmail

`POST /api/admin/system-email/test`. Opens an SMTP connection and authenticates, sends nothing.

- Unset: `400 "No system email configured"`. Unreadable JSON: `500 "Corrupted system email config"`.
- No password: `400 "No password stored, save the configuration first"` (the old text used a long dash).
- Connection or authentication failure: `400` with the SMTP error message. The same check runs once at start, in the
  background: only a server that offers no STARTTLS, and so gets nothing (below), is logged.
- Sending switched off (`SMTP_DISABLED`, see [mail-send](mail-send.md#sending-switched-off-smtp_disabled)):
  `503 { error, code: "smtp_disabled" }` before any other check; no connection is opened.

TLS, here and for every system mail: implicit on port 465, else STARTTLS, required; certificates verified. A server
that does not offer STARTTLS gets neither the password nor a mail, unless `allow_insecure_tls` is on and the server is on
the instance's own network (then STARTTLS when offered). `200 { "ok": true }`.

Source: `backend/src/routes/admin.js:667-698`

## admin.deleteSystemEmail

`DELETE /api/admin/system-email`. It needs the administrator's [confirmation](#adminbackupconfirm): else `403 reauth_required`. Deletes the setting. Event `admin_system_email_delete`. `200 { "ok": true }`.

Source: `backend/src/routes/admin.js:700-703`

## admin.listOidcProviders

`GET /api/admin/oidc`. **V1.1-empty**. V1: `200 { "providers": [] }`.

Source: `backend/src/routes/admin.js:720-729`

## admin.createOidcProvider

`POST /api/admin/oidc`. **V1.1-empty**. V1: `400 { "error": "Single sign-on is not available on this server." }`.

Source: `backend/src/routes/admin.js:731-802`

## admin.updateOidcProvider

`PATCH /api/admin/oidc/:id`. **V1.1-empty**. V1: `404 { "error": "Provider not found" }`.

Source: `backend/src/routes/admin.js:804-910`

## admin.deleteOidcProvider

`DELETE /api/admin/oidc/:id`. **V1.1-empty**. V1: `404 { "error": "Provider not found" }`.

Source: `backend/src/routes/admin.js:912-919`

## admin.backupReauth

`GET /api/admin/backup/reauth`, admin. A backup holds every account's credentials and a restore replaces the
whole instance, so an unlocked admin browser is not enough for either: the admin confirms who they are
first, and the confirmation lasts **5 minutes, in this session only** (`session.data.backupConfirmation =
{ userId, until, gen }`). Locking the screen ends it, also one that was still being checked then: `gen` is the session's
`lockGen`, which every unlock moves.

The same confirmation is asked, with `403 { "error": "Confirm your identity first", "code": "reauth_required" }`, by
every administrator route that would otherwise lead around it: [admin.setUserPassword](#adminsetuserpassword),
[admin.disableUserTotp](#admindisableusertotp), [admin.createUser](#admincreateuser) for an administrator,
[admin.updateUser](#adminupdateuser) for `isAdmin` and `recoveryEmail`, [admin.saveSystemEmail](#adminsavesystememail)
and the writes of [the accounts of a person](#admin-user-accounts). It is asked too by what cannot be taken back or
lowers the guard for everyone: [admin.deleteUser](#admindeleteuser), [admin.revokeUserSessions](#adminrevokeusersessions),
[admin.deleteSystemEmail](#admindeletesystememail) and the sign-in and connection keys of
[admin.updateSettings](#adminupdatesettings). With a device token, whose session is never
stored: `403 { "error": "Only in a browser", "code": "browser_only" }`.

It is given by [admin.backupConfirm](#adminbackupconfirm), or by a passkey
([passkeys.confirmVerify](auth.md#passkeysconfirmverify)), which also serves who lost their authenticator.

A means set less than **one hour** ago confirms nothing (it may be the work of whoever is there now): a password
changed, reset or set by an administrator, an authenticator turned on, a passkey added. An older one still does: the
password while the authenticator is new, or an older passkey. `reauth` already names the one that counts; when none
does, `newUntil` (ISO time) says until when, and confirm answers `400 { error, reauth, code: "means_too_new" }`. The
age is that of the event written in the transaction that sets the means (`password_changed`, `password_reset`,
`admin_password_set`, `totp_enabled`), or of the passkey. Ending someone's sessions or resetting their two-factor sets
no password, and makes nobody wait. A first sign-up is not a change.

`200 { "reauth": "password" | "totp" | "totpSetup" | "oidc", "confirmedUntil": string | null, "newUntil"?: string }`:

- `oidc`: the admin has no password, or password sign-in is turned off. V1 has no single sign-on, so such an
  admin cannot back up or restore (confirm answers 400).
- `totp`: two-factor is on: the code confirms, not the password.
- `totpSetup`: `mfa_enforcement` is `required` and the admin has no authenticator yet.
- `password` otherwise.

`confirmedUntil`: ISO time until which the last confirmation counts, or null.

Source: `backend/src/routes/backup.js:28-37`, `backend/src/services/apiTokenReauth.js` (`reauthFor`),
`frontend/src/components/BackupSettings.jsx:120-160`

## admin.backupConfirm

`POST /api/admin/backup/confirm`, admin. Body `{ "password"?: string, "totpCode"?: string | number }`, the
field `reauth` asks for.

- `200 { "confirmedUntil": string }`: five minutes from now. A checked password also counts as a fresh
  re-authentication for `requireReauth` (specs/api/auth.md).
- `400 { "error": "Incorrect password", "reauth": "password" }` (an `auth_events` row `login_fail`), or
  `400 { "error": "Confirm with your current two-factor code", "reauth": "totp" }` (wrong, missing or replayed
  code: each code confirms once), `400` with `reauth: "totpSetup"` or `"oidc"` (cannot confirm here).
- `429 { "error": "Too many attempts. Try again later.", "reauth" }` with `Retry-After`: the sign-in budget
  for a password (per username and address), 5 per 15 minutes per user for a code.

Source: `backend/src/routes/backup.js:39-51`, `backend/src/services/backupConfirmation.js`

## admin.backupCheck

`GET /api/admin/backup/check?scope=`, admin. Asked before a download or a restore so a problem shows on the
page. `scope` is read and ignored: there is only one scope, the setup (no mail: it syncs again from IMAP).

- `200 { "ok": true, "chatFiles": { "count", "bytes" }, "channelFiles": { "count", "bytes" }, "maxBytes" }`: the files of the
  team chat there are now, those of the channels alone (what a backup without secrets holds), and the
  largest file this server restores (`BACKUP_MAX_BYTES`). The page shows both next to the choice of the files.
- `403 { "error": "Confirm it is you before a backup or a restore.", "code": "reauth_required" }`.
- `409 { "error", "code": "job_running" }`: an export or a restore is running.
- `500 { "error": "Tables not classified for backup: <names>", "code": "unclassified" }`: a migration added a
  table or a column with no backup decision (see [Backup content](#backup-content)); no backup until fixed.

Source: `backend/src/routes/backup.js:53-59`

## admin.backupPrepare

`POST /api/admin/backup/prepare`, admin, confirmed. New: the download is a browser navigation, which cannot
carry a passphrase, so the archive is built here and handed out by a one-time link.

Body `{ "includeSecrets"?: boolean (default true), "includeChatFiles"?: boolean (default true), "passphrase":
string }`. `includeChatFiles: false` leaves out the bytes of the files of the team chat ([Team chat](#backup-team-chat)).
The passphrase is always
required, 12 to 1024 characters (counted in code points): it encrypts and signs every backup, and seals its secrets when
they are included. It is never stored or logged.

- `200 { "token", "expiresAt", "filename", "backupId", "size", "includesSecrets", "counts": { <kind>: n },
  "warnings": [{ "code", "message" }] }`. The front then navigates to `GET /api/admin/backup?token=<token>`
  within 10 minutes. Warning codes: `no_secrets`, `undecryptable_secrets` (stored values that do not decrypt
  with `ENCRYPTION_KEY` were left out, the backup is still made), `passkeys_excluded` (always),
  `chat_included` (the server has a team chat: its private conversations are in the file) or, without secrets,
  `chat_private_left_out` (its channels are, not its private conversations), `chat_no_files` (they are,
  without their files, and there are some), `over_restore_limit` (first; this server would refuse the file at a restore, see `BACKUP_MAX_BYTES` below: the backup
  is still made), with `over: { "what": "file" | "content", "size", "max", "setting" }` in bytes, `setting` being the
  smallest `BACKUP_MAX_BYTES` that takes it.
- `400 { "code": "weak_passphrase" }`, `400 { "code": "chat_files_too_large" }` (with its files the backup would be over
  2 GiB, the most `BACKUP_MAX_BYTES` can allow: no server could restore it; without them it can be made), `403 reauth_required`, `409 job_running`, `500 unclassified` or
  `500 { "code": "backup_failed" }`, `500 { "code": "disk_full" }` (the disk of the database; also from a restore).

Effects: one snapshot in a `REPEATABLE READ` transaction holding the backup advisory lock; the finished file, encrypted,
waits in the database (`backup_chunks`, 1 MiB a row) until downloaded, replaced by the next prepare (one at a time) or
expired; `auth_events` row
`backup_export`; an info log line with `backupId`, `includeSecrets` and the counts (never a secret).

## admin.backupDownload

`GET /api/admin/backup?token=`, admin. Replaces the V1.1-empty `backup.download`.

- `200` `application/gzip`, `Content-Disposition: attachment; filename="plimail-backup-<time>.tar.gz"`,
  `Cache-Control: no-store`. The token works once, for the admin who prepared it, for 10 minutes; the
  file is deleted when it expires or once it has left. It is read a slice at a time, each once the one before has left;
  a client that takes nothing for 180 s is cut off. The token travels in the query string, so a reverse proxy
  may log it: it is 256 random bits, single use, bound to the admin's session and short-lived.
- `403 { "error": "Start a backup from Plimail settings." }` when `Sec-Fetch-Site` is `cross-site` or
  `same-site` (a navigation the CSRF header cannot guard).
- `404 { "code": "prepare_first" }` without a token (the old front's `?scope=` link), `404 { "code":
  "token_unknown" }` for an unknown, used or expired one.

Source: `backend/src/routes/backup.js:61-96`

## admin.backupRestore

`POST /api/admin/backup/restore?mode=replace&dryRun=1|planHash=<hex>&confirm=wipe`, admin, confirmed, CSRF
header. Body: the archive, `Content-Type: application/gzip` (or `application/x-gzip`), at most
`BACKUP_MAX_BYTES` (default 50 MiB). Header `X-Backup-Passphrase`: the passphrase, percent-encoded
(`encodeURIComponent`), always required.

Two calls, the same file each time:

1. **Dry run** (`dryRun=1`): every check, nothing written. `200` plan: `{ "dryRun": true, "mode": "replace",
   "backupId", "createdAt", "app", "includesSecrets", "counts": { <kind>: n }, "existing": { <table>: n },
   "needsWipeConfirm", "alreadyRestored", "staysSignedIn", "warnings": [{ "code", "message" }], "planHash" }`.
   A warning may carry `items`, the people or addresses it is about. What the restore turns back to the day of the
   backup is named: `goes_back` or `goes_back_no_secrets` (always, unless `alreadyRestored`), `admins_back`
   (administrators in the backup, not today), `users_back` (accounts deleted since; not on a server with one user),
   `passwords_back`, `two_factor_off`, `recovery_back` (a password, two-factor or recovery address that differs),
   `accounts_renamed` (`now → then`: the same account has another name in the backup; `accounts_renamed_apart` when the backup has no
   secrets, as it then loses its private conversations of this server),
   `forwards_back` (`user: address` of the mail rules that forward again). Other codes: `no_secrets` (it also says
   that five minutes are left after the restore to set the passwords), `passkeys_excluded`, `signed_out` (no admin of the same username in the
   backup: the restoring admin is signed out after), `sensitive_settings` (the restore changes a sign-in or
   connection setting, the custom CSS, the system email or the assistant's account, or brings single sign-on providers or instance
   keys; the message names them), `scheduled_paused` (the backup holds scheduled messages: they come back
   paused), `not_encrypted` (a file of format 1: all but its secrets can be read without the passphrase),
   `chat_deleted` (this server has a team chat and the backup is from before the chat was in backups: the restore
   deletes it and brings none back), `chat_absent` (same backup, on a server without a chat: it holds no conversation),
   `chat_goes_back` (this server has a team chat and so has the backup: what was written since is deleted),
   `chat_files_lost` (it was made without the files, and this server has some: all of them are deleted for good),
   `chat_no_files` (the backup was made without the files of the chat), for a backup without secrets
   `chat_teams_go_back` and `chat_team_files_lost` in place of `chat_goes_back` and `chat_files_lost` (the channels only), and one of
   `chat_private_kept`, `chat_private_absent`, `chat_private_lost`, `chat_private_some_lost`
   ([Team chat](#backup-team-chat)), `other_version`.
2. **Execution** (`planHash` of the dry run): `200` `application/x-ndjson`, one progress line per record kind
   `{ "kind", "rows" }` (rows so far), then the result line `{ "ok": true, "mode": "replace", "backupId",
   "rows", "counts", "alreadyRestored", "signedOut" }`. The whole restore is done when the answer is sent.

Refusals, all before any write (`{ "error", "code" }`):

- `400`: `unsupported_mode` (`mode=merge`: not in this version), `invalid_passphrase` (header not
  percent-encoded), `invalid_backup`, `unsupported_format` (newer format or record version), `tampered` (a
  sha256 or the manifest signature does not match, or a sealed secret does not open), `passphrase_required`,
  `wrong_passphrase`, `too_large` (unpacks past the limits below), `plan_required`.
- `400 nobody_back`, from the dry run on, with `items`, the administrators of the backup: none of them could sign in
  after the restore, and none has the name of the restoring admin, who would be signed out. Only a password lets
  someone in (passkeys are not carried, a reset link needs a password); where two-factor is required, a person
  without it who has a recovery address also needs the system email of the backup. When the restoring admin stays
  signed in the plan says it instead: `no_secrets`, `only_you` (no administrator could sign in again),
  `admins_no_way` (some could not). `internal_auth_disabled` is restored as `false`: there is no single sign-on.
- `408 upload_stalled`: nothing came for 180 s, or the whole upload took more than 6 hours. The 300 s a request has to arrive whole, on every other route, do not
  hold for this one once the administrator is known (`apps/api/src/requestTime.ts`).
- `403 reauth_required` (body not read), `409 job_running`, `409 plan_changed` (the file or the instance is
  not what the dry run saw), `409 wipe_required` (users other than the restoring admin exist and `confirm=wipe`
  is missing), `413 { "code": "too_large", "maxBytes", "over"? }` (`over` as in the warning of `admin.backupPrepare`, also on a
  `400 too_large` that a higher `BACKUP_MAX_BYTES` would take; the message names the setting and its value), `415 unsupported_type`, `500` unexpected
  (nothing changed).

Execution, `replace`:

- One transaction holding the backup advisory lock (`pg_try_advisory_xact_lock`, also taken by an export) and
  `lock_timeout` 30 s. The plan hash is checked again inside it.
- The mail cache tables are truncated, then every user is deleted (cascading to everything that hangs from
  a user: accounts, calendars, contacts, sessions...), the organisations of the team chat with everything in
  them (they do not hang from a user: left there, whoever administers the restored server could read them), the OIDC providers, the system settings, and the
  instance keys when the backup has secrets. `auth_events` stays (its `user_id` becomes null).
- Records are inserted with their **original ids** (the instance was emptied, and ids are referenced from
  preferences, signature HTML and the sealed scheduled messages). Secrets are re-encrypted with this
  instance's `ENCRYPTION_KEY`, so a backup moves between instances. A record that does not fit the schema
  rolls everything back (`400 invalid_backup`, naming the record kind and the SQLSTATE, never the database's
  message).
- A backup without secrets restores as one: users without a TOTP secret have two-factor off, OIDC providers
  are disabled, whatever the records say.
- **Scheduled messages come back paused** (`status: "paused"`, `pauseReason: "restored"`), whatever their status
  was: one may have been sent or deleted since the backup, or still leave from the server the backup comes from.
  Nothing is sent until its owner says so, with a confirmation (`409 confirm_restored`, mail-send.md).
- The upload is first written to the database as it came (`backup_chunks`, deleted at the end of the request, whatever
  its end), then read as many times as needed: once in full for every check, once more to write the team chat.
- The plan is refused as changed for what a person changed, never for what the server writes by itself: the progress
  of its walk over the old mails (`inline_images_backfill`), the contacts made from incoming mail, what the calendar
  and address book accounts bring, the scheduled and snoozed mails whose time comes, the signature images cleaned up,
  the messages, reactions and files of the team chat (people write there all day; its organisations, members, teams,
  rooms, bots and webhooks do count)
  (`byPeople` in apps/api/src/backup/tables.ts). The transaction replaces those as the rest.
- Idempotent: the setting `backup_restored` keeps `{ backupId, fingerprint, at }`. The same backup sent again
  while nothing changed answers `alreadyRestored: true` and writes nothing. What counts as a change: the number of
  rows of each table, the users with their password, two-factor, rights and recovery address, and the settings.
- The WebSockets of every previous user are closed.
- A request that was under way during the restore sends no cookie for a session the restore ended: it would take
  the place of the new one in the restoring admin's browser.
- The web app shows only the restore, in every tab of that browser, from the execution to « Continue »
  (apps/web/src/app/restoring.ts): then every page is loaded afresh, without its offline copy.
- Around the write: the scheduled sender stops, the mail connections of the previous users close; after the
  commit (or a failure) they start again, for the restored users. No process restart.
- Every other session ends with its user. The restoring admin moves to a new session of the backup's admin of
  the same username (case-insensitive), or is signed out (`signedOut: true`).
- `auth_events` row `backup_restore` (actor = the restoring admin), an info log line with `backupId`, mode,
  counts. Never a secret.

Not in V1: `merge` mode (add to an instance, conflicts by natural key), and the import of the previous backend's backup format.

Source: `backend/src/routes/backup.js:98-200`, `backend/src/services/backup.js`

## Backup format

`plimail-backup-<time>.tar.gz`: a gzip-compressed ustar archive of regular files. Since format 2 it tells nothing of the
instance without the passphrase, with or without secrets. In format 3 it holds, in this order:

- `manifest.json`: `{ "kind": "plimail-backup", "format": 3, "backupId", "encryption": { "kdf", "aead":
  "aes-256-gcm", "file": "backup.enc", "check" } }` (`BackupEnvelope` in the contract);
- `backup.enc`: the whole archive below, encrypted: nonce (12 bytes), tag (16), ciphertext, under the key of
  [Backup secrets](#backup-secrets), additional data `plimail-backup:1:<backupId>:archive`;
- `chat/<n>.enc` (`n` on 8 digits, from `00000001`): the streamed part of the team chat ([below](#backup-team-chat)).

A **format 2** file has only the first two: it was made before the team chat was in backups. It restores as before.
A **format 1** file, made by an older Plimail, is the archive below by itself: only its secrets are encrypted, so
contacts, calendars, users and settings can be read by whoever has the file. It still restores, and its plan says so
(`not_encrypted`). An older server refuses a newer format with `unsupported_format`, before anything is written.

The archive (its own manifest keeps `"format": 1`):

| Entry                 | Content                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.json`       | `{ "kind": "plimail-backup", "format": 1, "backupId", "createdAt", "app": { "name", "version" }, "scope": "setup", "entities": { <entity>: { "file", "count", "sha256" } }, "files": [{ "path", "size", "sha256" }], "includesSecrets", "secrets": { ... }, "excluded": [<table>], "chat"?: { "files": boolean, "private"?: boolean } }` (`BackupManifest` in the contract) |
| `data/<entity>.jsonl` | one record per line, `{ "kind", "v": 1, "data": { <field>: value } }` (`BackupRecord`); entities `users`, `system`, `signatures`, `accounts`, `rules`, `calendars`, `contacts`, `chat`, `pgp`, `scheduled`, `snoozed`                                                                                                                                                       |
| `secrets.jsonl.enc`   | one sealed secret per line, `{ "id", "iv", "ct", "tag" }`                                                                                                                                                                                                                                                                                                                   |
| `files/<kind>/<id>`   | bytes moved out of the records (signature images, chat profile photos)                                                                                                                                                                                                                                                                                                      |

In `data`: dates are ISO text, a secret field is `{ "$secret": "<id>" }`, a file field `{ "$file": "<path>" }`,
other bytes `{ "$bytes": base64 }`. A reader accepts `format` and record versions up to its own and refuses
newer ones, unknown kinds, unknown fields and entries the manifest does not list. Limits: 4 MiB per line,
8 MiB per file, 20 000 entries, unpacked size at most 256 MiB, or five times `BACKUP_MAX_BYTES` when that is more, and at most 100 times the upload (a
decompression bomb is refused while unzipping), paths of lower-case segments only (no `..`, no absolute
path, no link or device entry).

## Backup secrets

Never in the clear and never under `ENCRYPTION_KEY`: decrypted from it on export, sealed with a key derived
from the admin's passphrase: scrypt (`N` 2^17, `r` 8, `p` 1, 16-byte salt, 64 bytes out: AES key then HMAC
key), AES-256-GCM with a random 12-byte nonce per value and additional data `plimail-backup:1:<backupId>:<id>`.
The `secrets` block of the manifest is always present, with or without secrets: the passphrase
authenticates every backup. It holds `kdf`, `aead`, `file`, `count`, `sha256`, `check` (a fixed text
sealed with the key: a wrong passphrase is told apart from a damaged file) and `mac` (HMAC-SHA256 of the
manifest serialized with `mac` empty), which makes every checksum of the archive authentic. The MAC is
checked before any record is read. A reader refuses scrypt above `N` 2^18, `r` 8, `p` 2 (256 MiB), a manifest
without the block, and a block that holds secrets while `includesSecrets` is false.

A secret field of a record holds only a `{ "$secret" }` reference to a sealed value, null, or its "without"
value (`''` for the NOT NULL passwords): a value in the clear is refused (`400 invalid_backup`), so a
chosen password hash, TOTP secret or key never reaches the database. In a backup without secrets a
reference is refused too, as is a record of a kind that needs its secret (instance key, recovery code,
private PGP key, scheduled message), and the system email setting must be an object whose `pass` is null.

Secret fields: `users.password_hash`, `totp_secret`, `lock_pin_hash`; mail account passwords and OAuth
tokens; CalDAV and CardDAV passwords; OIDC client secrets; the system email password; `instance_keys`; private
PGP keys; TOTP recovery code hashes; the sealed parts of scheduled messages; the token hashes of the chat's bots and incoming webhooks. Without secrets: the private conversations of the chat are left out ([Team chat](#backup-team-chat)), users have no
password (reset link) and no two-factor, accounts are restored with `sync_error_code: "auth_failed"`, OIDC
providers disabled, private PGP keys, recovery codes, scheduled messages and the chat's incoming webhooks are left out,
and its bots come back disabled, with no token that works (a new one is made for each).

## Backup content

Carried (`apps/api/src/backup/tables.ts`, insert order): users, OIDC providers and identities, TOTP recovery
codes, instance keys, system settings, signatures and their images, mail accounts, JMAP sessions (session URL
and account id; the epoch moves on by one so the resynced mail never matches an older ref), aliases, notification
folders, folder sync exclusions, address proofs already made, inbox rules, block list, CalDAV accounts, calendars, events, invitation
replies, shares and their recipients, address books, contacts, groups and members, CardDAV accounts and books (sync state reset),
the [team chat](#backup-team-chat), PGP keys, scheduled messages still waiting (`scheduled`, `paused`, `editing`; restored paused) with their
attachment chunks, snoozed messages. Left out of carried tables: last activity, AI columns, sync bookkeeping,
send claims and edit leases.

Excluded, with the reason in `EXCLUDED`: sessions and epochs, trusted devices, device tokens, push
subscriptions and devices, **passkeys** (bound to the domain: users re-enrol), API, reset, OTP and recovery
tokens, invites, `auth_events`, notifications, the mail cache (folders, messages, invitations, unfetchable
UIDs, pending flags, rule forwards, the JMAP Email and mailbox maps), attachment uploads, cached CardDAV cards, calendar public links, the search text of the events (its trigger writes it again), the reminders already pushed, removed
features (secure messages, AI), the OAuth clients of the admin page (entered again after a restore), V1.1 category lists, `schema_migrations`, the TOTP replay guard, address code send limits, one-time migration markers, the
mobile change feed (its triggers write it again). The `.env` is never
included. A test fails, and `admin.backupCheck` answers 500, when a table or a column of the schema is
neither carried nor excluded.

## Backup team chat

The channels of the team chat are in every backup made since format 3; before, a restore deleted them for good. Its
**private conversations are only in a backup with secrets** (decided by Noé, 2026-12-26).

**What is private.** A conversation is shared when the administrators of the organisation are always in it: the teams
(`kind: team`), whoever their members are, posts channels and bot channels included. Everything else is private: a direct
message, with an [external person](chat.md#external-people) or once closed too, and any kind of conversation still to
come until it is named in `SHARED_CONVERSATIONS` (apps/api/src/backup/tables.ts). A reply, a reaction, a file follows its
conversation. A voice room holds no message and its administrators are in it: all are in every backup, `hidden` ones too.

**Without secrets**, nothing of a private conversation is in the file: no row of any table (the conversation, who is in it,
read marks, mute and hide choices, messages, edits, replies, reactions, previews, files, voice notes), no count, and no
trace: the messages of the channels are numbered again from 1, and the read marks with them, as holes would tell how much
was written elsewhere and when. The manifest says `"private": false`.

**Who can read them.** Whoever has a file with secrets and its passphrase reads every private conversation of the instance. This is
the protection backups already have, and no more: an administrator makes one after confirming who they are, the event
`backup_export` is written, the whole file is encrypted with the passphrase, and the same file (with its secrets) already
opens every mailbox. The page says it before the backup is made, and again when it is ready.

**In it**, small tables, as records of the entity `chat`: organisations, people and members, conversations, who is in
them with their read marks and the channels they have not opened yet, mute and hide choices, posts channels, incoming webhooks, bots, their commands and channel,
voice rooms, their members and who hid them, profile (photo, status, title, presence settings) and member addresses.
**Streamed**, in `chat/<n>.enc`: messages (their `seq` kept: read marks and links point at it), edits and deletions,
replies, posts, reactions, link previews, authorship of the bots, files and voice notes with their transcription.

**Not in it**: files not sent yet (deleted after a day), when a bot was last seen, who is online or in a call, and
the push subscriptions, sign-ins and thumbnails, as for the rest.

**Without the files** (`includeChatFiles: false`): the messages keep the name, type and size of theirs, without the bytes.
After the restore such a file is `missing: true` ([chat.md#files](chat.md#files)); a voice note keeps its transcription.

**Tokens.** Only hashes exist. They follow [Backup secrets](#backup-secrets): sealed, never in the clear. With secrets,
webhook addresses and bots work again after a restore; without, webhooks are gone and bots are off until given a new token.

**Size.** Nothing of the streamed part is held whole in memory, on either side: rows are read 200 at a time, a file in
slices of 1 MiB, and what is made or received waits, encrypted, in `backup_chunks` (migration 0107, an unlogged table: the
container has no disk of its own). A restored file is put together by the database, from a temporary table.
`BACKUP_MAX_BYTES` bounds the upload as for the rest. The database needs free room of up to three times the file: the file,
what is restored from it, and what it replaces until the transaction ends. The table is emptied with TRUNCATE when no
other file is in it, which gives its room back at once. Its process says every 20 s that a file is wanted; one nobody
spoke for in 2 minutes was left by a process that died, and is deleted (looked for at the start and every 2 minutes). A process never deletes the ones it holds itself.

**Time.** The chat's tables are locked for the whole write: from half a minute to several minutes for
400 MB, more for 2 GB, and the page says so. Meanwhile `/api/health` answers `ok` without the database, so that nothing
starts the server again and cuts the restore.
The answer comes at the end, its status and the new session's cookie with it: a proxy has to wait that long.

**Parts.** Each `chat/<n>.enc` is nonce (12 bytes), tag (16), ciphertext under the key of the backup, additional data
`plimail-backup:1:<backupId>:chat:<n>`: none can be changed, moved, repeated or taken from another backup. Its first byte
once open says what it is: `1` records, raw deflate of lines as in `data/<entity>.jsonl`; `2` a slice of the file announced by the
last record before it (`"data": { "$stream": <bytes> }`); `3` the end, `{ "counts": { <kind>: n } }`: a file cut
short, or whose counts differ, is refused. A part opens to at most 8 MiB, and all the records together to at most 200 times
their size in the file once over 1 GiB. Refused too: a file whose record gives another size than its bytes, a message
numbered outside 1 to 10^15, a link preview whose page or picture is not at an `http` or `https` address.

**One moment.** Everything is read in the snapshot of the rest of the backup: a message written meanwhile is not in it, and
none is in it without its conversation or its author.

**Restoring a backup without secrets over private conversations.** They stay: one that somebody can still read after the
restore, that is of whose members one at least is in the same organisation in the backup, by id and under the same username
(whatever its case). An account that has another name in the backup counts as gone: a person renamed since cannot be told from
a file made to hand the account, and what was written to it, to someone else. The other person keeps the conversation. To
keep it for a person really renamed, give the account its name of the backup before the restore. A recovery address that differs is
only said (`recovery_back`): people change it themselves. They are copied to tables of the transaction before the chat is emptied, and written
back after everything of the backup, so that nothing in the file can enter them. What pointed at an account the backup does not have
follows the foreign keys, as when an account is deleted: the message stays without its author, the reaction goes, and the
other person keeps the conversation, closed. A conversation of which nobody is left is deleted, and the plan says so in red (`chat_private_lost`,
`chat_private_some_lost`), else `chat_private_kept`, or `chat_private_absent` when there is none here; never how many, nor whose: `existing` counts nothing of any of them.
The messages of the backup are numbered after every number given here. An older backup, from before the chat was in them, still
deletes everything (`chat_deleted`). An address `/chat?c=...&m=...` of a message of a channel from before the restore opens the
channel at its start, as `m` is a number: it is left so. The database needs room for two more copies of the files that stay.

**Restore.** In the same transaction as the rest, after the users: all or nothing. The numbering of messages goes on from
the highest `seq` seen here or in the backup. Nothing is notified. Search reads the messages themselves: there is no index
to make again. Calls whose people or room are gone end, and the connections of the bots are cut (theirs start again by
themselves).

## admin-user-accounts

New (2026-12-23): `/api/admin/users/:id...` (`adminAccounts.*`), one person's page in the administration and the mail,
CalDAV and CardDAV accounts an administrator sets up for them.

Who:

- The administrator of the instance only (`users.is_admin`, read again on every request). An administrator of an
  organization is not one: 403. An API token never reaches these routes; an app signed in with a device token gets
  403 `browser_only`.
- Every write (add, change, remove, the two-factor exception) needs a fresh confirmation of the administrator's
  identity, the one of `admin.backupConfirm` (five minutes): else 403 `reauth_required`. Reading, testing and syncing
  do not.
- A person who does not exist, or is deleted while their page is open: 404 `user_gone`, on every route.

How: each route runs the person's own route (`accounts.*`, `calendar.*`, `addressBooks.*`, `dav.discover`) with their
id. The validation, the SSRF guard, the rate limits (theirs), the sync queue and the caches are the same, and the
account is theirs from its first row. `accounts_changed` (ws.md) goes to them only.

What differs from the person's own routes:

- The password typed again for a change of the connection, or a test of another one, is the rule of
  [accounts.update](accounts.md#accountsupdate); the codes here are `password_required` and `smtp_password_required`. A
  CalDAV or CardDAV account keeps its server and username: another one is another account.
- The email address of a saved account does not change; the fields that are not the connection (signature, copies,
  folders, notifications) are refused (unknown key: 400).
- The address of an account the administrator adds is verified like one the person adds: the code goes to the address
  and the server reads it back from the person's mailbox. `POST …/mail-accounts/:accountId/verification` sends it again
  (`{ sent: true }`, the refusals of `accounts.sendVerification`; `admin_mail_verify` in the log). A code the server
  does not find is typed by the person in their own account; there is no route for the administrator to type it.
- Google and Microsoft: `oauthAvailable` is always false, only the person can sign in there. An existing account can be
  renamed, disabled, reconnected and removed.
- Answers hold the configuration and the state only: no password (`smtp_own_password` says there is one), no signature,
  folder, calendar or address book name, and no server text of a sync: `sync_error_code`, `sync_status`, or
  `errorReason` (`auth_refused`, `unreachable`, `not_found`, `sync_failed`).
- Everything but reading is in the security log with the administrator as `actor_username`: `admin_mail_add`,
  `_update`, `_test`, `_sync`, `_delete`, the same for `admin_caldav_` and `admin_carddav_`, `admin_dav_search`. Its
  `detail` names the account, its servers and the fields changed, never a value of a password.

## two-factor-of-one-person

`PUT /api/admin/users/:id/mfa-exemption`, body `{ exempt }`. With `mfa_enforcement = required`, an exempted person signs
in, creates API tokens and uses DAV as if it were `off`, so that an account can be prepared before its owner turns
two-factor on. The exception ends by itself when they do (a trigger removes the row, migration 0093) and is not put
back when they turn it off. 409 `mfa_active` when it is already on. In the log: `admin_mfa_exempt`, `admin_mfa_enforce`.
`GET /api/admin/users/:id` gives `mfaEnforced` (the server's setting) and `mfaExempt`.

## Not covered here

- `/api/admin/ai/*`: AI is removed (`the V1 plan`); no route, a 404 is expected.
- `/api/api-tokens/*`: in its own spec, [api-tokens.md](api-tokens.md).

## admin.createUser

`POST /api/admin/users`, admin. New in the rewrite (asked on issue #49). Body `{ username, password, isAdmin? }`.
The username follows the rules of `auth.register` (lower case, trimmed, 1 to 120 characters, no control
character) and the password its policy; it works whatever the registration mode. **200** `{ ok: true, user }`
with the same fields as `admin.listUsers`. **400** `{ error }` for the name, the password or `isAdmin`;
**409** `Username already taken`. Logged as `admin_user_create` (`detail`: `administrator: yes` for one). With `isAdmin: true` it needs the administrator's
[confirmation](#adminbackupconfirm): else **403** `reauth_required`.

## admin.revokeUserSessions

`POST /api/admin/users/:id/sessions/revoke`, admin, no body. New in the rewrite (asked on issue #49). Signs the
user out everywhere: the session epoch moves on (a session loading at that moment fails its next check), every
session row is deleted, the user's trusted devices (the "skip the second factor on this browser" rows) are
deleted in the same transaction as the epoch move, and so are the user's API tokens (they do not follow the
epoch), their passkeys, reset links, emailed codes and the recovery address still waiting for its link. A mail tells
the recovery address, and the user's WebSockets are closed. **200** `{ ok: true, revoked }`, the number of
sessions removed. **400** `Invalid id` for an id that is not a uuid, and `Use your account settings to end
your own sessions.` for the admin's own id; **404** `User not found`. It needs the administrator's
[confirmation](#adminbackupconfirm): else **403** `reauth_required`. Logged as `admin_sessions_revoke`.

## admin.verifyAllAddresses

`POST /api/admin/accounts/verify-addresses`. Admin only. For every enabled IMAP account of every user whose
address is not currently verified, sends the verification code through the system email and reads it back
from the account's INBOX (see [accounts](accounts.md#address-verification)), one account at a time, without the
per-user send limits. The verification mail is deleted from the INBOX once the address is verified.

- `200 { started: true, accounts }`: the run goes on in the background; `accounts` is how many it will try.
  Each failure is a warning in the log (`address auto-verification failed`), the end a summary line.
- A run already going: `409 { code: "verification_run_active" }`.
- No system email: `503 { code: "system_email_unavailable" }`.
