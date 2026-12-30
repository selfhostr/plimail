# Auth API: sign-in, session, second factor, passkeys, profile, preferences

Routes under `/api/auth`, `/api/totp`, `/api/passkeys` and `/api/auth/oidc`, as the existing frontend
calls them (`frontend/src/utils/api.js`). User administration is in [admin.md](admin.md).

Every source line below points at the old backend (the previous repository, read only). Behaviour is
described, never copied.

## Common rules

### Request chain

Every `/api` request goes through these steps, in this order
(Source: `backend/src/middleware/apiChain.js:14-23`, `backend/src/index.js:142-161`):

1. CORS: origin `FRONTEND_URL`, else `APP_URL`, else `http://localhost:5173`, with credentials. Both are
   read as origins (no trailing slash; a path stops the start, see `specs/ws.md`).
2. Security headers on every response: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
   `Referrer-Policy: same-origin`, `Permissions-Policy: camera=(self), microphone=(self), display-capture=(self), geolocation=()`, a
   `Content-Security-Policy`, and `Strict-Transport-Security: max-age=63072000` when the request
   arrived over HTTPS through the proxy (the proxy must say so: it is never sent on the browser's word). (Source: `backend/src/middleware/webApp.js:29-41`)
3. JSON body parser, limit 1 MB on every auth route. A larger body answers
   `413 { "error": "Request too large. Total attachment size must not exceed 25 MB." }`.
   (Source: `backend/src/middleware/bodyParsers.js`)
   A JSON body that does not parse answers `400 { "error": "Invalid JSON body" }` (new: the old backend's
   generic handler turned the parser error into `500 "Internal server error"`). A body that is not JSON
   (another content type, or none) reads as `{}`, as in the old backend.
4. Session lookup from the cookie (see [Session](#session)), or, new, from a device token sent as
   `Authorization: Bearer` (see [Device tokens](#device-tokens), which also gives the precedence), or from a
   personal API token (`Bearer plm_...`, [api-tokens.md](api-tokens.md#request-chain)).
5. CSRF guard: a `POST`, `PUT`, `PATCH` or `DELETE` without an `X-Requested-With` header (any value;
   the frontend sends `Plimail`) answers `403 { "error": "Missing required X-Requested-With header" }`.
   `GET`, `HEAD` and `OPTIONS` pass. (Source: `backend/src/middleware/csrfGuard.js:13-20`)
   New: a request authenticated by a device token or an API token, `POST /api/auth/device-login` and its two enrollment
   steps (`/api/auth/device-login/enrollment/setup` and `/enable`) pass without it (no cookie is involved,
   see [Device tokens](#device-tokens)).
   New: each refusal is logged at `warn` (`csrf header missing`) with method, path, status and user agent
   (see the refusal logs below).
6. Screen lock gate: a session with `locked = true` gets
   `423 { "error": "Locked", "locked": true }` on every `/api` path except `/api/auth/unlock`,
   `/api/auth/logout`, `/api/auth/me`, `/api/health` and `/api/version` (path compared without the
   query string), and the session-less recipient routes of a secure message
   (`/api/s/:token/meta`, `/open`, `/reply`, V1.1-empty). (Source: `backend/src/middleware/screenLock.js:8-20`)

New: every 4xx and 5xx answer of `/api/auth/qr/*` and of `/api/auth/device-login` (and its enrollment
steps) is logged at `warn` (`auth route refused`), wherever in the chain it was decided: method, path, status, the
`code` of the JSON answer when it has one, and the user agent (cut at 256 characters). A CSRF refusal on these
routes is logged there once. Successes are not logged.

These refusal logs never carry a token, cookie, `Authorization` header, body or query value. The path is the
route template (`/api/s/:token/reply`, `/api/auth/qr/logins/:id/poll`); a request that matched no route logs its
path with every segment that may be a secret (12 characters or more, or 8 or more with a digit) shown as
`:redacted`. At most 20 lines per client address and minute; past that, the minute ends with one
`refusal logs dropped` line giving the address and the count. The refusals of `/api/push/*` (`push route`) for
someone not signed in are counted with them; for a signed-in user every answer of these routes is logged.

The personal API tokens (`api_tokens`, `/api/api-tokens`, `Bearer plm_...`) have their own spec,
[api-tokens.md](api-tokens.md): they reach only the routes of an allowlist. The other bearer credential is the
native apps' [device token](#device-tokens).

### Authentication guards

- `auth: session` routes answer `401 { "error": "Not authenticated" }` when the session has no
  `userId`. Routes behind `requireAuth` also check that the user row still exists; when it does not,
  they destroy the session and answer the same 401. (Source: `backend/src/middleware/auth.js:5-23`)
- New: `requireAuth` and the admin guard also destroy the session and answer that 401 when its
  `sessionEpoch` is behind the user's epoch (see [Session epoch](#session-epoch)).
  The admin guard keeps the old order otherwise: no admin user row is `403 "Admin access required"`.
- Every signed-in request records activity: `users.last_seen_at = NOW()`, written at most once every
  5 minutes per user, fire and forget. (Source: `backend/src/services/lastSeen.js`)
- The frontend treats `401` on any path **outside** `/auth/` as "session expired" and signs out, and
  `423` anywhere as "show the lock screen". So a wrong password inside a signed-in flow must never be
  401 outside `/api/auth/` (it is 400 or 403). (Source: `frontend/src/utils/api.js:52-61`)

### Errors

Every error body is `{ "error": string }`, sometimes with a `code` string the frontend reads
(`err.code`), and sometimes with extra fields listed per route. An unhandled error answers
`500 { "error": "Internal server error" }`. (Source: `backend/src/index.js:226-234`)

### User object

Every successful sign-in (password, second factor, passkey, registration) answers `{ "user": AuthUser }`:

| Field         | Type              | Notes                                                               |
| ------------- | ----------------- | ------------------------------------------------------------------- |
| `id`          | uuid string       |                                                                     |
| `username`    | string            | stored lower case                                                   |
| `displayName` | string or `null`  | `users.display_name`                                                |
| `avatar`      | string or `null`  | `data:image/...;base64,...` URL                                     |
| `avatarColor` | integer, optional | the colour of the round avatar, see [Avatar colour](#avatar-colour) |
| `isAdmin`     | boolean           |                                                                     |
| `totpEnabled` | boolean           |                                                                     |

`GET /api/auth/me` adds `hasPassword`, `hasLockPin` and `locked` (see [auth.me](#authme)).

### Avatar colour

Every user of a server has a colour for their round avatar (the initials on a coloured ground), the same on every
screen and device for everyone who sees them. It is an index into the palette in `packages/tokens/src/avatarColors.ts`
(12 colours, white text on each at 4.5:1 or more; the order is part of the contract: a colour is never moved, only
added at the end). Clients that cannot show a colour (an old server sends none, a former member is not in a list,
an index past their palette) keep their neutral background.

- **Stored**: `users.avatar_color`, a `SMALLINT` added by migration `0089_user_avatar_color`, nullable for the old
  backend, which never names it and so still runs on the migrated database after a rollback.
- **Assigned by the database**: a `BEFORE INSERT` trigger (`plimail_user_avatar_color`) fills the column when an
  insert leaves it NULL. It gives the least used index, the lowest first, so two users of a small server never share
  one while a free one remains, and an index freed by a deleted user is the next. It runs under an advisory lock held
  to the end of the transaction, so two simultaneous sign-ups count the same rows one after the other. Every way of
  creating a user (setup, admin, invite, a restore, the old backend) inserts into `users`, so one trigger covers them
  all; none of them sets the column. A backup carries the column and a restore keeps it (a backup without it gets the
  trigger's).
- **Existing users** are spread over the palette by the migration in creation order (`created_at`, then `id`):
  the first gets 0, the second 1, and so on, round again after the last.
- **Never written**: no route takes it. `auth.updateProfile` and the others read their own fields only; the field
  is output only (`AuthUser`, `ChatMember`, `ChatAdminMember`, `AdminUser`).

### Rate limits

All counters are per window, and a hit that succeeds is handed back so it does not count.
The old backend kept them in Redis; the new one keeps them in memory or in Postgres (see
[Open questions](#open-questions)).

| Name               | Key                              | Limit                                                                   | Used by                                                                                                                                      |
| ------------------ | -------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| sign-in budget     | client address (IPv6 on its /64) | `auth_max_attempts` (default 10) per `auth_window_minutes` (default 15) | register, login, 2FA challenge and email code routes, forgot and reset password, passkey sign-in verify, password confirmations for passkeys |
| login per account  | username + address               | 10 per 15 min                                                           | login, device login, CardDAV                                                                                                                 |
| login per account  | username                         | 30 per hour, then slowed down (below)                                   | same                                                                                                                                         |
| password again     | user id + session                | 10 per 15 min and 30 per hour                                           | change password, recovery email change, account deletion, QR pairing, recovery codes, API tokens, backup confirmation, PGP password check    |
| second factor      | pending user id                  | 5 per 15 min                                                            | 2FA challenge (TOTP and recovery codes alike), verify email code, enrollment enable, account deletion                                        |
| email code sending | pending user id                  | 3 per 5 min                                                             | send email code                                                                                                                              |
| passkey options    | client address                   | 60 per 15 min                                                           | passkey sign-in options                                                                                                                      |
| TOTP settings      | user id                          | 5 per 15 min, in memory                                                 | `/api/totp/enable`, `/api/totp/disable`, `POST /api/totp/recovery-codes` (new)                                                               |
| TOTP setup         | user id                          | 10 per 15 min, in memory                                                | `/api/totp/setup` (new)                                                                                                                      |
| lock PIN, unlock   | user id + session                | 5 per 15 min and 15 per day, a right PIN clears them                    | unlock (the last one signs out)                                                                                                              |
| lock PIN, asked    | user id + session                | same                                                                    | set and remove the lock PIN, QR sign-in approval                                                                                             |

**Someone who only knows a username** must neither lock its owner out nor be let guess. When a limit of the
login per account is reached (web, device login and CardDAV alike, `signInAttempt`):

- a browser the account trusts (`mf_td`) has a budget of its own, 10 per 15 min, also when the limit of its
  address is reached; at `auth.login` it has its own sign-in budget too;
- an address with a completed sign-in of the account in the last 30 days (IPv6 by its /64; a browser signed in by QR
  does not count) goes on when only the
  30 per hour are reached;
- any other place waits for its turn: one try a minute for all of them together, three per 15 min for one address.
  `Retry-After` is then 60 s at most, unless the address has used its three.

A passkey sign-in has no limit per account: a signature cannot be guessed. What a signed-in person types again
(password, PIN) is counted per session, before it is compared, so one session never uses up the tries of another.

The **client address** is Express's `req.ip` with `trust proxy` set to `TRUST_PROXY_HOPS` (default 1,
`0` for none, anything but a whole number stops the server): the socket address, then the
`X-Forwarded-For` entries read from the **right**, skipping one entry per trusted proxy. Entries further
left are written by the client and never read, so a forged header cannot pick the address. Every limit,
the security log and the PGP password check use this one address.
(Source: `backend/src/index.js:86-91`, `backend/src/utils/trustProxy.js`)

`TRUST_PROXY_HOPS` is a security setting: with a value above 0 and no proxy in front, any client can forge
`X-Forwarded-For` and choose the address that limits and the log see. The default stays 1 because production
runs behind one proxy. New in this backend: the first time a request carries `X-Forwarded-For` over a socket
that is neither private nor loopback while hops > 0 (a sign the API is reached directly), the server logs
one warning at `warn` level, once per process. Set `TRUST_PROXY_HOPS=0` when nothing sits in front of the API.
(`the configuration reference (https://selfhostr.io/plimail/docs/configuration/)` does not exist on main yet; add the variable there when it lands.)

A limited request answers `429` with a `Retry-After` header in seconds and
`{ "error": "Too many attempts. Please try again later." }` unless the route says otherwise.
(Source: `backend/src/routes/auth.js:83-98`, `backend/src/services/loginLimiter.js:13-40`,
`backend/src/services/authLimiter.js:5-28`, `backend/src/utils/rateLimitAddress.js`)

### Password policy

A password is accepted when it is a string of at least 8 characters and at most 72 bytes in UTF-8
(bcrypt ignores the rest). Errors, answered as `400`:
`"Password must be at least 8 characters"`, `"Password must be at most 72 bytes"`.
Hashing is bcrypt, cost 12 (the lock PIN uses cost 10). (Source: `backend/src/utils/passwordPolicy.js`)

### Auth events

Security-relevant actions insert a row into `auth_events`, fire and forget (a failed insert never
fails the request). Rows older than 90 days are deleted every hour. Event types written by this file:
`login_success`, `login_fail`, `totp_success`, `totp_fail`, `password_changed`,
`password_change_fail`, `passkey_added`, `passkey_removed`, `identity_unlinked`.
(Source: `backend/src/services/authEvents.js`)
New: `totp_enabled` (written in the transaction that turns the authenticator on: its age decides whether it
confirms, [admin.backupReauth](admin.md#adminbackupreauth)), `totp_disabled`, `password_reset` (by link), `recovery_email_changed` and `recovery_email_removed` (by the person;
an administrator's change is `admin_user_update`), `lock_pin_set`, `lock_pin_removed`, `recovery_codes_generated`, `recovery_code_used`, `recovery_code_fail` (see
[totp.recoveryCodes](#totprecoverycodes)). New: `account_deletion_scheduled`,
`account_deletion_cancelled`, `account_deletion_fail`, `account_deleted` (see
[Account deletion](#account-deletion)).

## Session

The old backend used express-session with a Redis store. The new backend keeps sessions in Postgres
and must look the same from the browser.

### Cookie

| Attribute             | Value                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Name                  | `connect.sid`                                                                                                                                                |
| Value                 | `s:<sessionId>.<signature>`, URL-encoded; signature = HMAC-SHA256 of the id with `SESSION_SECRET`, base64 without padding                                    |
| `Path`                | `/`                                                                                                                                                          |
| `HttpOnly`            | yes                                                                                                                                                          |
| `SameSite`            | `Lax`                                                                                                                                                        |
| `Secure`              | when the browser is on HTTPS, see below                                                                                                                      |
| `Expires` / `Max-Age` | 7 days, **rolling**: the cookie is sent again on every response of a request that has a session, so the 7 days count from the last request, not from sign-in |

`Secure`, here and on the other cookies: when the request is HTTPS (directly, or `X-Forwarded-Proto: https` within
`TRUST_PROXY_HOPS`), or when the page that sent it is (`Origin`, else `Referer`, is `https` and is `APP_URL` or the
`Host` of the request), so a proxy that does not send the header does not weaken the cookie. Never because `APP_URL`
is https alone: a browser on plain HTTP drops a `Secure` cookie and could not sign in. When nothing tells and
`APP_URL` is https, a request that has a session already sends no cookie: the browser keeps the one it has. The
operator is told in the log and in the administration (`https` of [`system.health`](system.md#systemhealth)).
One name used over both https and http (cookies ignore the port): once signed in over https, the browser keeps the
`Secure` cookie and refuses the plain one, so signing in over http on that name does not hold until the person signs
out over https. An address of its own (the IP, another name) is not affected.

No cookie is set for a visitor without session data (`saveUninitialized: false`): the first
`Set-Cookie` comes with the first write to the session (a sign-in, a pending second factor, a passkey
challenge). `SESSION_SECRET` must be at least 32 characters or the server refuses to start.
(Source: `backend/src/utils/sessionConfig.js`, `backend/src/index.js:98-101,128-131`)

The frontend never reads the cookie: it only sends it (`credentials: 'include'`) and learns its state
from `GET /api/auth/me`. Keeping the name and signature format lets a reverse proxy or monitoring that
looks for it keep working; old Redis sessions are not migrated, so every user signs in again once at
the switch (trusted devices survive, they are in Postgres).

### Session data

| Field                                         | Set by                                        | Meaning                                                                                                                                                                |
| --------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `userId`, `username`, `isAdmin`               | any completed sign-in                         | signed in. `isAdmin` is refreshed by `/me`; admin routes re-read the database anyway                                                                                   |
| `locked`                                      | `/auth/lock`, cleared by `/auth/unlock`       | screen lock                                                                                                                                                            |
| `pendingUserId`                               | login with a second factor due                | password checked, second factor not yet                                                                                                                                |
| `pendingTOTPExpiry`                           | same                                          | epoch ms: 5 min for TOTP, 10 min for email code or forced enrollment. `/api/totp/setup` reuses this name for its own 10-minute expiry                                  |
| `pendingMFAEnrollment`                        | login when 2FA is required and none is usable | forced enrollment in progress                                                                                                                                          |
| `pendingMethod`                               | login with a second factor due                | `'totp'` or `'email'`: the factor the login answer asked for. The email code routes refuse any other (new, not in the old backend)                                     |
| `pendingTOTPSecret`, `pendingTOTPSetupExpiry` | TOTP setup (both flows)                       | base32 secret shown, not yet confirmed; 10 min                                                                                                                         |
| `passkeyChallenge`                            | passkey options routes                        | `{ purpose: 'login' or 'register', challenge, userId, until }`, 5 min                                                                                                  |
| `sessionEpoch`                                | any completed sign-in                         | new: the user's epoch when this session signed in, see [Session epoch](#session-epoch)                                                                                 |
| `pendingSessionEpoch`                         | login with a second factor due                | new: the epoch when the password was checked; the completed sign-in keeps it                                                                                           |
| `reauthAt`                                    | completed sign-in, password checked           | new: epoch ms of the last authentication, for [auth.updateRecoveryEmail](#authupdaterecoveryemail) and a PIN change without the PIN. Dropped by [auth.lock](#authlock) |
| `signInIp`, `signInUserAgent`                 | any completed sign-in                         | new: client address and `User-Agent` (512 characters at most) of the sign-in, shown by [auth.sessions](#authsessions)                                                  |

Every completed sign-in **regenerates** the session id before storing `userId` (no session fixation),
which drops the pending fields.

### Storage in Postgres

No sessions table exists in the current schema. Additive table (no data migration), created at
startup by `apps/api/src/migrations.ts` (idempotent, `IF NOT EXISTS`):

```sql
CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,                 -- the session id inside the cookie
  user_id     UUID REFERENCES users(id) ON DELETE CASCADE,  -- NULL while only pending
  data        JSONB NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);
```

- A session is valid while `expires_at > NOW()`; each request with a session moves `expires_at` to
  now + 7 days. Expired rows are deleted periodically.
- "End every session of a user" (password change, reset, admin password set, identity unlink) is
  `DELETE FROM sessions WHERE user_id = $1 [AND id <> $current]`, then closing that user's WebSockets
  (except the kept session's). The old backend scanned all Redis keys for this.
  (Source: `backend/src/services/userSessions.js`)
- Deleting a user deletes their sessions (cascade), so a deleted user is signed out at once.
- A session is written back after a request only with `UPDATE ... WHERE id = $1`, never an upsert:
  a request that loaded the session before a logout or a revocation and saves after it finds no row,
  writes nothing and sends no cookie. Only a new session id (sign-in, first write) is inserted.
  The update never lowers `sessionEpoch` either: a request of the same session that loaded it before
  its own password change cannot write the old epoch back and sign that session out.
  Nor does it clear a stored `locked = true`: a request of the same session that loaded it before
  [auth.lock](#authlock) and saves after (any dirty session data) cannot write `locked = false` back
  and silently unlock the session. Only [auth.unlock](#authunlock) clears it, through a dedicated
  write that is allowed to (`Session.unlock()`, `update(..., { unlock: true })`).
  The unlock also bumps `lockGen` in the session data (absent = 0). A save whose `lockGen` is not the
  stored one loaded the session before that unlock, so it leaves `locked` as stored: a request loaded
  while locked (e.g. `auth.me`) cannot re-lock the session after a successful unlock.

### Session epoch

New (security audit, finding 1: a request in flight during a password change could write the deleted
session back). Each user has an epoch, `user_session_epochs (user_id UUID PK -> users ON DELETE
CASCADE, epoch INTEGER NOT NULL DEFAULT 0, updated_at)`; no row is epoch 0 (migration
`0005_user_session_epochs`, `apps/api/src/migrations.ts`, additive: a table beside `users`, which stays
untouched, and the old backend ignores it after a rollback):

- Every completed sign-in copies it into the session (`sessionEpoch`), as read in the same SELECT as
  the credential it checks (the password hash, the passkey's user), never re-read afterwards: a
  password change that commits while bcrypt runs leaves that sign-in revoked. A second factor completes the
  sign-in under the epoch read when the password was checked (`pendingSessionEpoch`), so a password
  changed in between leaves that sign-in revoked. Only the second-factor routes use it; a passkey
  sign-in in the same browser uses its own.
- Password change, password reset and admin password set add 1 (upsert) in their transaction. The session
  that changed its own password (or the admin's own, targeting themselves) moves to the new value.
- `requireAuth`, the admin guard, the admin check of the health route and the WebSocket (upgrade and
  re-check) refuse a session whose `sessionEpoch` (absent = 0) differs from the user's.

There is no "log out everywhere" route in V1; it would bump the epoch the same way.

[Device tokens](#device-tokens) carry an epoch too, checked the same way: every bump ends them all. A device
whose own request changes the password moves to the new epoch and stays signed in, as the cookie session does.

### WebSocket binding

`/ws` authenticates with the same cookie. On upgrade (Source: `backend/src/services/websocket.js:51-104`):

- `Origin` present and different from `APP_URL`'s origin: close `1008 "Forbidden"`. In production
  without `APP_URL`, any `Origin` is refused the same way.
- Session store error: close `1011 "Session unavailable"` (the client retries).
- No `userId` in the session (signed out, or only pending): close `1008 "Unauthorized"`.
- `locked` session: close `1008 "Locked"`.
- New: session revoked by its [epoch](#session-epoch), or user row gone: close `1008 "Unauthorized"`.
- New: `?uid=` in the URL and a session of another user: close
  `1008 "Unauthorized"`.
- Otherwise the socket is tagged with `userId` and `sessionId`.

New: every 60 seconds the hub re-reads the session of each open socket and closes it with the same
codes when the session expired (7 days idle), was deleted, revoked or locked. The old backend checked
only on upgrade, so a socket outlived its session.

Closing sockets (Source: `backend/src/services/imapManager.js:8254-8265`), always on the next tick:

- logout: the sockets of that session, `1008 "Unauthorized"`;
- lock: the sockets of that session, `1008 "Locked"`, after the session is saved as locked so a socket
  that reconnects at once is refused;
- password change by the user: every other session's sockets; reset, admin password set: all
  sockets of the user (except the admin's own current session when the admin targets themselves).

New: a native app authenticates its socket with its [device token](#device-tokens) instead of the cookie,
as `Authorization: Bearer <token>` on the upgrade request. The token is never accepted in the URL (query
strings end up in proxy logs) nor in a subprotocol (`Sec-WebSocket-Protocol` is logged by proxies too): an
upgrade that offers a `plimail.token.<token>` subprotocol is closed `1008 "Unauthorized"`, even with a valid
session cookie. The server only ever echoes the `plimail.bearer` subprotocol, never another one. A bearer upgrade that also carries `connect.sid`, or whose token is
not valid, is closed `1008 "Unauthorized"`. A device socket is tagged with `sessionId = device:<device id>`;
the 60-second re-check reads the device row (revoked, idle, epoch) instead of the session. Revoking a device,
signing it out, or any epoch bump closes its sockets like a session's.

Event payloads are in `specs/ws.md`.

## Device tokens

New (native apps, Android and iOS): a long-lived, revocable credential per device, sent as
`Authorization: Bearer <token>` instead of the session cookie. The web app never uses it.

- **Token.** `plmd_` followed by 43 base64url characters (32 random bytes, 256 bits), returned once by
  [auth.deviceLogin](#authdevicelogin) and never again. Only its SHA-256 (hex) is stored.
- **Table** (migration `0053_device_tokens`, `apps/api/src/migrations.ts`, a new table the old backend
  ignores): `device_tokens (id UUID PK, user_id UUID NOT NULL -> users ON DELETE CASCADE, token_hash TEXT
  NOT NULL UNIQUE, name TEXT NOT NULL, platform TEXT NOT NULL, epoch INTEGER NOT NULL DEFAULT 0, created_at
  TIMESTAMPTZ, last_used_at TIMESTAMPTZ, last_ip TEXT, revoked_at TIMESTAMPTZ)`.
  Migration `0060_device_token_rotation` (a new table only, idempotent): `device_token_history (token_hash
  TEXT PK, device_id UUID NOT NULL -> device_tokens ON DELETE CASCADE, retired_at TIMESTAMPTZ NOT NULL,
  grace_until TIMESTAMPTZ NOT NULL)`, the SHA-256 of the tokens a device replaced. The newest `retired_at` of
  a device is when its current token was issued; without a row, `created_at`.
- **Valid** while `revoked_at` is NULL, `epoch` equals the user's [session epoch](#session-epoch), the
  device was used (else created) in the last 90 days, and both absolute lifetimes hold (below).
  `last_used_at` and `last_ip` are rewritten at most once a minute per device, after the answer.
- **Lifetimes** (absolute, never extended by use; the user's `is_admin` is read at each request, so a
  promotion shortens them at once):
  - the token: `DEVICE_TOKEN_TTL_DAYS` (default 90) after it was issued (sign-in or
    [auth.deviceRefresh](#authdevicerefresh)), `DEVICE_TOKEN_TTL_ADMIN_DAYS` (default 30) for an admin;
  - the device: `DEVICE_MAX_AGE_DAYS` (default 365) after its sign-in (`created_at`), refreshes included,
    `DEVICE_MAX_AGE_ADMIN_DAYS` (default 90) for an admin. Then the app signs in again.
    Whole days from 1 to 3650; an admin value above the user one is lowered to it; anything else stops the start
    (the configuration reference (https://selfhostr.io/plimail/docs/configuration/)). The token's end, `min(issued + token TTL, created_at + max age)`, is the `expiresAt` of
    [auth.deviceLogin](#authdevicelogin) and [auth.deviceRefresh](#authdevicerefresh). A token past it answers
    `401 invalid_token` like any dead token.
- **Rotation.** [auth.deviceRefresh](#authdevicerefresh) swaps the token for a new one. Any epoch bump
  (password change, also the one made with a token, reset, admin revocation) ends the grace of every token
  the user's devices replaced, started or not. A device that made the change itself keeps the token it made it with, and
  no other; a later use of another one is a reuse. The answer may never reach the app, so
  the replaced token stays accepted, never past its own end, until a newer one is used for the first time (any
  request, `/ws` included); that use starts its 5 minutes of grace (requests in flight), or ends it at once when it is
  already past its own end. Until then a token past its end answers `401` and revokes nothing. Its hash is kept in
  `device_token_history`, with `grace_until` = `9999-12-31` until then. A replaced token used after its 5 minutes means
  two holders: the device is revoked
  at once (`revoked_at`, sockets closed, `device_token_reuse` logged with `success: false`), and that request,
  like every later one with any of its tokens, answers `401 invalid_token` (a device already signed out by the epoch is
  not a theft: `401`, nothing logged). The same holds on `/ws`: the
  device's open sockets close at once. History rows retired more than 90
  days ago are pruned with the devices, except the newest of each device (it dates the current token) and those of a
  device with a replaced token whose grace has not started; a pruned token answers `401` without revoking.
- **What the apps do.** Call [auth.deviceRefresh](#authdevicerefresh) at start and on coming to the
  foreground when the last refresh is more than a day old (or less than half of the lifetime is left), one
  refresh at a time (single flight: never two in parallel) and always keep the token of the newest answer
  (every earlier answer's token is a replaced one: used 5 minutes after the newest was first used, it revokes the
  device). Store the
  new token durably (Keychain, Keystore) before dropping the old one. When the
  answer is lost (network cut, server restarted, app killed), go on with the old token and send the refresh again
  whenever: the server answers with a new token, whose first use retires the old one and the lost one. A `401 invalid_token` on any request:
  drop the token, sign in again.
- **Precedence.** A request whose `Authorization` header is `Bearer plmd_...` (well formed or not) is
  authenticated by the token alone. Another bearer value is not a device token: the request goes on as
  without one (the monitoring `HEALTH_TOKEN` of `/api/health` keeps working). For a device token:
  - with a `connect.sid` cookie as well: `400 { "error": "Send either the session cookie or a bearer token,
    not both", "code": "ambiguous_credentials" }`, whatever the token (other cookies do not count);
  - on a cookie sign-in step (`auth.register`, `auth.login`, `auth.deviceLogin` and its enrollment steps, the
    `/api/auth/2fa/...` routes, `passkeys.loginOptions`, `passkeys.loginVerify`): `400 { "error": "Already
    signed in with a device token", "code": "bearer_not_allowed" }`;
  - a malformed, unknown, revoked, idle or outdated device token: `401 { "error": "Not authenticated", "code":
    "invalid_token" }` with `WWW-Authenticate: Bearer error="invalid_token"`, on every `/api` path
    (including `auth: none` ones), so the app knows to sign in again;
  - otherwise the routes see a session built from the device (`userId`, `username`, `isAdmin`,
    `sessionEpoch` = the device's), with id `device:<device id>`. It is never stored and no `Set-Cookie`
    is ever sent. The guards, the admin guard and the screen lock gate apply unchanged.
- **CSRF.** Not needed with a token: a browser never attaches `Authorization: Bearer` by itself, and a
  cross-site page would need a CORS preflight the server refuses.
- **Revocation.** By the user ([auth.revokeDevice](#authrevokedevice), or
  [auth.revokeOtherSessions](#authrevokeothersessions), which ends the other devices too); by
  [auth.logout](#authlogout) sent with the token (it revokes that token); by any epoch bump: password change
  (except the device that made it), password reset, admin password set, `admin.revokeUserSessions`; by deleting the user
  (cascade); by the reuse of a replaced token (above). A sign out is explicit (`Session.signOut()`, set by
  `auth.logout` and the PIN failure of `auth.unlock`) and revokes the token whatever the epoch did meanwhile;
  a request refused by a guard because the epoch moved while it ran does not revoke it (it is dead by its
  epoch already). A password change made with the token moves it to the new epoch in the transaction that
  bumps the epoch, so no request sees it dead in between: a sign out sent at the same instant always revokes
  it. Each closes the device's sockets.
- **Pruning.** Every hour, with the `auth_events` retention, rows revoked more than 90 days ago or idle for
  more than 90 days (they can never sign in again) are deleted.
- **Screen lock.** It holds browser sessions only: [auth.lock](#authlock) with a token answers 403
  `device_session`, the app locks itself.
- **Not counted.** A bad bearer token is not counted against the sign-in budget (256 random bits cannot be
  guessed; counting would lock out an app that retries with a revoked token).

## Trusted devices (migration 0020)

After a second factor (TOTP or email code) with `rememberDevice: true`, the server may remember the
browser so the next password sign-in skips the second factor.

- Setting `system_settings.mfa_device_trust`: `never`, `7d`, `30d` (default when absent),
  `permanent` (= 365 days).
- On success it creates a random 32-byte token (hex), stores its SHA-256 hex in
  `trusted_devices.token_hash` with `expires_at = now + duration`, and sets cookie `mf_td` = the raw
  token: `HttpOnly`, `SameSite=Lax`, `Secure` as the session cookie, `Path=/`, `Max-Age` = duration.
  With `never`, nothing is stored and no cookie is set. A failure here is logged and ignored.
- At password login (after the password is right): when trust is not `never` and a `mf_td` cookie
  matches a row of that user with `expires_at` in the future **and** `created_at` newer than now
  minus the current duration, the second factor is skipped and `last_used_at` is updated. Lowering
  the duration therefore shortens trust of existing devices; `never` disables them all.
- Logout deletes the row matching the cookie and clears `mf_td`. A password change (new: the old
  backend kept them), a password reset or an admin password set deletes all of the user's rows;
  `auth.revokeOtherSessions` deletes all but the one of the request's cookie. Turning two-factor on (in the settings
  or at sign-in) or off deletes them all: the trust was given for the second factor before.
- `login` and both second-factor answers report `deviceTrustAvailable: true` when the setting is not
  `never`; the login page shows the "remember this device" checkbox only then.
- Passkey sign-in never needs trust (it is two factors already).

(Source: `backend/src/routes/auth.js:47-81,268-302,395-397,598-605`, `backend/migrations/0020_mfa_device_trust.sql`)

## Tables used

From `backend/migrations` (current schema, unchanged):

```sql
-- 0001, plus 0020 recovery_email, 0034 lock_pin_hash, 0063 last_seen_at, 0067 ai_enabled
users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(255) UNIQUE NOT NULL,      -- lower case, 1-120 chars enforced by the API
  password_hash VARCHAR(255),                 -- NULL for single sign-on only accounts
  created_at TIMESTAMPTZ DEFAULT NOW(),
  preferences JSONB NOT NULL DEFAULT '{}',
  is_admin BOOLEAN NOT NULL DEFAULT false,
  totp_secret TEXT,                           -- AES-256-GCM encrypted base32 secret
  totp_enabled BOOLEAN NOT NULL DEFAULT false,
  display_name VARCHAR(100),
  avatar TEXT,                                -- data: URL
  recovery_email VARCHAR(255),
  lock_pin_hash TEXT,                         -- bcrypt
  last_seen_at TIMESTAMPTZ,
  ai_enabled BOOLEAN NOT NULL DEFAULT TRUE
  -- plus pgp and ai columns not used here
)
-- 0020
trusted_devices (id UUID PK, user_id UUID NOT NULL -> users ON DELETE CASCADE,
  token_hash VARCHAR(64) NOT NULL UNIQUE, device_label VARCHAR(255), created_at TIMESTAMPTZ DEFAULT NOW(),
  expires_at TIMESTAMPTZ, last_used_at TIMESTAMPTZ DEFAULT NOW())
email_otp_tokens (id UUID PK, user_id UUID NOT NULL -> users ON DELETE CASCADE,
  code_hash VARCHAR(64) NOT NULL, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW())
-- 0022
password_reset_tokens (id UUID PK, user_id UUID NOT NULL -> users ON DELETE CASCADE,
  token_hash VARCHAR(64) NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())
-- 0101
passkeys (id UUID PK, user_id UUID NOT NULL -> users ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,         -- base64url
  public_key BYTEA NOT NULL,                  -- COSE key
  counter BIGINT NOT NULL DEFAULT 0, transports JSONB NOT NULL DEFAULT '[]',
  device_type TEXT, backed_up BOOLEAN NOT NULL DEFAULT FALSE, aaguid TEXT,
  name VARCHAR(64) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_used_at TIMESTAMPTZ)
-- 0005, plus 0064 actor_username
auth_events (id BIGSERIAL PK, event_type VARCHAR(30) NOT NULL, username VARCHAR(120),
  user_id UUID -> users ON DELETE SET NULL, actor_username VARCHAR(120), ip VARCHAR(45),
  success BOOLEAN NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())
-- 0001
system_settings (key VARCHAR(100) PK, value TEXT NOT NULL, updated_at TIMESTAMPTZ DEFAULT NOW())
invites (id UUID PK, email VARCHAR(255) NOT NULL, token VARCHAR(64) UNIQUE NOT NULL,
  created_by UUID NOT NULL -> users ON DELETE CASCADE, used_by UUID -> users ON DELETE SET NULL,
  used_at TIMESTAMPTZ, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())
push_subscriptions (id SERIAL PK, user_id UUID NOT NULL -> users ON DELETE CASCADE, endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW(), UNIQUE (user_id, endpoint))
-- new (apps/api 0104): the sign-in each push subscription belongs to, see auth.pushSubscribe
push_subscription_sign_ins (subscription_id INTEGER PK -> push_subscriptions ON DELETE CASCADE,
  device_token_id TEXT, session_hash TEXT, legacy_until TIMESTAMPTZ)
-- new (apps/api 0053): native app tokens, see Device tokens
device_tokens (id UUID PK, user_id UUID NOT NULL -> users ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL, platform TEXT NOT NULL, epoch INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL
  DEFAULT NOW(), last_used_at TIMESTAMPTZ, last_ip TEXT, revoked_at TIMESTAMPTZ)
-- 0001, V1.1 (single sign-on): read only to answer empty lists
oidc_providers (...), user_identities (...)
```

System settings read here (all stored as text): `registration_open` (`'true'`/`'false'`),
`internal_auth_disabled`, `mfa_enforcement` (`off` default, `required`), `mfa_device_trust`,
`auth_max_attempts`, `auth_window_minutes`, `custom_css`, `system_email_config` (JSON, password
encrypted).

## Single sign-on (OIDC) in V1

OIDC is not in V1 (`the V1 plan`). The frontend has no "OIDC enabled" flag: it learns that single
sign-on is unavailable from two answers it already reads, so a backend without OIDC must give exactly
these and nothing new is needed:

- `GET /api/auth/oidc/providers` answers `{ "providers": [] }`: the login page shows no SSO button.
- `GET /api/auth/registration-status` answers `internalAuthDisabled: false`: password sign-in shown.
  The admin cannot turn password sign-in off, because that needs an enabled provider (see
  [admin.updateSettings](admin.md#adminupdatesettings)).
- `POST /api/auth/logout` answers `endSessionUrl: null`: the browser goes to `/login`.
- The browser routes `GET /auth/oidc/:slug/start` and `/auth/oidc/:slug/callback` (outside `/api`)
  redirect `302` to `/login?oidc_error=Single%20sign-on%20is%20not%20available`, so a stale bookmark
  lands on the login page with a message instead of a 404 page.
- Users who only have an identity (`password_hash IS NULL`) cannot sign in in V1: login answers the
  existing SSO-only error. This must be listed in the release notes.

The remaining OIDC routes are below, marked `V1.1-empty`.

## auth.register

`POST /api/auth/register`. Auth: none. Rate limit: sign-in budget.

Body: `{ username: string, password: string, inviteToken?: string, setupCode?: string }`.

Checks, in order:

1. `username` or `password` missing, or `username` not a string: `400 "Username and password required"`.
2. Password policy: `400` with the policy message.
3. `username` lower-cased and trimmed must be 1-120 characters (`400 "Username must be between 1 and 120 characters"`)
   with no control character U+0000-U+001F or U+007F (`400 "Username contains invalid characters"`).

Then, in one transaction serialized by a Postgres advisory lock (the old code used key `7936352`):

- If no user exists yet, this one becomes **admin** and `registration_open` is set to `'false'`. New: it needs the
  **setup code**, else whoever reaches a new server first would administer it. Missing:
  `403 { "error", "code": "setup_code_required" }`; wrong: `403 { "error", "code": "setup_code_wrong" }` (counted by the
  sign-in budget). The code is new at each start and written in the server log before the port opens, or chosen with
  `SETUP_CODE` (8 to 128 characters, then not echoed); case, spaces and hyphens do not matter. Once there is a user it
  is neither asked nor logged, and one that is sent is ignored. A code of the server's own dies with the account it
  made: emptied while it runs, the server writes a new one when the sign-up page is next opened. It is kept in memory,
  never in the database or a backup; several API processes each have their own, so they need `SETUP_CODE`. The first
  account also sets `internal_auth_disabled` to `'false'`.
- Otherwise: `internal_auth_disabled = 'true'` gives
  `403 "Password-based registration is disabled. Please sign in with your SSO provider."`.
  With `registration_open` not `'true'`, an `inviteToken` is required
  (`403 "Registration is currently by invitation only."`). Any given `inviteToken` must match an
  invite with `used_at IS NULL AND expires_at > NOW()`, locked `FOR UPDATE`
  (`403 "Invalid or expired invite link."`).
- Insert the user (`ai_enabled` from the "AI for new users" setting, which is V1.1: default true).
- With an invite: mark it `used_by`, `used_at = NOW()`, and copy its email (lower case) into
  `users.recovery_email`, unless another account already has that address (then the account is made
  without a recovery email and a warning is logged; see [auth.updateRecoveryEmail](#authupdaterecoveryemail)).
- Duplicate username: `409 "Username already taken"`. Other failure: `500 "Registration failed"`.

After commit: regenerate the session, store `userId`, `username`, `isAdmin`, start the user's mail
connections. Note that registration never asks for a second factor even when `mfa_enforcement` is
`required`.

`200 { "user": AuthUser }` with `displayName: null`, `avatar: null`, `totpEnabled: false`.

Source: `backend/src/routes/auth.js:100-219`

## auth.login

`POST /api/auth/login`. Auth: none. Rate limits: sign-in budget, then login per account.

Body: `{ username: string, password: string }`. Either missing or not a string:
`400 "Username and password required"`.

Order:

1. `internal_auth_disabled = 'true'`: `403 "Password login is disabled. Please sign in with your SSO provider."`.
2. Login per account limit (counted for any username, existing or not): `429`, but for known places
   ([Rate limits](#rate-limits)).
3. Look up `username` lower-cased and trimmed. Unknown user: compare against a dummy bcrypt hash to
   equalize timing, log `login_fail`, `401 "Invalid credentials"`.
4. User without password: dummy compare, `login_fail`, `401 "Invalid credentials"`. The old backend
   answered `"This account uses single sign-on. Please sign in with your SSO provider."`, which told
   anyone that the name exists; the frontend only shows the message, so one answer for every failure.
5. Wrong password: `login_fail`, `401 "Invalid credentials"`.
6. Password right: hand back both rate limit hits, regenerate the session.
7. Trusted device cookie valid (see [Trusted devices](#trusted-devices-migration-0020)): full sign-in.
8. `totp_enabled`: store `pendingUserId`, `pendingMethod = 'totp'`, expiry 5 min, answer
   `200 { "requiresTOTP": true, "deviceTrustAvailable": boolean }`.
9. `mfa_enforcement = 'required'` (user has no TOTP): store `pendingUserId`, expiry 10 min. If the
   user has a `recovery_email` and sending a code to it works, set `pendingMethod = 'email'` and answer
   `200 { "requiresEmailOTP": true, "emailHint": string, "deviceTrustAvailable": boolean }`. If the user
   has a `recovery_email` and sending fails, clear the pending sign-in and answer
   `503 "The sign-in code could not be sent, try again in a few minutes"`: offering enrollment then would let
   the password alone register its own authenticator. A user with no `recovery_email`: set
   `pendingMFAEnrollment` and answer `200 { "requiresMFAEnrollment": true }`.
10. Otherwise: full sign-in.

A full sign-in stores `userId`, `username`, `isAdmin`, starts the user's mail connections, logs
`login_success` and answers `200 { "user": AuthUser }`. Any unexpected error: `500 "Login failed"`.
Password hashing runs in a pool of worker threads that takes at most 100 jobs at a time and gives a job
30 s (then the worker is replaced). When the queue is full or a job timed out, the answer is
`429 { "error": "Too many requests, try again shortly" }` with `Retry-After: 5`, never `401` (the user
did not give a wrong password). The contract allows `503` nowhere on login, hence `429`. Other routes
that hash catch their own errors and answer their usual `500` in that case.

`emailHint` masks the local part: first character, then `*` repeated `min(len - 2, 4)` times, then
the last character; a local part of 1-2 characters gives first character + `*`. Example:
`jdoe@example.com` gives `j**e@example.com`.

The email code: 6 digits (100000-999999), its SHA-256 stored in `email_otp_tokens` for 10 minutes
after deleting the user's unused codes, mailed with the subject `Your Plimail sign-in code` through
the system email configuration.

Source: `backend/src/routes/auth.js:33-45,221-341,406-436`

## auth.totpChallenge

`POST /api/auth/2fa/challenge`. Auth: pending sign-in. Rate limits: sign-in budget, then second
factor per pending user.

Body: `{ code: string, rememberDevice?: boolean }`. Only `true` remembers the device (the old backend took any
truthy value, so the text `"false"` did too; the frontend sends a boolean).

- `code` missing: `400 "Code required"`.
- No `pendingUserId`, or a pending forced enrollment (`pendingMFAEnrollment`):
  `400 "No pending authentication"`. The old backend took the enrollment case as a sign-in with no
  secret (one attempt spent, `401 "Authentication failed"`); the frontend never calls this route
  during an enrollment.
- Pending window over: clear pending fields, `400 "Authentication timed out. Please log in again."`.
- Limit reached: `429 "Too many attempts. Please log in again."`.
- User gone or no secret: `totp_fail`, `401 "Authentication failed"`.
- Code (whitespace removed) not valid for the decrypted secret, for the current 30 s step or one either side
  (RFC 6238 §5.2; the old backend had no window, so a few seconds of clock drift failed valid codes):
  `totp_fail`, `401 "Invalid code"`.
- Code of a step at or before the last one accepted for this user (replay guard, `user_totp_steps`, claimed
  by one conditional upsert, so two requests with the same code pass once): `totp_fail`, `401 "Invalid code"`.
  The same guard covers `auth.deviceLogin` and `totp.disable`; turning TOTP on records the step of the code
  that confirmed it.

Success: regenerate the session, full sign-in, trusted device when asked, `totp_success`, reset the
second factor counter, `200 { "user": AuthUser }`.

New, **recovery code** in `code` (see [totp.recoveryCodes](#totprecoverycodes)): a `code` that is not six
digits once whitespace is removed, and that reads as a recovery code (spaces and hyphens removed, any
case, ten characters of the alphabet), is checked as one instead of as a TOTP code. Same budgets, counted
before (the sign-in budget and the second factor limit, so TOTP and recovery codes share the 5 tries),
same `400`, `429` and "User gone or no secret" answers as above.

- Not an unused code of this user made for the current TOTP secret: `recovery_code_fail`,
  `401 "Invalid code"`.
- Otherwise the code is marked used (one conditional `UPDATE`: two requests racing with the same code
  sign in only one), full sign-in, `recovery_code_used` (not `totp_success`), second factor counter reset,
  `200 { "user": AuthUser, "recoveryCodesRemaining": number }`. `rememberDevice` is **ignored**: a
  recovery code is a last resort, and the device it was typed on is not trusted for later sign-ins.

Source: `backend/src/routes/auth.js:343-404`

## auth.sendEmailOtp

`POST /api/auth/2fa/send-email-otp`. Auth: pending sign-in (not enrollment). Rate limits: sign-in
budget, 3 sends per 5 min per pending user.

No body.

- No pending sign-in, enrollment pending, or a pending sign-in whose `pendingMethod` is not `'email'`
  (the login asked for TOTP): `400 "No pending authentication"`. The old backend accepted the email
  code for a TOTP user too, so a stolen password plus access to the recovery mailbox skipped the
  authenticator; the frontend only offers the email code after `requiresEmailOTP`.
- Window over: `400 "Authentication timed out. Please log in again."`.
- Send limit: `429 "Too many code requests. Please wait before requesting another."` (no `Retry-After`).
- No recovery email: `400 "No recovery email configured"`.
- `503 { error, code: "smtp_disabled" }` while sending is switched off (`SMTP_DISABLED`, see [mail-send](mail-send.md#sending-switched-off-smtp_disabled)), after the pending sign-in check.
- Sending fails: `500 "Failed to send verification code. Check system email configuration."`.

`200 { "ok": true, "emailHint": string }`.

Source: `backend/src/routes/auth.js:438-464`

## auth.verifyEmailOtp

`POST /api/auth/2fa/verify-email-otp`. Auth: pending sign-in (not enrollment). Rate limits: sign-in
budget, second factor per pending user.

Body: `{ code: string, rememberDevice?: boolean }`.

Errors as [auth.totpChallenge](#authtotpchallenge) for missing code, no pending sign-in, timeout and
limit. A pending sign-in whose `pendingMethod` is not `'email'` counts as none:
`400 "No pending authentication"` (see [auth.sendEmailOtp](#authsendemailotp)). The trimmed code's SHA-256 must match an unused, unexpired row of the user (newest first),
else `totp_fail`, `401 "Invalid or expired code"`. The row is marked `used_at = NOW()`.

Success as the TOTP challenge (event `totp_success`): `200 { "user": AuthUser }`.

Source: `backend/src/routes/auth.js:466-520`

## auth.enrollmentSetup

`GET /api/auth/2fa/enrollment/setup`. Auth: pending forced enrollment.

- No pending enrollment: `400 "No pending enrollment"`.
- Window over: `400 "Session expired. Please log in again."`.

Generates a 20-byte base32 secret, keeps it in the session for 10 minutes, and answers
`200 { "secret": string, "qrCode": string }`; `qrCode` is a `data:image/png;base64,...` QR of
`otpauth://totp/Plimail:<username>?secret=<secret>&period=30&digits=6&algorithm=SHA1&issuer=Plimail`
(username URL-encoded), as otplib 12's `keyuri` wrote it.

Source: `backend/src/routes/auth.js:522-542`

## auth.enrollmentEnable

`POST /api/auth/2fa/enrollment/enable`. Auth: pending forced enrollment. Rate limits: sign-in budget,
second factor.

Body: `{ code: string }`.

- `400 "Code required"`, `400 "No pending enrollment"`, `400 "Session expired. Please log in again."`.
- No setup secret or setup over: `400 "Setup session expired. Start over."`.
- `429 "Too many attempts. Please log in again."`.
- Wrong code: `400 "Invalid code, check your device clock and try again."` (the old message separated
  the two parts with a long dash; the frontend only displays it, so the wording may follow our style).
- New, under a lock on the user, as [the device enrollment](#authdeviceenrollmentenable): the password changed since
  the first step: `400 "Session expired. Please log in again."`; two-factor turned on meanwhile:
  `400 "Two-factor authentication is already on. Please log in again."`. Nothing is written.

Success: store the encrypted secret, `totp_enabled = true`, regenerate the session, full sign-in,
`totp_success`, `200 { "user": AuthUser, "recoveryCodes": string[] }` with `totpEnabled: true`. New:
the answer carries the ten [recovery codes](#totprecoverycodes) of the new secret, made in the same
transaction (replacing any earlier set); this is the only time they are shown.

Source: `backend/src/routes/auth.js:544-590`

## auth.logout

`POST /api/auth/logout`. Auth: none (works signed out).

Body (optional): `{ pushEndpoint?: string }`.

- With a session user and a `mf_td` cookie: delete that trusted device row.
- With a session user and `pushEndpoint`: delete that push subscription of the user.
- Destroy the session, close the sockets of this session, clear cookies `connect.sid` and `mf_td`
  (same `Path`, `SameSite`, `Secure`), stop the user's mail connections.
- `Clear-Site-Data: "cache"`: the browser drops the photos, attachments and pictures it had cached. Never
  `"storage"`: the web app empties it itself, and keeps the choices about the device.

New: sent with a [device token](#device-tokens), it revokes that token and closes its sockets instead; no
cookie is cleared (none is involved).

`200 { "ok": true, "endSessionUrl": null }`. `endSessionUrl` is a provider logout URL only with OIDC
(V1.1); the frontend navigates to it when not null, else to `/login`.

Source: `backend/src/routes/auth.js:592-631`, `frontend/src/utils/signOut.js:27-34`

## auth.me

`GET /api/auth/me`. Auth: session. Allowed while locked.

`401 "Not authenticated"` without session user or when the user row is gone.

`200 { "user": AuthUser & { hasPassword: boolean, hasLockPin: boolean, lockPinLength: number | null, lockPinVersion: string | null, locked: boolean, createKeys: true } }`.
`createKeys`: this server takes the key of a creation ([Create keys](calendar.md#create-keys)); absent from an older one.
`lockPinVersion` changes each time a lock PIN is set, even the same one, and is null without a PIN: an opaque keyed
value. A phone that keeps a check of the PIN for when there is no network (specs/mobile-offline.md) drops it when this
value is not the one it knew. An older server does not send it.
Refreshes `session.isAdmin` from the database and records activity.

The frontend calls it at every start: `locked: true` shows the lock screen and skips loading
preferences (the API is 423 then); a 401 shows the login page. It also keeps the answer for offline
reading unless `locked`.

Source: `backend/src/routes/auth.js:633-643`, `frontend/src/App.jsx:66-100`

## auth.sessions

`GET /api/auth/sessions`. Auth: session. New route (the old backend has none; shape from the new
frontend's request on #49).

`200 { "sessions": [{ id, current, createdAt, lastSeenAt, ip, userAgent }] }`: the unexpired sessions
whose user is the session user (sessions still waiting for a second factor have no user and are left
out). Order: the current session first, then by `lastSeenAt`, newest first.

- `id`: an opaque handle, the first 32 hex digits of SHA-256 of the session id. The session id itself is
  a bearer secret (only its HMAC in the cookie stands between it and a forged cookie) and never leaves the
  server.
- `current`: this request's session.
- `createdAt`: when the session row was created, which is the sign-in (every sign-in regenerates the id).
- `lastSeenAt`: the rolling expiry minus 7 days, so the last request to within a minute (the expiry is
  only rewritten when it moves by more than a minute, see Storage in Postgres).
- `ip`, `userAgent`: `signInIp` and `signInUserAgent` of the session data, written by the sign-in;
  `null` for sessions signed in before this was added.

Deviation from the proposal: none in the shape; `id` is documented as a hash, not the session id.

Source: new; session storage as in [Storage in Postgres](#storage-in-postgres).

## auth.stillActing

`GET /api/auth/still-acting`. Auth: session. New route.

`200 { "items": [{ kind, name, target }] }`: what goes on acting for the user whatever they change to sign in, since it
may have been added by someone who was in the account. `forward`: an enabled inbox rule that forwards (its name, the
address); `public_link`: a calendar with a public link (its name, `null`); `reply_to`: an alias whose answers go
elsewhere (its address, the Reply-To); `assistant`: the user's own assistant server (the provider, its address).
Nothing here is removed by a password change: these may well be the user's own. The web lists them in Settings,
Security. The Sieve filters of the mail servers are not in it (reading them means a connection to each server).

Source: new.

## Mails and pages of the server

What the server writes by itself (sign-in code, address verification, password reset, recovery address, security
notices, end of all sign-ins, account deletion, invitation, and the pages of `/recovery-email/confirm`) exists in
French, English, German and Italian (`apps/api/src/systemMail/`). The subjects and titles of this specification are the
English ones. The language is the person's: `preferences.language`, else the locale of the native app they used last
(`push_devices.locale`), else the `Accept-Language` of a request of their own, else the instance's (the
`preferences.language` of its first administrator who chose one), else English, also for a chosen language without a
text. An invitation takes the language of the administrator who sends it; the page of a link that no longer works,
that of the browser.

Each mail is sent as text and HTML with the same words, no image, no remote file and no tracked link. A code is the
first thing in it, at the end of its line. No mail to an unproven address names an account.

## Security notices

When the user changes the password, adds a passkey, or turns two-factor on or off, a `security` notification is added
and a mail goes to the recovery address (someone in the session could clear the first). After a password change, a
reset, an administrator setting the password or ending the sessions, and when `auth.stillActing` has something, a second
one (`still_acting`) points to it. The security log gets `rule_forward_added` (a rule that forwards to a new address),
`sieve_redirect_saved` (a script or filter with a redirect was saved) and `calendar_link_created`.

## auth.revokeOtherSessions

`POST /api/auth/sessions/revoke-others`. Auth: session. No body. New route.

Ends every other session of the user (one `DELETE` on `user_id`, the current one kept) and closes their
WebSocket connections. New: it also revokes every [device token](#device-tokens) of the user but the one of
this request (when the request is made with a token), and forgets every
[trusted browser](#trusted-devices-migration-0020) but the one of this request, so that a browser signed out here needs
the second factor again. The browser pushes of the ended sessions stop ([auth.pushSubscribe](#authpushsubscribe)). The
API tokens stay (specs/api/api-tokens.md); the web says so to a user who has some. `200 { "ok": true, "revoked": number }`, sessions and
devices counted together. Logs `sessions_revoked` in `auth_events` when at least one was ended. No password asked: ending sessions only protects the account.

Source: new; same store call as the password change (`auth.changePassword`).

## auth.revokeSession

`DELETE /api/auth/sessions/:id`. Auth: session. New route.

`:id` is a handle from [auth.sessions](#authsessions). It is looked up among the session user's own
sessions only (INV-24): a malformed handle, a handle of another user's session, a raw session id or an
expired session answer `404 "Session not found"`. The current session:
`400 "This is the current session: sign out instead"` (the frontend signs out with `auth.logout`).
Otherwise the session row is deleted, its sockets are closed (`Unauthorized`), `session_revoked` is
logged, and `200 { "ok": true }`.

Source: new.

## Browser sessions

Removed. Plimail used to let several users sign in on one browser (routes `auth.browserSessions`,
`auth.addBrowserSession`, `auth.switchBrowserSession`, `auth.logoutBrowserSession`,
`auth.logoutAllBrowserSessions`, the `X-Plimail-User` header and its `409 user_switched` / `428 user_required`
answers). No client uses them any more and the routes, the header check and the error codes are gone.

What remains, for a browser that still holds the `plimail.sessions` cookie from before:

- `connect.sid` is the one session every request and WebSocket acts for; it is read exactly as for a browser
  with one user, and no header is required. A request never answers 428 or 409 because of the cookie.
- Nothing writes the cookie any more. It lists other signed-in sessions (signed ids in the `connect.sid`
  format, at most 10 read; an entry whose signature does not verify is ignored). A session listed in it is not
  ended by a sign-in over it (`regenerate`); it ends by logout, revocation or idle expiry.
- [auth.lock](#authlock) also locks every session listed there (sockets close `1008 "Locked"`). The fifth wrong
  PIN of [auth.unlock](#authunlock) ends them all and clears the cookie. [auth.logout](#authlogout) removes the
  ended session from it.

## auth.events

`GET /api/auth/events?limit=50&before=<ISO date>`. Auth: session. New route: the user's own part of the
security log that `admin.getAuthEvents` shows in full.

Query: `limit` a positive integer (default 50, values above 100 read as 100), else
`400 "limit must be a positive integer"`; `before` a date `Date` parses (ISO 8601), else
`400 "before must be an ISO 8601 date"`. Rows of `auth_events` whose `user_id` is the session user,
created strictly before `before`, newest first (then by id).

`200 { "events": [{ id: string, type, at, ip: string|null, userAgent: null, success: boolean }] }`.
`type` is the stored `event_type` (`login_success`, `login_fail`, `totp_success`, `totp_fail`,
`password_changed`, `passkey_added`, `session_revoked`, ...). Events without a user (a failed sign-in for
an unknown name) are never shown.

Deviation from the proposal: `userAgent` is always `null`, as `auth_events` (a table shared with the old
backend) has no such column. Paging by `before` can skip an event that has the same timestamp as the last
one of the previous page (microsecond timestamps make this rare).

Source: new; table as in [Auth events](#auth-events).

## auth.deviceLogin

`POST /api/auth/device-login`. Auth: none. No `X-Requested-With` needed. New route (native apps): the
password sign-in of [auth.login](#authlogin) and its second factor, ending in a
[device token](#device-tokens) instead of a cookie. It never sets a cookie and never reads one.

The body says which step it is: with `challenge`, the second step (or a resend); without, the first.

**First step.** Body `{ username, password, deviceName, platform }`. Rate limits: the sign-in budget of the
address, then the per-account login limit, the same counters as `auth.login` (a guess here counts against
the web sign-in too). Order:

1. Sign-in budget: `429`.
2. `username` or `password` missing or not a string: `400 "Username and password required"`.
3. `deviceName` not a string of 1 to 100 characters once control characters are blanked and it is trimmed:
   `400 "deviceName is required (1 to 100 characters)"`. `platform` not one of `android`, `ios`, `other`:
   `400 "platform must be one of android, ios, other"`.
4. `internal_auth_disabled = 'true'`: `403` as `auth.login`.
5. Per-account limit `429`; unknown user, user without password, wrong password: `login_fail`,
   `401 "Invalid credentials"`, timing equalized, exactly as `auth.login`.
6. Password right: the per-account and budget hits are handed back. The epoch is the one read with the hash.
   No trusted-device skip (a token outlives any browser trust): the second factor is always asked.
7. `totp_enabled`: `200 { "requiresTOTP": true, "challenge": string, "expiresIn": 300 }`.
8. `mfa_enforcement = 'required'` and a `recovery_email` the code could be sent to:
   `200 { "requiresEmailOTP": true, "emailHint": string, "challenge": string, "expiresIn": 600 }` (the
   code mail of `auth.login`). With a `recovery_email` the code could not be sent to:
   `503 { "error": "The sign-in code could not be sent, try again in a few minutes", "code":
   "code_not_sent" }`, as `auth.login` (enrolling then would let the password alone register its own
   authenticator). Without a `recovery_email`: `200 { "requiresMFAEnrollment": true, "enrollmentToken":
   string, "expiresIn": 600 }`, the app enrolls an authenticator with
   [auth.deviceEnrollmentSetup](#authdeviceenrollmentsetup) then
   [auth.deviceEnrollmentEnable](#authdeviceenrollmentenable), which signs the device in. (A server before
   this answered `{ "requiresMFAEnrollment": true }` alone: the app then sends the user to the web app.)
9. Otherwise the device is signed in (below).

The challenge is 32 random bytes (base64url), stored for its lifetime in the session store under
`devchal:<SHA-256 of it>` with the user, the method, the epoch, the device name and platform. It is not a
session (no `userId`, no `pendingUserId`), so it signs nothing in as a cookie.

**Second step.** Body `{ challenge, code }`. Sign-in budget first (`429`). An unknown or malformed challenge:
`400 "No pending authentication"`; an expired one is dropped, `400 "Authentication timed out. Please log in
again."`. `code` missing: `400 "Code required"`. Then the per-user second factor budget shared with the web
(`totp:<userId>`, `429 "Too many attempts. Please log in again."`).

- TOTP: a 6-digit code, checked with the same replay guard as the web (one code signs in once, browser or
  device), else a recovery code (single use, logs `recovery_code_used`, the answer adds
  `recoveryCodesRemaining`). Wrong: `totp_fail` or `recovery_code_fail`, `401 "Invalid code"`.
- Email code: as `auth.verifyEmailOtp`; wrong or expired: `totp_fail`, `401 "Invalid or expired code"`.
- Right: the challenge is claimed by deleting it; only the request whose delete removed the row goes on
  (two valid codes sent at once on one challenge sign in one device, the other answers
  `400 "No pending authentication"`). The budgets are reset, and the device is signed in under the epoch of
  the first step: a password changed in between leaves the new token revoked.

**Resend.** Body `{ challenge, resend: true }` for an email challenge: same checks and limits as
`auth.sendEmailOtp` (`503 smtp_disabled`, `429 "Too many code requests..."`, `500` when the mail fails),
`200 { "ok": true, "emailHint": string }`.

**Signed in.** A user may hold at most 50 active devices (counted and written under a per-user advisory
lock, so parallel sign-ins cannot go past it together): past that,
`409 { "error": "Too many devices are signed in. Sign one out in Settings > Security.", "code":
"too_many_devices" }`. Otherwise a `device_tokens` row is written, the user's mail connections start,
`device_login` is logged, and the answer is
`200 { "token": string, "expiresAt": string, "device": Device, "user": AuthUser }` (`Device` as in
[auth.listDevices](#authlistdevices), `current: false`; `expiresAt` ISO 8601, the token's end under the
[lifetimes](#device-tokens)). The token is shown only here.

Any unexpected error of the first step: `500 "Login failed"`; a saturated password hashing pool: `429` as
`auth.login`.

**Enrollment token.** 32 random bytes (base64url, 43 characters), stored for 10 minutes in the session store
under `devenrol:<SHA-256 of it>` with the user, the epoch read with the password hash, the device name and
platform (no `userId`: it is not a session, and its value is never stored). Only the two enrollment routes
read it, from their JSON body: it is not a bearer token (any `/api` route answers `401` to it), not a cookie,
not a `challenge`. It ends when its enrollment signs the device in, when its 10 minutes are over (the setups
do not extend them), or when the second factor budget runs out. Setups do not end it.

Source: new; behaviour of [auth.login](#authlogin), [auth.totpChallenge](#authtotpchallenge) and
[auth.verifyEmailOtp](#authverifyemailotp).

## auth.deviceEnrollmentSetup

`POST /api/auth/device-login/enrollment/setup`. Auth: none (the enrollment token). No `X-Requested-With`
needed. New route (native apps): [auth.enrollmentSetup](#authenrollmentsetup) for a device sign-in.

Body: `{ enrollmentToken: string }`.

- Unknown, malformed or used token: `400 "No pending enrollment"`. Expired: dropped,
  `400 "Session expired. Please log in again."`.
- More than 10 setups in 15 minutes for the user (the counter of [totp.setup](#totpsetup)):
  `429 "Too many attempts. Try again later."` with `Retry-After`.

Generates a secret as [auth.enrollmentSetup](#authenrollmentsetup) and keeps it, encrypted as
`users.totp_secret`, with the token (a later setup replaces it); the token's end does not move.
`200 { "secret": string, "qrCode": string }`: the app shows the QR code and the secret (to type in, or to open
with an `otpauth://` link on the same phone).

Source: new.

## auth.deviceEnrollmentEnable

`POST /api/auth/device-login/enrollment/enable`. Auth: none (the enrollment token). No `X-Requested-With`
needed. Rate limits: sign-in budget, second factor per user. New route (native apps):
[auth.enrollmentEnable](#authenrollmentenable) for a device sign-in, ending in a device token.

Body: `{ enrollmentToken: string, code: string }`. Order:

1. Sign-in budget: `429`.
2. Token unknown, malformed or used: `400 "No pending enrollment"`; expired: dropped, `400 "Session expired.
   Please log in again."`.
3. `code` missing: `400 "Code required"`. No setup yet: `400 "Setup session expired. Start over."`.
4. The per-user second factor budget shared with every sign-in (`totp:<userId>`, 5 in 15 minutes):
   `429 "Too many attempts. Please log in again."`, and the token is dropped.
5. Not a code of the setup's secret (one step either side): `totp_fail`, `400 "Invalid code, check your
   device clock and try again."`.
6. The token is claimed by deleting it: only the request whose delete removed it goes on (`400 "No pending
   enrollment"` for the other).
7. In one transaction, with the user row locked: a password changed since the first step (epoch moved):
   `400 "Session expired. Please log in again."`; a second factor turned on meanwhile:
   `400 "Two-factor authentication is already on. Please log in again."` (never replaced). Else the
   encrypted secret is stored with `totp_enabled = true`, the step of the code is recorded (it cannot sign in
   again, `user_totp_steps`), the ten [recovery codes](#totprecoverycodes) replace any earlier set, and the
   device row is written under the epoch of the first step. Past 50 active devices the whole transaction is
   rolled back (nothing turned on, no codes lost): `409 { "code": "too_many_devices" }` as
   [auth.deviceLogin](#authdevicelogin).
8. The budgets are reset, `totp_success` and `device_login` are logged, the user's mail connections start,
   and the answer is `200 { "token", "expiresAt", "device", "user", "recoveryCodes": string[] }`
   (`user.totpEnabled: true`). The token and the recovery codes are shown only here.

Source: new.

## auth.deviceRefresh

`POST /api/auth/device-refresh`. Auth: session, from a device token only. No body. New route (native apps,
issue #436): swaps the request's device token for a new one.

1. Authenticated by a cookie session: `400 { "error": "Only a device token can be refreshed", "code":
   "device_token_required" }`. Without any sign-in: `401` as every session route.
2. More than 20 refreshes in an hour for the device: `429 "Too many refreshes. Please wait."` with
   `Retry-After`.
3. The row is locked (`SELECT ... FOR UPDATE`) and checked again: not revoked, current epoch, within the
   device's lifetime; the token sent is the current one, or one it replaced that is still accepted.
   Else `401 { "error": "Not authenticated", "code": "invalid_token" }` with `WWW-Authenticate`.
4. In the same transaction: the current token's hash goes to `device_token_history` (`retired_at` = now,
   which dates the new token) with a grace that has not started, and the new token's hash replaces it (`last_used_at` =
   now).
5. `200 { "token": string, "expiresAt": string, "device": Device }` (`current: true`). The token is shown
   only here.

Races: two refreshes of one device run one after the other (row lock); both answer 200 with a token that works,
since nothing tells which one the app keeps. The first use of the later one starts the grace of the other. A refresh and
a password change made with the same token serialize on the row the same way. A refresh sent with a token
past its end or its grace never gets here: the bearer check answers `401`, and revokes the device for a token used after
its grace. Nothing is logged for a
refresh (one a day per device would flood the security log).

Source: new.

## auth.listDevices

`GET /api/auth/devices`. Auth: session (cookie or device token). New route.

`200 { "devices": [{ id, name, platform, createdAt, lastUsedAt, lastIp, current }] }`: the user's valid
devices (not revoked, current epoch, used in the last 90 days, within their lifetimes), the one of this request first, then by last
use, newest first. `id` is the row's UUID (not a secret: the token is). `current` is true only for the device
whose token made this request (never from a browser). `lastUsedAt` and `lastIp` are to within a minute.

Source: new.

## auth.revokeDevice

`DELETE /api/auth/devices/:id`. Auth: session (cookie or device token). New route.

Looks the id up among the user's own devices only (INV-24): a malformed id, another user's device or one
already revoked: `404 "Device not found"`. Otherwise sets `revoked_at`, closes the device's sockets
(`Unauthorized`), logs `device_revoked`, and answers `200 { "ok": true }`. The current device may revoke
itself (the app's "sign out" can use this or [auth.logout](#authlogout)).

Source: new.

## auth.lock

`POST /api/auth/lock`. Auth: session. No body.

Sets `locked = true`, drops `reauthAt` (whoever unlocks types the PIN, which is not a sign-in: a sensitive
change after the unlock asks for the password, or the PIN, again) and the
[confirmation](admin.md#adminbackupreauth), saves the session, then closes the sockets
of this session with reason `Locked`.
New: with a [device token](#device-tokens), `403 { "error": "The screen lock is for browser sessions",
"code": "device_session" }` (a device session is never stored, so it could not stay locked).
A request of this session already in flight keeps the lock when it saves later (see
[Storage in Postgres](#storage-in-postgres)).
`200 { "ok": true }`. Works even when the user has no PIN (the frontend offers Lock only with one).

Source: `backend/src/routes/auth.js:653-660`

## auth.unlock

`POST /api/auth/unlock`. Auth: session. Allowed while locked.

Body: `{ pin: string }`.

- Empty PIN: `400 "PIN required"`.
- User has no PIN: `400 "No lock PIN set for this account"`.
- Wrong PIN: `401 "Incorrect PIN"`. The 5th failure within 15 minutes destroys the session and answers
  `401 { "error": "Too many attempts", "signedOut": true }`; the frontend reads `signedOut` and goes
  to the login page.
- The PIN is counted before it is compared; one beyond the limit is not compared and signs out as well.
- Right PIN: clear the counter, `locked = false`, `200 { "ok": true }`. This is the only
  write that may clear a stored lock (see [Storage in Postgres](#storage-in-postgres)).

The counter is of this session: the mistakes made on another device do not count here.

Source: `backend/src/routes/auth.js:662-689`, `frontend/src/utils/api.js:302-322`

## auth.setLockPin

`POST /api/auth/lock-pin`. Auth: session.

Body: `{ pin: string, currentPin?: string }`. `pin` must be 4 to 6 digits
(`400 "PIN must be 4 to 6 digits"`). When a PIN exists:

- `currentPin` given (not empty): it must match (`403 "Current PIN is incorrect"`). Limit reached (5 per 15 min, 15 per
  day, per session), right or not: `429 { error, "code": "rate_limited" }` with `Retry-After`.
- `currentPin` missing or empty (new, the forgotten PIN): allowed only when the session completed a sign-in
  (password, and the second factor when on; a passkey) or checked the password in the last 10 minutes
  (`reauthAt`, as `requireReauth`). A PIN unlock does not count ([auth.lock](#authlock) drops `reauthAt`), nor
  does a QR sign-in, and a device token never has it. Else `403 { "error": "Enter your current PIN, or sign
  in again to choose a new one.", "code": "reauth_required" }`. A locked session gets `423` first.

Stores bcrypt (cost 10). `200 { "ok": true }`. The web app's "Code oublié ?" signs out, and after the
sign-in offers to choose a new PIN without the old one.

Source: `backend/src/routes/auth.js:691-707`

## auth.removeLockPin

`DELETE /api/auth/lock-pin`. Auth: session.

Body: `{ currentPin?: string }`. No PIN set: `200 { "ok": true }` without checking. Otherwise `currentPin`
is checked as in [auth.setLockPin](#authsetlockpin): limit reached, `429`; wrong, `403 "Current PIN is incorrect"`; missing outside
the 10 minutes after a sign-in, `403 { "code": "reauth_required" }`. Else clears it, `200 { "ok": true }`.

Source: `backend/src/routes/auth.js:709-720`

## auth.updateProfile

`PATCH /api/auth/profile`. Auth: session.

Body: `{ displayName: string | null }`. Absent: `400 "Nothing to update"`. The value is stringified,
trimmed, cut to 100 characters; empty stores `NULL`. `null` clears it (the old backend stored the text `"null"`).
`200 { "ok": true, "displayName": string | null }`.

Source: `backend/src/routes/auth.js:722-729`

## auth.uploadAvatar

`POST /api/auth/avatar`. Auth: session.

Body: `{ avatar: string }`. Missing or not a string: `400 "Invalid avatar"`. Must start with
`data:image/(jpeg|png|gif|webp);base64,` (`400 "Invalid image format"`) and be at most 524288
characters (`400 "Image too large"`). `200 { "ok": true }`.

Source: `backend/src/routes/auth.js:731-741`

## auth.deleteAvatar

`DELETE /api/auth/avatar`. Auth: session. Sets `avatar = NULL`. `200 { "ok": true }`.

Source: `backend/src/routes/auth.js:743-747`

## auth.registrationStatus

`GET /api/auth/registration-status`. Auth: none.

`200 { "open": boolean, "internalAuthDisabled": boolean, "setup"?: true }`, the first two `true` only when the setting
is the string `'true'`. `setup`, present only while the server has no user: the first account needs the setup code
([auth.register](#authregister)), `open` is then always `true` and
`internalAuthDisabled` always `false`. The login page shows the register link when `open` or with an invite, and hides the
password form when `internalAuthDisabled`.

Source: `backend/src/routes/auth.js:749-760`

## auth.validateInvite

`GET /api/auth/invite/:token`. Auth: none.

`200 { "valid": true, "email": string }` for an unused, unexpired invite, else
`404 "Invalid or expired invite"`. The token is not otherwise validated (any string).

Source: `backend/src/routes/auth.js:762-771`

## auth.getPreferences

`GET /api/auth/preferences`. Auth: session.

`200` with the user's `preferences` JSON object as stored (`{}` when empty), plus `customCss` (the
`custom_css` system setting) when that setting is non-empty. The object is returned at the top level,
not wrapped. It may hold `calendarReminderDefaults`, written only by `calendar.setReminderDefaults`
(`calendar.md#calendarsetreminderdefaults`); `PATCH` cannot set it.

Each key the contract's `Preferences` names is answered in the contract's shape. `hiddenFolders` as
the older `{ "<accountId>": ["<path>", …] }` shape is answered as the `"<accountId>:<path>"` list; any
other value of the wrong shape is left out of the answer (the frontend uses its default) and stays stored
as it is. Keys the contract does not name are returned as stored.

Sharp edge: several values are stored as **strings** although the client sends numbers:
`pageSize`, `syncInterval`, `fontSize`, `sidebarWidth`, `markReadDelay`, `autoLockMinutes`,
`folderSyncInterval`. Return them as stored; the frontend parses them.

Effective values (new backend, additive). Besides what is stored, the answer always carries these keys,
filled with the old frontend's defaults when absent, so the new frontend never has to guess:

| Key                 | Values                                   | Default                                                | Old backend key       |
| ------------------- | ---------------------------------------- | ------------------------------------------------------ | --------------------- |
| `markReadBehavior`  | `immediate`, `delay`, `manual`           | `immediate`                                            | same key, same values |
| `markReadDelay`     | `"1"`-`"10"` (seconds, a string)         | `"1"`                                                  | same key, same string |
| `replyDefault`      | `reply`, `replyAll`                      | `reply`                                                | same key, same values |
| `shortcutsEnabled`  | boolean                                  | `true`                                                 | none (new)            |
| `undoNotices`       | boolean                                  | `true`                                                 | none (new)            |
| `undoSendDelay`     | `0`, `5`, `10`, `30` (seconds, a number) | `10`, or `0` when `undoSend` is `false`                | `undoSend` (boolean)  |
| `undoSend`          | boolean                                  | `true`                                                 | same key              |
| `remoteImages`      | `ask`, `always`, `never`                 | `ask`, or `always` when `blockRemoteImages` is `false` | `blockRemoteImages`   |
| `blockRemoteImages` | boolean                                  | `true`                                                 | same key              |
| `remoteImagesKnown` | boolean                                  | `true`                                                 | none (new)            |

Pairs kept in step: `blockRemoteImages` is `false` exactly when `remoteImages` is `always`, and
`undoSend` is `false` exactly when `undoSendDelay` is `0`. The new backend writes both keys of a pair
(see `auth.patchPreferences`); the old backend only the old one. So when the stored pair disagrees, the
old key was written later (after a rollback) and decides: `remoteImages` becomes `always` (unblocked) or
`ask` (blocked), `undoSendDelay` becomes `0` (off) or `10` (on, the old fixed window). `never` blocks like
`ask` and more: `mail.getBody` ignores the sender whitelist and `remoteImages=1`, and the image proxy
(`mail.getImage`) answers `404`; the frontend does not offer to load the images.
`shortcuts` (the old map of key overrides) is returned as stored and never changed by `shortcutsEnabled`.

Source: `backend/src/routes/auth.js:773-783`; defaults from `frontend/src/store/index.js:931-970`
(`replyDefault`, `markReadBehavior`, `markReadDelay`), `frontend/src/store/index.js:1052,1345-1347`
(`blockRemoteImages`), `frontend/src/utils/heldSend.js:6-10` (`undoSend`: 10 s when on).

## auth.patchPreferences

`PATCH /api/auth/preferences`. Auth: session. Also sent with `keepalive` on page exit.

Body: any subset of the keys below. Only keys that are present and not `null` are merged into
`users.preferences` (one `jsonb ||` update); unknown keys are ignored.

With several bad keys the first refusal is the one the old backend gave, in this order: the booleans up to
`readReceiptRequestAlways`, `readReceiptReply`, `composeFontFamily`, `composeFontSize`, `darkEmailBodies`,
`defaultSender`, `senderFavicons`, `listSort`, then the new keys.

Refused with `400` (message `"<key> must be a boolean"`) when present and not boolean:
`autoOpenReplyDrafts`, `undoSend`, `showSentToast`, `pgpAutoEncrypt`, `pgpAutoKeys`,
`readReceiptRequestAlways`, `darkEmailBodies`, and `senderFavicons` (checked even when `null`).
Other refusals:

- `readReceiptReply` not `ask`, `always` or `never`: `400 "readReceiptReply must be ask, always or never"`.
- `composeFontFamily` not `""` or a CSS font stack: `400 "composeFontFamily must be \"\" or a CSS font stack"`.
- `composeFontSize` not `""` or `8px`-`72px`: `400 "composeFontSize must be \"\" or a size from \"8px\" to \"72px\""`.
- `defaultSender` not `""`, `account:<uuid>` or `alias:<uuid>:<uuid>`:
  `400 "defaultSender must be \"\", \"account:<id>\" or \"alias:<id>:<accountId>\""`.
- `listSort` not an object of at most 500 entries keyed `<uuid|all>:<folder>` with
  `{ sort: date|from|subject, dir: asc|desc, starredFirst: boolean }`:
  `400 "listSort must map \"<accountId|all>:<folder>\" to { sort, dir, starredFirst }"`. Entries at the
  default (`date`, `desc`, `false`) are dropped.

New keys (new backend only; the old backend ignores them and keeps them in the JSON):

- `remoteImages`: `ask`, `always` or `never`, else `400 "remoteImages must be ask, always or never"`.
  Also writes `blockRemoteImages` (`false` for `always`, else `true`), overriding a `blockRemoteImages`
  sent in the same body.
- `undoSendDelay`: the number `0`, `5`, `10` or `30`, else `400 "undoSendDelay must be 0, 5, 10 or 30"`.
  Also writes `undoSend` (`false` for `0`, else `true`), overriding an `undoSend` sent in the same body.
  The frontend passes it as `undoSeconds` on send (`mail-send.md`).
- `shortcutsEnabled`: boolean, else `400 "shortcutsEnabled must be a boolean"`. `shortcuts` untouched.
- `remoteImagesKnown`: boolean, else `400 "remoteImagesKnown must be a boolean"`. With `remoteImages`
  `ask`, `true` lets a known sender's remote images through (`mail.getBody`); `false` blocks every
  sender not in `imageWhitelist`. No effect with `always` or `never`.
- `calendarTimezone`: an IANA time zone name the server knows (`Europe/Zurich`, `UTC`; no offsets such
  as `+01:00`), else `400 "calendarTimezone must be an IANA time zone name"`. Absent: the frontend uses
  the browser's zone. Requested by the new frontend (#49), no old key.
- `weekStart`: `monday`, `sunday` or `saturday`, else `400 "weekStart must be monday, sunday or saturday"`.
  Absent: `monday` (frontend default). Requested by the new frontend (#49), no old key.
- `chatNotifications`: where the chat conversations notify that have no choice of their own
  ([chat.md#mute-and-hide](chat.md#mute-and-hide)): `all`, `computer`, `phone` or `none`, else
  `400 "chatNotifications must be all, computer, phone or none"`. Absent: `all`. A change sends the `chat` event
  `conversations` to the user's own clients. New key, no old one.
- `workingHours`: `{ start, end }`, whole hours in the calendar's time zone, `0 <= start < end <= 24`
  (`{ "start": 8, "end": 18 }`), else `400 "workingHours must be { start, end } in whole hours, 0 <= start < end <= 24"`.
  Replaces the stored value as a whole. Saturday and Sunday are never worked days. `auth.getPreferences`
  always returns it: `{ start: 8, end: 18 }` for a user who never set it (or whose stored value is invalid).
- `eventReminderMinutes`: the reminder every event gets on top of its own VALARMs, in minutes before its start
  (Réglages › Agenda › Rappel par défaut): one of `0, 5, 10, 15, 30, 60, 120, 1440` (`EVENT_REMINDER_MINUTES` of
  the contract), `0` off; `null` is stored as `0` (off stays off). Anything else is
  `400 "eventReminderMinutes must be one of 0, 5, 10, 15, 30, 60, 120, 1440"`. `auth.getPreferences` always returns
  it: `60` for a user who never set it (or whose stored value is not a choice), so every user gets a reminder an
  hour before each event until they change it. Read by `calendar.dueReminders` and the
  [reminder push](calendar.md#reminder-push). New key, no old one.
- `savedSearches`: an array of at most 100 `{ id, name, q }` (`id` a uuid, unique in the array, stored in
  lower case; `name` 1 to 80 and `q` 1 to 500 characters after the trim, no control characters), replacing
  the stored array as a whole (`[]` empties it), else `400 "savedSearches must be an array of { id, name, q }"`.
  Other fields of an entry are dropped. Absent: no saved search. Requested by the new frontend (#49,
  2026-12-02 18:56), no old key; returned by `auth.getPreferences` as stored.
- `replyTemplates`: an array of at most 50 `{ id, name, html }` (`id` a uuid, unique in the array, stored in
  lower case; `name` 1 to 80 characters after the trim, no control characters; `html` at most 20 000
  characters, sanitized as a signature is), replacing the stored array as a whole (`[]` empties it), else
  `400 "replyTemplates must be an array of { id, name, html }"`. Other fields of an entry are dropped.
  Absent: no template. Returned by `auth.getPreferences` as stored. No old key.
- `notifyVips`: an array of at most 500 addresses, each trimmed, stripped of `<` `>`, put in lower case,
  at most 320 characters, of the form `local@domain` (no space or `<>()",;`); repeats dropped, order kept,
  else `400 "notifyVips must be a list of addresses"`. Important senders: see "Notification rules" below.
- `mutedThreads`: an array of at most 1000 `{ id, subject }`: `id` the thread key (`thread_id` of the list
  rows, a Message-ID or a row id; 1 to 998 characters, no control characters), `subject` a string, cut to
  200 characters (a label for Settings only). Other fields dropped; for an `id` given twice the last entry
  wins. Else `400 "mutedThreads must be a list of { id, subject }"`.
- `quietHours`: `{ enabled: boolean, start: "HH:MM", end: "HH:MM", days: number[], timezone: string }`,
  `days` 0 (Sunday) to 6 without repeats (at most 7, may be empty), `timezone` an IANA name the server knows.
  Other fields dropped. Else `400 "quietHours must be { enabled, start, end, days, timezone }"`.
- The three notification keys were requested by the new frontend (#49, Réglages > Notifications), no old
  key; each replaces the stored value as a whole (`[]` empties a list) and is returned by
  `auth.getPreferences` as stored, without a default. Checked in this order, after `savedSearches` and `replyTemplates`.
- `null` counts as absent for these five keys, `savedSearches`, `replyTemplates` and the three notification keys. Both calendar keys are returned by `auth.getPreferences`
  as stored, without a default.

Notification rules (applied by the push notifier, `packages/push/src/rules.ts`, read fresh on every new
message; `push.md#payload`). For a new message, after `PUSH_DISABLED`/`IMAP_READ_ONLY`, a disabled
account or another user's account:

1. Account muted (`notifications_muted`): no push.
2. Thread in `mutedThreads` (the message's `thread_key`, `thread_id` or `Message-ID` equals an `id`): no
   push, even from an important sender. Also taken out of the WebSocket `alertMessages`/`alertCount`
   (no toast, no sound); `messages` and `count` are unchanged.
3. Sender (`From` address, case ignored) in `notifyVips`: push, even in quiet hours and even from a folder
   the account does not notify about (`accounts.updateNotificationFolders`), except from a folder whose
   special use is `\Junk` or `\Trash` (the flag, case ignored, not the folder name): a `From` address is
   trivially spoofed, so there the important sender is treated like anyone else (rules 4 and 5 apply).
   Archive and the other folders keep the override. A folder special use that cannot be read (database
   error) counts as Junk, except for INBOX.
4. Quiet hours on: no push. They are on when `enabled`, `start` differs from `end`, and the wall clock in
   `timezone` (DST included) is in `[start, end)`, across midnight when `start` is later than `end`, on a
   day of `days` counted from the day the range started (Friday 22:00 to Saturday 07:00 is Friday's). A
   wall-clock time skipped by a DST change is never reached that night; one repeated is quiet twice.
   The WebSocket events and the unread counts are not affected: the open app and the badge still update.
5. Folder not notified: no push.
6. Otherwise: push.

Only pushes actually sent use the per-user rate budget (10 a minute). When some messages of an event are
dropped, the push names the rest; its `count` loses the dropped ones (only important senders left: their
number). Rules that cannot be read (database error) are logged and the push goes out without them.

Normalized, silently dropped when invalid:

- `theme`: one of `system`, `selfhostr`, `selfhostr-light`; any other value is stored as `system`.
- `replyDefault`: `reply` or `replyAll`. `markReadBehavior`: `immediate`, `delay`, `manual`.
  `afterRemove`: `next`, `previous`, `list`. `conversationMode`: `off`, `list`, `pane`.
  `timeFormat`: `auto`, `12`, `24`.
- `sidebarWidth`: integer 160-400, stored as string. `markReadDelay`: 1-10, string.
  `autoLockMinutes`: 0, 1, 5, 15, 20, 30 or 60, string. `folderSyncInterval`: 0, 900, 1800 or 3600, string.
  `fontSize`: stored as string.
- `hoverActionSet`: kept in the order `markRead, star, archive, snooze, delete, move`, unknown dropped.
- `aiActions`: at most 30 `{ id (64), label (60), prompt (2000) }`, entries missing one dropped.

Stored as given (strings): `font`, `layout`, `notificationSound`, `pageSize`, `scrollMode`,
`syncInterval`, `language`. Booleans: `blockRemoteImages`, `threadedView` (superseded, no longer read), `groupByConversation` (« Regrouper les mails par conversation »; the answer always has it, `false` when never set: one row per mail), `plaintextEmail`,
`hoverQuickActions`, `showAppBadge`, `showFaviconBadge`, `categorizationEnabled`, `showMobileAvatars`,
`gravatarAvatars`, `showMessagePreviews`, `sidebarAccountColors`, `keepConversationsTogether` (web: « Garder les conversations ensemble »; absent reads as on, `false` is one row per mail; independent of `groupByConversation`, which the apps read), `showAllInboxes` (the « Toutes les boîtes » entry of the sidebar; absent reads as shown, `false` hides it), `soundsEnabled` (the app's sounds; absent reads as on), `promotionsOffered` (web: the one offer to file promotions apart was answered; absent reads as not yet). JSON: `imageWhitelist`, `shortcuts`, `hiddenFolders`,
`swipeActions`, `expandedAccounts`, `collapsedFolders`, `favoriteFolders`, `recentFolders`,
`folderOrder`, `chatOrder` (`{ teams?: string[], rooms?: string[] }`: the ids of the text teams and the voice rooms in the order this user gave them in the Messagerie column; personal, display only, ids that no longer exist are ignored by the clients).
`chatFirst` (`people` or `channels`; any other value is dropped): what the Messagerie column of the web shows first, the people when absent.

Side effects: `syncInterval` of 15-120 s changes the user's IMAP poll interval;
`folderSyncInterval` changes the folder list sync interval (engine calls). A change of the effective
`syncInterval` reconnects the user's enabled accounts 30 s later, and at most once a minute per user: a burst
of changes shares one reconnect that reads the value stored by then (a loop of writes would otherwise reconnect
to the user's IMAP servers nonstop, and a provider may ban the instance's address).
**V1 difference (decision):** `MailEngine` has no per-user interval yet, so the new backend only
stores both values; the engine keeps its own intervals until the contract gains a per-user setting.

`200 { "ok": true }`.

Source: `backend/src/routes/auth.js:785-1008`

## auth.whitelistAdd

`POST /api/auth/preferences/whitelist-add`. Auth: session.

Body: `{ type: "address" | "domain", value: string }`. Bad type or empty value:
`400 "type must be \"address\" or \"domain\" and value must be a non-empty string"`. The value is
trimmed and lower-cased; a domain (an optional leading dot allowed) must look like a hostname with a
TLD of 2+ letters (`400 "Invalid domain format"`), an address must look like `a@b.c`
(`400 "Invalid email address format"`).

Appends to `preferences.imageWhitelist.addresses` or `.domains` atomically (one SQL update, no
duplicates, creates the keys when missing). `200 { "ok": true }`.

Source: `backend/src/routes/auth.js:1010-1058`

## auth.getRecoveryEmail

`GET /api/auth/profile/recovery-email`. Auth: session.
`200 { "email": string | null, "pendingEmail": string | null, "canSend": boolean }`. `canSend` is false while the server
has no system email (or sends nothing): nothing would go to the address, so the app does not ask for one.

`email` is the **active** address, the one reset links and sign-in codes go to. `pendingEmail` (new, the
frontend ignores it) is an address saved through [auth.updateRecoveryEmail](#authupdaterecoveryemail)
whose link is not used yet and not expired, else null.

Choice for the unchanged frontend: its security screen fills the field from `email` and, after a save,
shows "Saved" and keeps the typed value until the page is reloaded. Showing the pending address as
`email` would make a not-yet-confirmed address look active, which is the very confusion to avoid. So
after a reload the field shows the address still in force; the confirmation mail tells the user what to
do, and saving the new address again sends a fresh link.

Source: `backend/src/routes/auth.js:1062-1066`; frontend `components/AdminPanel.jsx:7162-7166`.

## auth.updateRecoveryEmail

`PATCH /api/auth/profile/recovery-email`. Auth: session.

Body: `{ email: string | null, currentPassword?: string }`. Absent: `400 "email required"`. Trimmed,
lower-cased; empty or null clears it. Not like `a@b.c`: `400 "Invalid email address"`.

New, re-authentication (security audit, finding 4; the old backend took no proof). Any value other
than the active address (a new one, or removal) needs one of:

- a [confirmation](#passkeysconfirmverify) of the last five minutes in this session. A recent sign-in no longer
  stands in for it: whoever receives the reset links can set the password that confirms everything else;
- `currentPassword`, checked as [auth.changePassword](#authchangepassword) checks it, with the same
  answers: over 1024 characters or not a string `400 "currentPassword is required"`, account without
  password `400 { error, code: "no_password" }`, login per account limit
  `429 { error, code: "rate_limited" }`, wrong `403 { "error": "The current password is wrong",
  "code": "wrong_password" }`. A right one counts as a fresh re-authentication.

Neither: `403 { "error": "Enter your current password to change the recovery email.", "code":
"reauth_required" }` (for an account without password: `"Sign out and sign in again, then change the
recovery email within 10 minutes."`). 403, not 401: the frontend would sign out. The frontend shows
the text as is. Setting the active address again needs nothing. Success answers are unchanged.

New (the old backend set any address at once, so a stolen session could point reset links at the
attacker's mailbox and take the account over for good): a **new** address only becomes active from a
link mailed to it.

- **Removal** (empty or null), or the **active address again**: applied at once in one transaction, as
  before (the advisory-lock check of `applyRecoveryEmail` still applies, `409 "This recovery email is
  already used by another account."` only for pre-existing duplicates); a pending change is dropped. When
  the value changes, the user's reset tokens and email codes are deleted. Removing hands the account to
  nobody, but it leaves the user without reset links: it is re-authenticated as above.
- **Another address**:
  1. `503 { error, code: "smtp_disabled" }` while `SMTP_DISABLED` is set (nothing written; the link could
     not be sent).
  2. At most 5 links per user per hour (in memory):
     `429 "Too many recovery email changes. Try again later."` with `Retry-After`.
  3. Whether another account holds the address is **not** looked at (no answer or timing tells it; the
     `409` of #102 was an oracle that also let anyone squat a victim's address). The conflict is found
     when the link is used.
  4. A random 32-byte hex token; the mail goes to the **new** address through the system email only (no
     fallback to a user's own mailbox): subject `Confirm your Plimail recovery email`, naming no account
     (nobody has proven the address yet), with `<APP_URL>/recovery-email/confirm?token=<token>`, valid 24 hours. Send failure:
     `500 "The confirmation email could not be sent. Check the system email configuration."`, nothing
     stored. The answer waits for the send (the frontend shows the error as is).
  5. Only after sending: upsert `recovery_email_changes` (one row per user, so a newer request voids
     the older link) with the new address, the active one (`previous_email`), the token's SHA-256 and
     `expires_at`.
  6. `200 { "ok": true }`: what the frontend expected before; the active address is unchanged.

A pending change is also dropped by a password change, a password reset, and any other change of the
address (admin editor, confirmation): it may be an intruder's.

Table (migration `0005_recovery_email_changes`, `apps/api/src/migrations.ts`, additive and idempotent):
`recovery_email_changes (user_id UUID PK -> users ON DELETE CASCADE, email, previous_email, token_hash
UNIQUE, expires_at, created_at)`. It sits beside `users`, so a pending address never meets the unique
index on `lower(users.recovery_email)` (#110); the old backend ignores it after a rollback.

Source: `backend/src/routes/auth.js:1068-1089` (old behaviour: set at once).

## auth.recoveryEmailConfirmPage

`GET /recovery-email/confirm?token=<token>`. Auth: none (the link may be opened in another browser).
Outside `/api`, like the frontend's own pages, because it is opened from a mail and the frontend has no
screen for it; answers HTML (`text/html`), no script.

Changes nothing: mail scanners follow links. Token not 64 hex characters, unknown or expired:
`400`, page "Link not valid". Otherwise `200`, a page naming the address and the account with a
**Confirm** button (a form `POST` to the same URL).

Source: none (new).

## auth.confirmRecoveryEmail

`POST /recovery-email/confirm?token=<token>`. Auth: none. No body is read. HTML answers.

In one transaction: delete the row whose `token_hash` is the token's SHA-256 and `expires_at` is in the
future (`DELETE ... RETURNING`: a link works once, even when it then fails); none:
`400` "Link not valid". The user's active address must still be `previous_email` (else `400`, a change
made another way since). Then `applyRecoveryEmail`: another account holds the address (checked under the
advisory lock, or caught by the unique index of #110): `409` page "Address already in use", nothing
changed but the link is spent. Otherwise the address is active, the user's reset tokens and email codes
are deleted, `200` page "Recovery email confirmed", and after commit the **old** address gets the notice
`Your Plimail recovery email was changed` (new address masked; skipped when there was none or while
`SMTP_DISABLED` is set).

Source: none (new).

## auth.changePassword

`POST /api/auth/password`. Auth: session.

Body: `{ currentPassword: string, newPassword: string, pgpKeys?: array }`.

- `currentPassword` missing, empty or over 1024 characters: `400 "currentPassword is required"`.
- New password policy: `400`.
- Account without password: `400 { "error": "This account signs in without a password", "code": "no_password" }`.
- Login per account limit: `429 { "error": "Too many attempts. Try again later.", "code": "rate_limited" }` with `Retry-After`.
- Wrong current password: `password_change_fail`,
  `403 { "error": "The current password is wrong", "code": "wrong_password" }` (403, not 401: the
  frontend would sign out on 401).
- In one transaction: re-read the hash `FOR UPDATE`; if it changed meanwhile,
  `409 { "error": "The password changed meanwhile", "code": "password_changed" }`. Store `pgpKeys`
  when given (PGP is V1.1: the field is accepted and ignored until then, see open questions), set the
  new hash, delete the user's reset tokens and email codes.
  New in the same transaction: delete the user's trusted devices (the old backend kept them, so a
  device an intruder had marked kept skipping the second factor) and API tokens (the old backend kept
  them too, so a token an intruder had made outlived the change; a token cannot call this route) and bump the
  [session epoch](#session-epoch); this session takes the new epoch.
  The passkeys stay, since the person knew the password: the web then lists them and offers to remove them all.
- After commit: end every **other** session of the user and their sockets; `password_changed` event.

`200 { "ok": true }`.

Source: `backend/src/routes/auth.js:1091-1153`

## auth.forgotPassword

`POST /api/auth/forgot-password`. Auth: none. Rate limit: sign-in budget.

Body: `{ email: string }`.

- `internal_auth_disabled = 'true'`: `403 "Password login is disabled on this server."`.
- `503 { error, code: "smtp_disabled" }` while sending is switched off (`SMTP_DISABLED`, see [mail-send](mail-send.md#sending-switched-off-smtp_disabled)), next, before the address is read or looked up (the same answer for every address).
- Missing or not a string: `400 "Email required"`. Not like `a@b.c`: `400 "Invalid email address"`.
- Otherwise always `200 { "ok": true }` **at once**, whether or not a user has that recovery email,
  and even when sending fails (logged only). The lookup and the mail run after the answer: the old
  backend sent before answering, only for a known address, so the response time told who has an
  account.

In the background: look up the users whose `recovery_email` (lower-cased) is the address. Several
(rows from before the write-time check of [auth.updateRecoveryEmail](#authupdaterecoveryemail)): send
nothing and log a warning, since there is no right account to pick (the old backend took any one).
Exactly one, with a password, and fewer than 3 links mailed to that account in the last hour (else nothing is sent,
silently, and the last link stays good): make a random 32-byte hex token, send
`<APP_URL>/?reset_token=<token>` (valid 1 hour, subject `Reset your Plimail password`) through the
system email configuration **only**; only after sending, replace the user's reset tokens with the
token's SHA-256.

Deliberate difference from the old backend: it fell back to the user's own or an admin's SMTP account when
the system email was missing. That is gone. Without a usable system email (not configured, or the send
fails) nothing is sent, no token is stored, the answer is still the same `200 { "ok": true }` at the same
time, and the log says `forgot-password: system email not configured` or the send error (no address, link
or token). Reason: a personal account would send from the admin's name to an unverified address and keep
every reset link in its Sent folder, readable by whoever can open that mailbox. The email sign-in code
uses the system email only too. Only admin invites (`admin.createInvite`) still fall back to the admin's
own account, since the admin drives them.

Source: `backend/src/routes/auth.js:1155-1280`

## auth.resetPassword

`POST /api/auth/reset-password`. Auth: none. Rate limit: sign-in budget (handed back on success).

Body: `{ token: string, password: string }`.

- Token missing or not a string: `400 "Token required"`. Password policy: `400`.
- In one transaction: delete the reset token row matching the trimmed token's SHA-256 with
  `expires_at > NOW()` (`DELETE ... RETURNING`, so two concurrent resets cannot both pass); none:
  `400 "Invalid or expired reset link"`. Set the new hash, delete all trusted devices, linked
  identities (V1.1, while password sign-in is on), API tokens and passkeys of the user.
- After commit: end **every** session of the user and all their sockets; `passkey_removed` when there was one; a mail
  to the recovery address says that every way in was ended.
- Unexpected failure: `500 "Failed to reset password"`.

`200 { "ok": true }`. The user is not signed in by this; the frontend shows the login form.

Source: `backend/src/routes/auth.js:1282-1334`

## Account deletion

New (no route in the old backend). A user deletes their own Plimail account in two steps: a request
confirmed by the password and the second factor, then, after a **grace period of 7 days**
(`ACCOUNT_DELETION_GRACE_MS`, `apps/api/src/auth/accountDeletion.ts`), the deletion itself, done by a
background tick. During the grace period the account works as before and the user can cancel.

Table (new, `apps/api` migration 0068, dropped with its user):

```sql
account_deletions (user_id UUID PRIMARY KEY -> users ON DELETE CASCADE,
  scheduled_for TIMESTAMPTZ NOT NULL, requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW())
```

**What goes.** The user row, and with it, by the `ON DELETE CASCADE` of every table that names the user
or one of their mail accounts: the mail accounts as Plimail knows them (settings, encrypted credentials,
aliases), the cached folders, messages and bodies, sessions, trusted devices, device tokens, push
subscriptions, passkeys, two-factor secrets and recovery codes, contacts, address books and calendars with
their cached events, CalDAV/CardDAV account settings, rules, block list, signatures, scheduled sends,
notifications, PGP keys, preferences. `auth_events` keep their rows with `user_id` set to `NULL` (the
security log of the instance, pruned after 90 days). This is the same deletion as
[admin.deleteUser](admin.md): one function, `deleteUserAccount`.

**What does not.** The filters and the out-of-office reply Plimail put on the user's mail servers are stopped, once
the row is gone, in the background and without a retry (as [accounts.delete](accounts.md#accountsdelete) with
`serverFilters=off`; the server's log says the outcome). Nothing else is sent to the user's servers: no IMAP `EXPUNGE`, `MOVE`, `STORE \Deleted`
or folder deletion, no CalDAV or CardDAV `DELETE`, no mail. The mail, events and contacts stay on the
provider. Before the row goes, the user's mail accounts are stopped on the engine (IMAP connections
closed); after, their sessions are ended and their WebSocket connections closed. Google grants given to
Plimail are revoked, as the admin deletion does ([oauth.md](oauth.md)).

**The last administrator** of the instance cannot delete their account: `409` when asked, and at the due
date the tick checks again (an admin may have been demoted or deleted meanwhile). An admin whose own
deletion is pending does not count as another admin. When the check fails at the due date the deletion
is cancelled, logged at `warn` and in `auth_events` (`account_deletion_cancelled`, actor `system`), and
the account stays.

**The tick** runs every 10 minutes (`main.ts`): it deletes, one after the other, the accounts whose
`scheduled_for` has passed (at most 20 a run). Each deletion re-reads its row under a lock, so a
cancellation that commits first wins. A failure is logged at `error` and retried at the next tick.

Auth events: `account_deletion_scheduled`, `account_deletion_cancelled`, `account_deletion_fail` (wrong
password or code; `success = false`) and `account_deleted` (written after the delete, `user_id` `NULL`).

An account without a local password (single sign-on only, V1.1) cannot confirm the request: `400
no_password`. An administrator deletes it ([admin.deleteUser](admin.md)).

## auth.deletionStatus

`GET /api/auth/account/deletion`. Auth: session.

`200 { "scheduledFor": string | null }`: the due date (ISO 8601) of the pending deletion, `null` when
none.

## auth.scheduleDeletion

`POST /api/auth/account/deletion`. Auth: session.

Body: `{ password: string, confirmation: "supprimer", code?: string }`. `code` is a current authenticator
code or an unused recovery code (used up by this call), required when two-factor is on.

In this order:

- `password` missing, empty, not a string or over 1024 characters:
  `400 { "error": "password is required", "code": "password_required" }`.
- `confirmation` other than `supprimer`:
  `400 { "error": "Type \"supprimer\" to confirm", "code": "confirmation_required" }`.
- The user is the last administrator (no other admin without a pending deletion):
  `409 { "error": "...", "code": "last_admin" }`. Nothing is counted.
- Account without password: `400 { "error": "This account signs in without a password", "code": "no_password" }`.
- Login per account limit (the sign-in form's, keyed by username and address):
  `429 { "error": "Too many attempts. Try again later.", "code": "rate_limited" }` with `Retry-After`.
- Wrong password: `account_deletion_fail`,
  `403 { "error": "The current password is wrong", "code": "wrong_password" }` (403, not 401: the
  frontend would sign out on 401). A recent sign-in does **not** stand in for the password here.
- Two-factor on and no `code`: `400 { "error": "Code required", "code": "code_required" }`.
- Second factor budget (the sign-in's, keyed by user id, 5 per 15 minutes):
  `429 { "error": "Too many attempts. Try again later.", "code": "rate_limited" }` with `Retry-After`.
- Wrong code: `account_deletion_fail`, `403 { "error": "Invalid code", "code": "wrong_code" }`.
- Two-factor on but its secret cannot be read (wrong `ENCRYPTION_KEY`): `500`; nothing is scheduled.

Then the deletion is stored for now + 7 days, unless one is already pending: that date is kept (a second
request never moves it). `account_deletion_scheduled` event, and, when the user has a recovery email and
the system email is configured, a notice is mailed there (a failure to send is logged, never answered).

`200 { "scheduledFor": string }`.

## auth.cancelDeletion

`DELETE /api/auth/account/deletion`. Auth: session.

Removes the pending deletion; `account_deletion_cancelled` event when there was one. Nothing pending
answers the same. `200 { "ok": true }`.

## auth.pushVapidKey

`GET /api/auth/push/vapid-key`. Auth: session.

`200 { "publicKey": string }` when `VAPID_PUBLIC_KEY` (and the private key) are configured, else
`503 "Push notifications are not configured on this server."`.

Source: `backend/src/routes/auth.js:1338-1345`

## auth.pushSubscribe

`POST /api/auth/push/subscribe`. Auth: session.

Body: a browser `PushSubscription` JSON: `{ endpoint: string, keys: { p256dh: string, auth: string } }`.
Missing parts: `400 "Invalid push subscription object."`. `endpoint` must parse as a URL
(`400 "Push endpoint is not a valid URL."`), use `https:` (`400 "Push endpoint must use HTTPS."`) and
its host must pass the public host check (no private or reserved address, SSRF guard;
`400 "Push endpoint host is not allowed."`). New: an endpoint over 2048 characters, `p256dh` over 256 or
`auth` over 128 is `400 "Push subscription is too long."`. Upsert on `(user_id, endpoint)`; new: at most 20
subscriptions per user (`MAX_PUSH_SUBSCRIPTIONS`), a new endpoint past it drops the oldest in the same
transaction.
`200 { "ok": true }`; database failure `500 "Failed to save push subscription."`.

A subscription lives as long as the sign-in that registered it, as an app install does (push.md): the device token of
a bearer request, else the cookie session, kept beside it as a hash in `push_subscription_sign_ins` (migration 0104),
never taken from the body. Registering the same endpoint again moves it to the sign-in of that request.

- It ends with the session, whatever ends it: sign-out, `auth.revokeSession`, `auth.revokeOtherSessions`, a password
  change (but for the session that made it), a reset, an admin, the expiry, the deletion of the user. The session store
  deletes it with the session, and each send checks the sign-in again (`PushStore.list`), so a missed cleaning sends
  nothing. A session lives 7 days after its last request: a browser that does not open Plimail for that long stops
  receiving, as it is signed out.
- The web registers the browser again once per page load and per sign-in, when the user turned the notifications on
  there.
- A subscription from before 0104 has no sign-in on record. It goes on for 7 days after the update, only while the user
  has a session, and is deleted as soon as one of the user's sign-ins is ended on purpose, since it may be that one's.
  A browser that opens Plimail in between registers under its session.
- `renew: true` (optional): register only when this user already has this endpoint; the answer then carries
  `renewed: boolean`. For a browser that holds a subscription but no longer knows whose it is.

The check at subscribe time is not the one that counts, since the name can be re-pointed afterwards:
each push (`webPushSender` in `packages/push`) resolves the endpoint again, refuses it when any address is
private or reserved or its port is not 443, and connects to the addresses it checked.
New delivery rules (`packages/push/src/notify.ts`): a send answered 429 or 5xx is retried twice, after 1 s
then 5 s, or after the push service's `Retry-After` when longer (one past 30 s ends the retries). A
subscription answered 404 or 410 (gone, RFC 8030) is deleted, and only then. 400, 403 and 413, or an
endpoint the sender refuses, keep the subscription (they may come from our side: a payload too big, a
misconfigured VAPID key would otherwise erase every subscription) and are logged once per subscription,
status and process.

Source: `backend/src/routes/auth.js:1347-1382`

## auth.pushUnsubscribe

`POST /api/auth/push/unsubscribe`. Auth: session.

Body: `{ endpoint: string }` (`400 "endpoint required."`). Deletes that subscription of the user.
`200 { "ok": true }`; failure `500 "Failed to remove push subscription."`.

Source: `backend/src/routes/auth.js:1384-1401`

## totp.setup

`GET /api/totp/setup`. Auth: session (`requireAuth`).

Generates a secret as [auth.enrollmentSetup](#authenrollmentsetup), keeps it in the session for
10 minutes, `200 { "secret": string, "qrCode": string }`.

New: with a device token (native app) the pending secret could not be kept, since a device session is
never stored: `400 { "error": "Set up two-step sign-in from the web app; it cannot be set up from a
device.", "code": "device_session" }`, checked first (also on [totp.enable](#totpenable)).

New: at most 10 per 15 minutes per user (in memory; each call rewrites the session, the old backend
had no limit): `429 "Too many attempts. Try again later."` with `Retry-After`.

New: while two-factor is on, `409 { "error": "Two-factor authentication is already on. Turn it off first to use
another authenticator.", "code": "totp_on" }`, here and on [totp.enable](#totpenable). An authenticator is replaced by
turning it off first ([totp.disable](#totpdisable): the password and a code, or a recovery code).

Source: `backend/src/routes/totp.js:38-52`

## totp.enable

`POST /api/totp/enable`. Auth: session. Rate limit: TOTP settings (`429 "Too many attempts. Try again later."`).

Body: `{ code: string, password?: string }`.

- With a device token: `400 ... "code": "device_session"`, first, as [totp.setup](#totpsetup).
- `400 "Code required"`; no pending secret: `400 "No pending setup found. Start over."`;
  expired: `400 "Setup session expired. Start over."`.
- Wrong code: `400 "Invalid code, check your device clock and try again."`.
- Two-factor already on: `409 totp_on`, checked again under a lock on the user when it is stored.
- `password`, the current one, checked as [auth.changePassword](#authchangepassword) checks it (same answers). It may be
  left out after a [confirmation](#passkeysconfirmverify) of the last five minutes in this session. Neither:
  `403 { error, code: "reauth_required" }`. A recent sign-in does not stand in for it: the codes of this authenticator
  confirm sensitive actions afterwards.

Stores the encrypted secret, `totp_enabled = true`, clears the pending secret. New: replaces the user's
[recovery codes](#totprecoverycodes) in the same transaction (an earlier set belongs to an earlier secret
and would not match anyway) and returns the new ones, shown this once:
`200 { "ok": true, "recoveryCodes": string[] }`.

Source: `backend/src/routes/totp.js:54-80`

## totp.cancel

`POST /api/totp/cancel`. Auth: session. Clears the pending secret. `200 { "ok": true }`.

Source: `backend/src/routes/totp.js:82-87`

## totp.disable

`POST /api/totp/disable`. Auth: session. Rate limit: TOTP settings.

Body: `{ password: string, code: string }`. New: `code` is a current authenticator code or an unused
recovery code (used up by this call).

- `400 "Password required"`; user gone: `401 "User not found"`.
- No password on the account:
  `400 "Your account uses SSO login and has no password. Contact an administrator to disable 2FA."`.
- Wrong password: `403 "Incorrect password"`.
- TOTP on and no code: `400 "Code required"`; wrong code: `403 "Invalid code"`.

Clears the secret, `totp_enabled = false`, and deletes the user's API tokens confirmed with TOTP
(V1.1 table, harmless when empty) and, new, all the user's [recovery codes](#totprecoverycodes), in one
transaction. `200 { "ok": true }`.

Source: `backend/src/routes/totp.js:89-114`

## totp.recoveryCodesStatus

`GET /api/totp/recovery-codes`. Auth: session. New route.

`200 { "remaining": number, "used": number, "generatedAt": string | null }`: the user's codes made for
the current TOTP secret, unused and used, and when the set was made (ISO 8601). TOTP off, an unreadable
secret, or no set: `{ "remaining": 0, "used": 0, "generatedAt": null }`. Codes themselves are never
shown again.

Source: new.

## totp.recoveryCodes

`POST /api/totp/recovery-codes`. Auth: session. New (the old backend has no recovery codes). Opt-in: a
user with TOTP on generates a set when they want one; nothing generates codes on its own.

Body: `{ password?: string }`. Rate limit: TOTP settings (5 per 15 min per user, counted first):
`429 "Too many attempts. Try again later."` with `Retry-After`.

1. User gone: `401 "User not found"`.
2. Re-authentication, the rule of [auth.updateRecoveryEmail](#authupdaterecoveryemail) with the field
   `password`: without it (absent, null or empty), a sign-in or a checked password of the last 10
   minutes in this session passes, else `403 { "error": "Enter your current password to generate
   recovery codes.", "code": "reauth_required" }` (account without password: `"Sign out and sign in
   again, then generate recovery codes within 10 minutes."`). With it: not a string or over 1024
   characters `400 "password is required"`, account without password `400 { error, code: "no_password" }`,
   login per account limit `429 { error, code: "rate_limited" }`, wrong `403 { "error": "The current
   password is wrong", "code": "wrong_password" }`. A right one counts as a fresh re-authentication.
3. In one transaction, the user row locked (two requests at once leave one set): TOTP off or its secret
   unreadable: `400 { "error": "Turn on two-factor authentication first.", "code": "totp_disabled" }`.
   Else **every** code of the user is deleted (used or not: a new set voids the old one) and 10 new ones
   are inserted.
4. Event `recovery_codes_generated`. `200 { "codes": string[] }`: 10 codes, each `xxxxx-xxxxx`.

Codes. 10 characters drawn uniformly (`crypto.randomInt`) from 31 symbols that do not read alike,
`23456789abcdefghjkmnpqrstuvwxyz` (no `0`, `1`, `i`, `l`, `o`): about 49.5 bits each. Shown with a
hyphen after the fifth character; at sign-in, spaces and hyphens are dropped and case is ignored. They
are returned **once**: only `code_hash` is stored, an HMAC-SHA256 of `code:<user id>:<code>` under the
instance recovery key. Not bcrypt: the key is stored only encrypted, so a dump alone gives nothing to
guess against; whoever also holds `ENCRYPTION_KEY` can decrypt `users.totp_secret`, which is worth more
than the codes; and a keyed hash lets a sign-in find the code with one indexed lookup instead of up to
ten bcrypt comparisons.

Instance recovery key. 32 random bytes, made by the first generation on the instance (`INSERT ... ON
CONFLICT DO NOTHING`, then read back, so two first generations at once share one key) and stored as
`enc:v1` under `ENCRYPTION_KEY` in `instance_keys` (row `name = 'totp_recovery_codes'`). The clear text is
`totp-recovery-key:v1:` followed by the key in 64 hexadecimal characters: `enc:v1` uses one key for every
column, so the prefix binds the value to its purpose, and a ciphertext copied from another column (an IMAP
password chosen by whoever can write to the database) is refused like an undecryptable row. Before any
generation there is no row: status counts 0 and a sign-in with a recovery code is `401 Invalid code`.
It is not derived from `ENCRYPTION_KEY` on purpose: a key rotation re-encrypts `users.totp_secret`, and
it must re-encrypt this row the same way, so TOTP and its recovery codes both keep working after it. A
derived key would change with the rotation and void every code without anyone being told. **The key
rotation tool (#204) must list `instance_keys.value`.** When the row exists but does not decrypt (wrong
`ENCRYPTION_KEY`, damaged row) or its clear text is not exactly that prefix and 64 hexadecimal
characters, it is logged at error level and never replaced (that would void every
code): generation, status and a sign-in with a recovery code answer `500`; TOTP codes still work.

Each row also keeps `secret_hash`, the same keyed hash of the decrypted TOTP secret the set was made for.
A code only counts (sign-in and status) while it matches the user's current secret. This is what makes a
rollback safe: the old backend ignores the table, so after it turns TOTP off and on again the codes stay
in the table, but they never work with the new secret. The new backend also deletes them on
[totp.disable](#totpdisable), [totp.enable](#totpenable), [auth.enrollmentEnable](#authenrollmentenable)
and `admin.disableUserTotp`; a deleted user takes them along (`ON DELETE CASCADE`).

Using a code: see [auth.totpChallenge](#authtotpchallenge). A used code keeps its row with `used_at` set
(that is the `used` count) until the next set replaces it. Password changes and resets leave the codes
as they are (they stand in for the authenticator, not for the password).

Table (migration `0011_totp_recovery_codes`, `apps/api/src/migrations.ts`, additive and idempotent):
`totp_recovery_codes (id UUID PK, user_id UUID NOT NULL -> users ON DELETE CASCADE, code_hash TEXT NOT
NULL, secret_hash TEXT NOT NULL, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
UNIQUE (user_id, code_hash))` and `instance_keys (name TEXT PK, value TEXT NOT NULL, created_at
TIMESTAMPTZ NOT NULL DEFAULT NOW())`. `users` is untouched; the old backend ignores both tables.

Deviations from the shape the new frontend proposed (`{ password }` to `{ codes }`, #49): `password` is
optional when the session signed in or checked its password less than 10 minutes ago; refusals carry a
`code` (`reauth_required`, `wrong_password`, `no_password`, `rate_limited`, `totp_disabled`); codes are
`xxxxx-xxxxx` (ten characters) rather than `xxxx-xxxx`. Added: the status route above, and
`recoveryCodesRemaining` in the answer of a sign-in with a code, so the frontend can warn when few are
left.

Source: new.

## passkeys.status

`GET /api/passkeys/status`. Auth: none.

Derived from `APP_URL` only:

- `200 { "available": true, "rpId": string }` when `APP_URL` parses, its host is a name (not an IP)
  and it is `https:`, or `http:` on `localhost` / `*.localhost`. `rpId` is the hostname.
- Else `200 { "available": false, "reason": "noAppUrl" | "ip" | "insecure" }`.

Allowed origins for the ceremonies: `APP_URL`'s origin, plus `FRONTEND_URL`'s origin when it has the
same hostname (Vite dev server).

Source: `backend/src/routes/passkeys.js:94-99`, `backend/src/services/passkeys.js:14-38`

## passkeys.loginOptions

`POST /api/passkeys/login/options`. Auth: none. Rate limit: passkey options. No body.

- Passkeys unavailable: `409 { "error": "Passkeys are not available at this server address.", "code": "unavailable", "reason": string }`.
- Password sign-in disabled:
  `403 { "error": "Sign-in with a password or a passkey is disabled. Please sign in with your SSO provider.", "code": "passwordLoginOff" }`.

Generates WebAuthn authentication options for a discoverable credential (no `allowCredentials`),
`userVerification: "required"`, timeout 5 min, keeps the challenge in the session (purpose `login`).
`200 { "options": PublicKeyCredentialRequestOptionsJSON }` (from `@simplewebauthn/server`).

Source: `backend/src/routes/passkeys.js:103-113`

## passkeys.loginVerify

`POST /api/passkeys/login/verify`. Auth: none. Rate limit: sign-in budget.

Body: `{ response: AuthenticationResponseJSON }`.

The session challenge is taken (removed) first, whatever happens next, and can be used once: two
concurrent requests with the same challenge, only one passes (the old backend used a Redis `SET NX`;
the new one needs an equivalent one-time guard).

- Unavailable: `409` as above. Password sign-in disabled: `403` as above.
- `response` missing, not an object, or without a non-empty string `id`: `400 "Passkey response required"`.
- No valid challenge (absent, other purpose, expired, already used):
  `400 { "error": "This request has expired or was already used. Try again.", "code": "challenge" }`.
- Unknown credential, user gone, user handle not matching the user, verification failure, or the
  signature counter did not go up (an authenticator that keeps no counter always sends 0, accepted):
  `login_fail`, `401 "This passkey could not sign you in."`.

Success: update `counter`, `backed_up`, `last_used_at` (only if the counter moved forward, checked in
the `UPDATE`), hand back rate limit hits, regenerate the session, full sign-in, `login_success`.
No second factor is asked, even when `mfa_enforcement` is `required`.
`200 { "user": AuthUser }`.

Source: `backend/src/routes/passkeys.js:115-184`

## passkeys.confirmOptions

`POST /api/passkeys/confirm/options`. Auth: session. No body. New: « confirm it is you » with a passkey, in place of
the password or the two-factor code.

- With a device token: `400 device_session`. Unavailable: `409` as [passkeys.loginOptions](#passkeysloginoptions).
  Password sign-in disabled: `403` as above. No passkey: `409 { error, code: "noPasskey" }`; none older than one
  hour: `409 means_too_new`.
- At most as many per user as the sign-in options per address: `429`.

`200 { "options": PublicKeyCredentialRequestOptionsJSON }`: only the user's own passkeys, user verification required.
The challenge is kept in the session for 5 minutes, for this user and this purpose.

## passkeys.confirmVerify

`POST /api/passkeys/confirm/verify`. Auth: session. Rate limit: sign-in budget. Body:
`{ response: AuthenticationResponseJSON }`.

Checked as [passkeys.loginVerify](#passkeysloginverify) (single-use challenge, user verification, counter), with a
passkey of the signed-in user only. Refused: `400 { "error": "The passkey could not be verified.", "code": "rejected" }`
and `login_fail` (never `401`: the web app signs out on one). `400 challenge` as at sign-in. A passkey
added less than one hour ago: `400 means_too_new`.

`200 { "confirmedUntil": string }`: this session holds the confirmation of
[admin.backupReauth](admin.md#adminbackupreauth) for five minutes, whoever the user is.

## passkeys.list

`GET /api/passkeys`. Auth: session.

`200 { "passkeys": Passkey[] }`, ordered by `created_at`. `Passkey` =
`{ id: uuid, name: string, createdAt: ISO string, lastUsedAt: ISO string | null, backedUp: boolean }`.

Source: `backend/src/routes/passkeys.js:188-194`, `backend/src/services/passkeys.js:71-78`

## passkeys.registrationOptions

`POST /api/passkeys/registration/options`. Auth: session.

Body: `{ password: string }` (the account password again). Checks, in order:

- New, first: with a device token (native app), `400 { "error": "Add passkeys from the web app; they cannot be
  added from a device.", "code": "device_session" }`: the challenge lives in the session, and a device
  session is never stored. Same answer, first, from [passkeys.registrationVerify](#passkeysregistrationverify).
- Unavailable: `409 ... "code": "unavailable"`.
- User gone: `404 "User not found"`.
- Password sign-in disabled: `403 ... "code": "passwordLoginOff"`.
- No password on the account:
  `403 { "error": "Your account has no password to confirm with. Passkeys need one.", "code": "noPassword" }`.
- Sign-in budget reached: `429 { "error": "Too many attempts. Try again later.", "reauth": "password" }` with `Retry-After`.
- Missing or wrong password: `400 { "error": "Incorrect password", "reauth": "password" }`
  (wrong logs `login_fail`).
- 20 passkeys already: `409 { "error": "At most 20 passkeys per account.", "code": "tooMany" }`.

Options: rp name `Plimail`, rp id, user name = username, user id = the 16 bytes of the user uuid,
display name = `display_name` or username, attestation `none`, `residentKey: "required"`,
`userVerification: "required"`, existing credentials excluded, timeout 5 min. Challenge kept with
purpose `register` and the user id. `200 { "options": PublicKeyCredentialCreationOptionsJSON }`.
The contract types `options` (here and in `passkeys.loginOptions`) and the `response` bodies of the verify
routes as loose objects: a client that parses with the contract keeps `rp`, `user`, `pubKeyCredParams`,
`rawId` and the rest, which the browser and the server need.

Source: `backend/src/routes/passkeys.js:196-243`, `backend/src/services/apiTokenReauth.js:123-136`

## passkeys.registrationVerify

`POST /api/passkeys/registration/verify`. Auth: session.

Body: `{ response: RegistrationResponseJSON, name?: string }`.

- With a device token: `400 ... "code": "device_session"`. Unavailable `409`.
  `response` missing or not an object: `400 "Passkey response required"`.
- The session was ended meanwhile (reset, administrator): `401`, nothing is added.
- Challenge invalid (also when made for another user): `400 ... "code": "challenge"`.
- Verification fails: `400 { "error": "The passkey could not be verified.", "code": "rejected" }`.
- Already added, or the limit reached meanwhile:
  `409 { "error": "This passkey is already added, or the account has as many as it can.", "code": "notAdded" }`.

Name: control characters replaced by spaces, whitespace collapsed, trimmed, at most 64 characters;
empty gives `Passkey`. Stores credential id, public key, counter, transports, device type, backed up,
aaguid. `passkey_added`. `201 { "passkey": Passkey }`.

Source: `backend/src/routes/passkeys.js:245-282`, `backend/src/services/passkeys.js:44-49`

## passkeys.rename

`PATCH /api/passkeys/:id`. Auth: session.

Body: `{ name: string }`. `:id` not a uuid, or not the user's: `404 "Passkey not found"`. Name empty
after cleaning: `400 "Name required"`. `200 { "passkey": Passkey }`. No password needed.

Source: `backend/src/routes/passkeys.js:284-294`

## passkeys.remove

`DELETE /api/passkeys/:id`. Auth: session.

Body: `{ password: string }`. `:id` not a uuid: `404 "Passkey not found"`. Then the same password
confirmation as [passkeys.registrationOptions](#passkeysregistrationoptions) (without the
availability check). Not the user's: `404 "Passkey not found"`. `passkey_removed`.
`200 { "ok": true }`.

Source: `backend/src/routes/passkeys.js:296-304`

## oidc.providers

`GET /api/auth/oidc/providers`. Auth: none. **V1.1-empty**.

V1: `200 { "providers": [] }`. With OIDC (V1.1): enabled providers `{ id, name, slug }` by name.

Source: `backend/src/routes/oidc.js:234-244`

## oidc.identities

`GET /api/auth/oidc/identities`. Auth: session. **V1.1-empty**.

V1: `200 { "identities": [] }`. The frontend reads `reauth` and `oidc` with `?? null`, so leaving them
out is safe. With OIDC (V1.1): `{ identities: [{ id, issuer, email, created_at, last_used_at,
provider_name, provider_slug }], reauth: "password" | "totp" | "totpSetup" | "oidc", oidc?: { providers, confirmedUntil } }`.

Source: `backend/src/routes/oidc.js:246-271`, `frontend/src/components/AdminPanel.jsx:7905-7914`

## oidc.linkConfirm

`POST /api/auth/oidc/link-confirm`. Auth: session. **V1.1-empty**.

The frontend only calls it after the user picks a provider, which V1 never lists. V1:
`400 { "error": "Single sign-on is not available on this server." }`.

Source: `backend/src/routes/oidc.js:273-289`

## oidc.unlinkIdentity

`DELETE /api/auth/oidc/identities/:id`. Auth: session. **V1.1-empty**.

V1: `404 "Identity not found"` (there is none to unlink).

Source: `backend/src/routes/oidc.js:291-310`

## QR sign-in

New (request of the web and iOS clients on #49, 2026-12-03): sign a new device in without typing a username,
a password and a second factor, by scanning a QR code with a device that is already signed in. Two flows:

- **A. Pair a phone from a signed-in browser.** The browser shows a QR holding the server URL and a one-time
  pairing code. The native app scans it, the browser confirms, and the app receives a
  [device token](#device-tokens) (the long-lived, revocable bearer credential of `auth.deviceLogin`).
- **B. Sign a browser in from a signed-in phone** (as Discord does). The sign-in page shows a QR holding
  only a request id. The browser keeps a secret that is not in the QR and waits. The app scans the QR,
  shows who is asking (browser, system, address, approximate place, time) and the user approves or denies.
  The browser that holds the secret then gets a normal session cookie.

Both flows are a known phishing vector, so every rule below is part of the contract, not an option.

### Threat model

| Threat                                                                                                                                                       | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone photographs or screenshots the QR (shoulder surfing, screen sharing, a screenshot sent around)                                                       | The QR alone completes nothing. A: the code is single use, lives 60 s, and the browser that showed it must confirm the device by name, platform and address before any token exists; a code scanned twice is cancelled for both scanners. B: completing needs the `codeVerifier` the browser kept (PKCE-like, RFC 7636 S256): a third party holding the id cannot obtain the session even after the user approves.                                                                                                                                                                                                                                                                                                                                                                                                    |
| Guessing a code or an id                                                                                                                                     | 256 random bits each (43 base64url characters); unknown values count against the address's sign-in budget.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Brute-forcing a verifier                                                                                                                                     | The verifier also has 256 bits; each request accepts 5 wrong verifiers and is then cancelled; each wrong one also counts against the sign-in budget.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Replay                                                                                                                                                       | Codes and ids are single use: a completed or cancelled request is deleted; the token or session is issued once, by an atomic state change, and a second completion finds nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Real-time relay (the "Discord QR" attack: an attacker opens the real sign-in page and shows its QR on a phishing site to the victim, who scans and approves) | This cannot be stopped by binding alone, since the attacker's browser holds the verifier. The defences are on the approval screen: it shows the requesting address, approximate place, browser and system, says whether the request comes from the same network as the phone, and states that Plimail never asks to scan a code that someone sent you. Approval is never automatic and needs an explicit tap (and the lock PIN when the user has one). Every approval is logged and notified, and the session it creates is listed in `auth.sessions` and revocable at once. That session is **not** a fresh re-authentication: changing the recovery email, generating recovery codes or anything else behind `reauth_required` still asks for the password, so one mistaken tap does not become a lasting takeover. |
| A request approved by the wrong account                                                                                                                      | B: the first signed-in user who scans a request owns it; any other user (or another session of the same user) gets `404` on it. The browser receives a session of the approving user only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| A stolen, unlocked phone approving sign-ins                                                                                                                  | The app gates its approval screen behind its own lock. Server side, when the user has a lock PIN, approval needs it (shared failure budget with [auth.unlock](#authunlock)); a locked browser session cannot approve (423).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| A second factor stepped around                                                                                                                               | See [Second factor and policy](#second-factor-and-policy).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| A QR of another server (a lookalike instance)                                                                                                                | The QR carries the server origin. The app refuses a flow B QR whose origin is not the server it is signed in to, and shows the origin of a flow A QR before pairing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Login swap (another user of the instance sees the QR, scans it first and approves, signing the victim's browser into the attacker's account)                 | The browser receives the approving user in the `approved` answer and the web shows "Signed in as <username>" prominently, with a "Not you? Sign out" action, before showing any mail.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| A stolen browser session minting a long-lived device token (flow A)                                                                                          | [auth.qrPairCreate](#authqrpaircreate) asks for the current password unless the session signed in with a credential in the last 10 minutes (`requireReauth`, `403 reauth_required`), as the recovery email change does. A QR-created session never counts as such a sign-in.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Attacker-chosen text on the approval screen (`deviceName`, `User-Agent`)                                                                                     | The server drops Unicode format characters (`\p{Cf}`: bidi overrides and isolates, zero-width characters, BOM) and turns control characters (C0, DEL, C1) into spaces in both before storing them. Clients show the parsed `browser` and `os` and the address as the main lines; the raw `userAgent` at most in a collapsed details area labelled "reported by the requesting device".                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Memory exhaustion by creating requests                                                                                                                       | Per-address (IPv6 per /48) and per-user creation limits, and at most 10 000 open requests per flow (`503` beyond), so unauthenticated flow B requests cannot block pairing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### Storage and lifetimes

Requests live in memory in the API process (as the rate limits, open question 2: one API process), behind a
small interface (`apps/api/src/auth/qrStore.ts`) so a Postgres table can replace it. A restart cancels the
open requests; the user scans again. Codes, ids and verifiers are kept only as SHA-256. No migration.

| Flow | Value           | Format                                                                              | Lifetime                                                                                                       |
| ---- | --------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| A    | pairing `code`  | 43 base64url characters (32 random bytes)                                           | 60 s to be claimed; once claimed the pairing lives 120 s from the claim, for the confirmation and the exchange |
| A    | pairing `id`    | 43 base64url characters, a different random value                                   | as the pairing; never in the QR                                                                                |
| B    | request `id`    | 43 base64url characters (32 random bytes)                                           | 120 s from creation; after an approval, 30 s more for the browser to complete                                  |
| A, B | `codeVerifier`  | 43 to 128 characters of `[A-Za-z0-9._~-]` (RFC 7636)                                | kept by the client that created the challenge (the phone for A, the browser for B)                             |
| A, B | `codeChallenge` | base64url of SHA-256 of the verifier, 43 characters (S256 only, `plain` is refused) | sent once, at claim (A) or creation (B)                                                                        |

The browser of flow B keeps its verifier in memory (or `sessionStorage` for a reload), never in a URL or in
`localStorage`. A finished request (completed, denied, cancelled, expired) answers `404` to every route
30 s after it ended, then it is forgotten.

### QR payloads

The QR content is a URL on the server's own origin (`APP_URL`), with the secret part in the fragment so that a
phone camera that opens it in a browser never sends it to the server:

- A: `<APP_URL>/qr#pair=<code>`
- B: `<APP_URL>/qr#login=<id>`

The API returns the exact string as `qrPayload`; clients render it as is. The web route `/qr` only tells the
visitor to scan the code with the Plimail app. Without `APP_URL` the origin of the request is used.

### Approval screen data

Shown by the phone (B) and by the browser (A), as `QrRequester`:

| Field         | Type                                                          | Meaning                                                                                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ip`          | string or `null`                                              | the client address of the requesting device ([client address](#rate-limits) rules)                                                                                                                                                                    |
| `location`    | `{ city: string or null, country: string or null }` or `null` | approximate place of `ip`. `null` while the server has no IP location database (V1, see open question 8) and for private addresses                                                                                                                    |
| `browser`     | string or `null`                                              | e.g. `Firefox 140`, read from the `User-Agent` (no dependency, a short list of known names)                                                                                                                                                           |
| `os`          | string or `null`                                              | e.g. `Windows`, `macOS`, `Linux`, `Android`, `iOS`                                                                                                                                                                                                    |
| `userAgent`   | string or `null`                                              | the `User-Agent` as reported by the requesting device, 512 characters at most, format and control characters removed: never the main line                                                                                                             |
| `sameNetwork` | boolean                                                       | a hint only: the requester's address equals the approver's (IPv6 on its /64) and is not private, loopback or link-local (behind a wrong `TRUST_PROXY_HOPS` every client shares the proxy's private address). `false` deserves a warning on the screen |

Required wording on the approval screen (both apps and the web): the address and place in large text, the
time of the request, the account being signed in to, and the line "Only approve if you are signing in
yourself, on a device in front of you. Plimail never asks you to scan a code someone sent you." The
**Deny** button is the default; nothing is approved without a tap. The parsed `browser` and `os` (or the device
name and platform for A) and the address are the main lines; the raw `userAgent` is shown, if at all, in a
collapsed details area labelled "reported by the requesting device", never as verified information.

### Second factor and policy

- B: the browser gets a fully signed-in session (no second factor asked) because the approval comes from a
  session that completed every factor its sign-in required, and the approval needs the lock PIN when the user
  has one. When `mfa_enforcement = 'required'` and the approving account has no second factor at all (TOTP
  off, no passkey, no recovery email: a session signed in before the policy changed),
  [auth.qrLoginApprove](#authqrloginapprove) answers `403 { "code": "mfa_required" }`: the user must set a
  second factor up first.
- A: the same rule applies to [auth.qrPairCreate](#authqrpaircreate) and again to
  [auth.qrPairApprove](#authqrpairapprove) (a policy change in between counts). A device token outlives the
  session that created it, so `auth.qrPairCreate` also needs a recent re-authentication: `currentPassword` in
  the body, or a sign-in with a credential in the last 10 minutes (as
  [auth.updateRecoveryEmail](#authupdaterecoveryemail)).
- Re-authentication: a browser signed in by B does not get `reauthAt` (nobody typed a credential in it), so
  every `requireReauth` change asks it for the password, and it cannot pair a device without it either.
- `internal_auth_disabled` does not turn QR sign-in off: it is not a password sign-in (SSO is V1.1).
- Trusted devices (`mf_td`) are neither read nor set by these flows.

### Screen lock and device tokens

- A locked session gets `423` on every route here (the [screen lock gate](#request-chain)); none of these
  routes is on its allow list.
- Device sessions cannot be locked on the server (the app locks itself), which is why approval asks for the
  lock PIN when the user has one.
- B ends in [completeSignIn](#session) like `auth.login`: the session id is regenerated. With a bearer token, it is a cookie sign-in step (`400 bearer_not_allowed`).
- The routes with `Auth: none` here need `X-Requested-With` like any mutating route (native apps send
  `X-Requested-With: PlimailApp`).

### Events and notification

`auth_events` rows (fire and forget, as everywhere):

| Event               | When                                                           | `user_id`, `username` | `actor_username` | `ip`         | `success` |
| ------------------- | -------------------------------------------------------------- | --------------------- | ---------------- | ------------ | --------- |
| `qr_pair_claimed`   | a phone claims a pairing code                                  | the user              | null             | phone        | true      |
| `qr_pair_contested` | a code is claimed a second time (the pairing is cancelled)     | the user              | null             | second phone | false     |
| `qr_pair_approved`  | the browser confirms                                           | the user              | null             | browser      | true      |
| `qr_pair_denied`    | the browser denies or cancels                                  | the user              | null             | browser      | false     |
| `device_login`      | the phone receives its token (same type as `auth.deviceLogin`) | the user              | null             | phone        | true      |
| `qr_login_scanned`  | a signed-in device scans a flow B request                      | the user              | null             | approver     | true      |
| `qr_login_approved` | the approver approves                                          | the user              | null             | approver     | true      |
| `qr_login_denied`   | the approver denies                                            | the user              | null             | approver     | false     |
| `qr_login_success`  | the browser completes and gets its session                     | the user              | null             | browser      | true      |
| `qr_verifier_fail`  | a wrong `codeVerifier` (A or B)                                | the user, when known  | null             | caller       | false     |

When a flow completes, the user gets a server notification (`notifications.list`, kind `new_sign_in`,
announced on `/ws` as `notification`): title "New sign-in from a QR code", detail
"<browser> on <os> from <ip> (<place>)" for B, "<device name> (<platform>) from <ip>" for A. The
web client must accept the new kind before the backend sends it (its own `NotificationKind` enum).

Flow A also announces each change of a pairing to the user's sockets as
`{ "type": "qr_pairing", "id": <pairing id>, "status": <status> }` (see `specs/ws.md`), so the browser that
shows the QR needs no polling (the long-poll of [auth.qrPairStatus](#authqrpairstatus) is the fallback).

### Revocation

- A device paired by A is a normal device: listed by [auth.listDevices](#authlistdevices), revoked by
  [auth.revokeDevice](#authrevokedevice), ended by any epoch bump.
- A browser signed in by B is a normal session: listed by [auth.sessions](#authsessions), ended by
  [auth.revokeSession](#authrevokesession) or `auth.revokeOtherSessions`.
- Pending requests: the user denies them; logging out the session that created a pairing (A) or that
  scanned a request (B), or ending it from another one, cancels it, approved or not; an epoch bump (password change, reset, admin) between approval and
  completion makes the completion fail (`404`): the token or session is never issued under an old epoch.

### Rate limits

| Name                     | Key                         | Limit                                                                 | Used by                                                                                                                                |
| ------------------------ | --------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| pairing creation         | user id                     | 10 per 15 min                                                         | `auth.qrPairCreate`                                                                                                                    |
| sign-in budget           | client address              | as [Rate limits](#rate-limits)                                        | `auth.qrPairClaim` (unknown code), wrong verifiers of `auth.qrPairExchange` and `auth.qrLoginPoll`; a success hands its hit back       |
| verifier failures        | request                     | 5, then the request is cancelled                                      | `auth.qrPairExchange`, `auth.qrLoginPoll`                                                                                              |
| sign-in request creation | client address (IPv6 /48)   | 30 per 15 min                                                         | `auth.qrLoginCreate` (a sign-in page left open makes 8 in 15 min)                                                                      |
| scans                    | user id                     | 20 per 15 min                                                         | `auth.qrLoginScan`                                                                                                                     |
| PIN failures             | user id (`unlock:<userId>`) | 5 per 15 min, shared with `auth.unlock`; the 5th cancels the request  | `auth.qrLoginApprove`                                                                                                                  |
| open sign-in requests    | client address (IPv6 /48)   | 10 open (or ended less than 30 s ago), `429` with `Retry-After: 150`  | `auth.qrLoginCreate`                                                                                                                   |
| open requests            | each flow, whole server     | 50 000 per flow                                                       | `auth.qrPairCreate`, `auth.qrLoginCreate`: `503 { "error": "Too many pending QR sign-ins, try again in a minute", "code": "qr_busy" }` |
| waiting long-polls       | request                     | 1 (a new one answers the previous one with the current state at once) | `auth.qrPairStatus`, `auth.qrPairExchange`, `auth.qrLoginPoll`                                                                         |

A limited request answers `429` with `Retry-After`, `{ "error": "Too many attempts. Please try again later." }`.

### Long-poll

`wait` is a whole number of seconds from 0 to 25 (default 0, anything else `400 "wait must be 0 to 25"`).
The answer comes as soon as the state differs from the one the caller last saw (`after` for
`auth.qrPairStatus`, `waiting` or `scanned` for the others), or when `wait` runs out, with the state at that
time. Clients poll again at once on a waiting answer. The flow B browser cannot use `/ws` (it has no session
yet), so long-poll is its only channel.

## auth.qrPairCreate

`POST /api/auth/qr/pairings`. Auth: session (browser cookie or device token). Body `{ "currentPassword"?:
string }`. Flow A, step 1.

Creates a pairing for the session user and cancels any open pairing this session created before (one per
session). Checks, in order: pairing creation limit `429`; re-authentication as
[requireReauth](#authupdaterecoveryemail): without `currentPassword` and without a sign-in with a credential
in the last 10 minutes `403 { "error": "Enter your current password to pair a device.", "code":
"reauth_required" }`, a malformed one `400 "currentPassword is required"`, a wrong one `403 { "code":
"wrong_password" }` (per-account login limit, `429`), an account without password `400 no_password`;
[policy](#second-factor-and-policy)
`403 { "error": "Set up two-factor authentication before pairing a device", "code": "mfa_required" }`;
open requests `503 qr_busy`; device cap of `auth.deviceLogin` (50 active devices)
`409 { "error": "Too many devices are signed in. Sign one out in Settings > Security.", "code": "too_many_devices" }`.

`200 { "id": string, "code": string, "qrPayload": string, "expiresAt": ISO, "expiresIn": 60 }`. The web shows
`qrPayload` as a QR and counts down `expiresIn`; it offers a new code when it runs out. `id` is for the
status, approve and deny routes; `code` is only for the QR.

Source: new.

## auth.qrPairStatus

`GET /api/auth/qr/pairings/:id?wait=<0-25>&after=<status>`. Auth: session. Flow A, the browser waiting.

Only the session that created the pairing sees it (INV-24): another session, another user, an unknown or a
forgotten id: `404 "Pairing not found"`. `after`, when given, is one of the statuses below, else `400`.

`200 QrPairing`:

```json
{
  "id": "…",
  "status": "waiting" | "claimed" | "approved" | "completed" | "denied" | "expired",
  "reason": null | "denied" | "contested" | "too_many_attempts" | "replaced" | "signed_out",
  "createdAt": "ISO",
  "expiresAt": "ISO",
  "device": null | { "name": string, "platform": "android" | "ios" | "other", "claimedAt": "ISO", "requester": QrRequester }
}
```

- `waiting`: shown, not scanned yet. `claimed`: a phone scanned it; `device` says which, the browser now
  shows the confirmation (name, platform, address, place, `sameNetwork`, time) with Approve and Deny.
- `approved`: confirmed, the phone has not fetched its token yet. `completed`: the phone holds its token;
  the web shows "<device name> connected" and reloads `auth.listDevices`.
- `denied` with `reason`: `denied` (by the user), `contested` (scanned by two phones, cancelled: the web
  says the code may have been seen by someone else), `too_many_attempts` (wrong verifiers), `replaced` (a
  newer pairing of this session), `signed_out`.
- `expired`: not claimed in 60 s, or not finished within 120 s of the claim.

Source: new.

## auth.qrPairClaim

`POST /api/auth/qr/pairings/claim`. Auth: none. Flow A, step 2 (the phone, not signed in).

Body `{ "code": string, "codeChallenge": string, "codeChallengeMethod"?: "S256", "deviceName": string,
"platform": "android" | "ios" | "other" }`. The app makes a fresh verifier for each scan.

Order: sign-in budget `429`; `code` not 43 base64url characters, `codeChallenge` not 43 base64url
characters, `codeChallengeMethod` other than `S256`: `400`; `deviceName` and `platform` as
`auth.deviceLogin` (`400 "deviceName is required (1 to 100 characters)"`, counted after format characters
are dropped and control characters blanked,
`400 "platform must be one of android, ios, other"`); unknown, expired or finished code:
`404 { "error": "Pairing code not found or expired", "code": "expired" }` (the budget hit is kept);
a code already claimed: the pairing is cancelled (`reason: contested`, `qr_pair_contested` logged, the
browser told) and this caller gets the same `404`. Otherwise the pairing becomes `claimed` with the device's
name, platform, address and `User-Agent`, `qr_pair_claimed` is logged, the budget hit is handed back.

`200 { "id": string, "status": "claimed", "expiresAt": ISO, "expiresIn": number }`. The app then shows
"Confirm on your computer" and calls [auth.qrPairExchange](#authqrpairexchange). The answer says nothing
about the account (the holder of a photographed code learns nothing).

Source: new.

## auth.qrPairApprove

`POST /api/auth/qr/pairings/:id/approve`. Auth: session. No body. Flow A, step 3 (the browser).

Only the session that created the pairing (INV-24, `404 "Pairing not found"` otherwise). Not `claimed`:
`409 { "error": "Nothing to approve", "code": "not_claimed" }` (still `waiting`, or already decided);
expired: `404`; [policy](#second-factor-and-policy) again `403 mfa_required`. Otherwise the pairing becomes `approved` with the session's epoch (the token will be issued
under it), `qr_pair_approved` is logged, `qr_pairing` is sent. `200 { "ok": true }`.

Source: new.

## auth.qrPairDeny

`POST /api/auth/qr/pairings/:id/deny`. Auth: session. No body. Flow A (the browser): deny a claimed pairing
or cancel a waiting or approved one.

Same lookup as approve. A pairing already `completed`: `409 { "error": "The device is already connected:
revoke it in the device list", "code": "completed" }`. Otherwise `denied` (`reason: denied`),
`qr_pair_denied` logged, `qr_pairing` sent. `200 { "ok": true }`.

Source: new.

## auth.qrPairExchange

`POST /api/auth/qr/pairings/exchange`. Auth: none. Flow A, step 4 (the phone waits for its token).

Body `{ "id": string, "codeVerifier": string, "wait"?: 0-25 }` (`id` from the claim answer).

Order: malformed body `400`; unknown or forgotten id `404 { "error": "Pairing not found or expired",
"code": "expired" }`; verifier whose S256 is not the claimed challenge: `qr_verifier_fail`, a hit on the
sign-in budget, `403 { "error": "Wrong verifier", "code": "wrong_verifier" }`, and the fifth cancels the
pairing (`too_many_attempts`); then by status:

- `claimed`: waits up to `wait` seconds, then `200 { "status": "claimed", "expiresAt": ISO }`.
- `approved`: the device is created as [auth.deviceLogin](#authdevicelogin) does (`device_tokens` row under
  the epoch of the approval, mail connections started), atomically with the pairing becoming `completed`
  (a second exchange finds nothing to issue), `device_login` logged, the `new_sign_in` notification added,
  `qr_pairing` sent, and
  `200 { "status": "completed", "token": string, "expiresAt": string, "device": Device, "user": AuthUser }`,
  the token shown once, `expiresAt` its end under the [lifetimes](#device-tokens) as in
  [auth.deviceLogin](#authdevicelogin) (an admin's device gets the admin lifetimes).
  The approval's epoch is no longer the user's (password changed meanwhile): `404 expired`. 50 devices
  already: `409 too_many_devices`.
- `denied`: `403 { "error": "The pairing was refused on the computer", "code": "denied" }`.
- `expired`, `completed`: `404 expired`.

Source: new.

## auth.qrLoginCreate

`POST /api/auth/qr/logins`. Auth: none (the sign-in page). Flow B, step 1.

Body `{ "codeChallenge": string, "codeChallengeMethod"?: "S256" }`: the browser draws a verifier, keeps it,
and sends its S256. Order: creation limit of the address `429`; malformed challenge or method `400`; open
requests of the address (10) `429`; open requests of the server `503 qr_busy`. The request records the browser's address, `User-Agent` and time (the approval
screen data).

`200 { "id": string, "qrPayload": string, "expiresAt": ISO, "expiresIn": 120 }`. The page shows the QR,
calls [auth.qrLoginPoll](#authqrloginpoll) in a loop, and creates a new request (new verifier) when it expires.

Source: new.

## auth.qrLoginPoll

`POST /api/auth/qr/logins/:id/poll`. Auth: none. Flow B, the browser waiting and completing. A sign-in step.

Body `{ "codeVerifier": string, "wait"?: 0-25 }` (the verifier goes in the body, never in a URL that proxies
log). Order: malformed `400`; unknown or forgotten id `404 { "error": "Sign-in request not found or expired",
"code": "expired" }`; wrong verifier as in [auth.qrPairExchange](#authqrpairexchange) (`403
wrong_verifier`, the fifth cancels); then by status:

- `waiting` (not scanned) or `scanned` (a phone shows the approval screen): waits up to `wait` seconds,
  then `200 { "status": "waiting" | "scanned", "expiresAt": ISO }`. The page shows "Check your phone"
  on `scanned`; it never learns which account scanned.
- `approved`: the request is consumed atomically (single use) and the browser is signed in as the
  approving user, as [completeSignIn](#session) does (new session id, `sessionEpoch` = the approval's epoch,
  `signInIp` and `signInUserAgent` of this browser, mail connections started), except that `reauthAt` is
  not set (see [Second factor and policy](#second-factor-and-policy)). The web shows the `user` it gets as
  "Signed in as <username>" with "Not you? Sign out" (login swap). `qr_login_success` is logged,
  the `new_sign_in` notification added. `200 { "status": "approved", "user": AuthUser }` with `Set-Cookie`.
  The user is gone or the epoch moved since the approval: `404 expired`, nothing signed in.
- `denied`: `403 { "error": "The sign-in was refused on the phone", "code": "denied" }`, then forgotten.
- `expired`: `404 expired`.

Source: new.

## auth.qrLoginScan

`POST /api/auth/qr/logins/:id/scan`. Auth: session (device token or browser cookie). No body. Flow B, step 2.

Scan limit `429`; [policy](#second-factor-and-policy) is checked at approval, not here. The first session
that scans a `waiting` request binds it to itself (its user and session): status `scanned`,
`qr_login_scanned` logged. A request bound to another session (another user, or another device of the same
user), unknown, finished or expired: `404 "Sign-in request not found"` (INV-24; an attacker who scans a
captured QR first only blocks it, the browser then shows a new one). Scanning it again from the same session
answers it again.

`200 QrLoginRequest`:

```json
{
  "id": "…",
  "status": "scanned",
  "createdAt": "ISO",
  "expiresAt": "ISO",
  "requester": QrRequester,
  "pinRequired": boolean
}
```

`pinRequired` is true when the user has a lock PIN: the approval screen asks for it.

Source: new.

## auth.qrLoginApprove

`POST /api/auth/qr/logins/:id/approve`. Auth: session. Body `{ "pin"?: string, "password"?: string }`. Flow B, step 3.

From a browser session of a user without a lock PIN, it takes the password or a sign-in of the last 10 minutes, as
[auth.qrPairCreate](#authqrpaircreate) does (`403 reauth_required`, `wrong_password`): a stolen cookie alone does not
open another session. A device token needs nothing more: the app is behind the lock of its phone.

Only the session that scanned the request (`404 "Sign-in request not found"` otherwise, INV-24). Order:
locked browser session `423` (gate); not `scanned` (already decided): `409 { "error": "Already decided",
"code": "already_decided" }`; policy `403 mfa_required`; when the user has a lock PIN: missing
`403 { "error": "Enter your lock PIN to approve", "code": "pin_required" }`, wrong
`403 { "error": "Incorrect PIN", "code": "wrong_pin" }` (counted with the PINs of
[auth.setLockPin](#authsetlockpin); the fifth, and any beyond, cancels the request and answers `429`). Otherwise the request becomes `approved` with the approving user and the
session's epoch (`sessionEpoch`, or the device's), and 30 s more to complete; `qr_login_approved` is logged.
`200 { "ok": true }`. The approval never signs the approver's own session out or changes it.

Source: new.

## auth.qrLoginDeny

`POST /api/auth/qr/logins/:id/deny`. Auth: session. No body. Flow B.

Same lookup as approve. Not `scanned`: `409 already_decided`. Otherwise `denied`, `qr_login_denied` logged.
`200 { "ok": true }`. The app also offers "This was not me", which denies and opens the session list
([auth.sessions](#authsessions)) so the user can check nothing else got in.

Source: new.

## Open questions

1. **Sessions table.** The `sessions` table above is new (additive). It is created by `apps/api`
   (`migrations.ts`) at startup, not by `core` (to confirm).
2. **Rate limits and one-time guards** (passkey challenge once) were in Redis. The TOTP replay guard is now
   in Postgres (`user_totp_steps`).
   With a single API process, an in-memory store is enough and loses only in-flight counters on
   restart; a Postgres table is needed if the API ever runs as several processes. Decided: in memory
   for V1, behind one small interface (`apps/api/src/auth/limits.ts`).
3. **Existing sessions** are in Redis and are not carried over: everyone signs in once after the
   switch. Acceptable, or import them?
4. **`pgpKeys`** on password change: PGP is V1.1. Accepting and ignoring the field means a user who
   changes their password in V1 keeps keys encrypted for the old password (the unlock prompt
   recovers them with the old password, as the old backend already allows). Alternative: refuse
   `pgpKeys` with 400. Proposal: ignore.
5. **System email** (`system_email_config`) is needed by forgot password, email codes and invites,
   so its admin routes are V1 (see [admin.md](admin.md)).
6. **Security audit, left for a decision** (each would change what the unchanged frontend does):
   - _Re-authentication for sensitive changes._ `auth.updateRecoveryEmail` and `totp.enable` take the
     current password, or a confirmation of the last five minutes; the administrator's routes ask for the
     same confirmation ([admin.backupReauth](admin.md#adminbackupreauth)). A new recovery address is also
     confirmed by a link mailed to it, and the old one is told once it changes. Still open: creating or
     editing a rule with a `forward` action takes no password or code (the rule form sends no password and
     drops the error text).
   - _Unique recovery email in the schema._ Without an index, the write-time check above plus the
     reset that mails nobody on a shared address cover it; a unique index on `lower(recovery_email)`
     (after fixing existing duplicates) is proposed (issue #49).
7. **Requested by the new frontend (#49), not built yet.**
   - _TOTP recovery codes_: built, see [totp.recoveryCodes](#totprecoverycodes). Opt-in (the user
     generates a set; `totp.enable` keeps answering `{ ok }`), used at the TOTP step of the sign-in.
   - _App passwords_ (`/api/app-passwords`). Nothing authenticates with them today; their only possible
     user is the CardDAV server (Basic auth with the account password). Left until a client needs them.
8. **Approximate place of an address** ([QR sign-in](#qr-sign-in)). `location` is `null` in V1: no IP
   location database ships with the server. Proposal: an optional `GEOIP_DB` setting pointing at a
   MaxMind-format city database the admin provides (DB-IP Lite or GeoLite2, both free with attribution),
   read with the `maxmind` package (MIT). Until then the approval screen shows the address and
   `sameNetwork` only.
