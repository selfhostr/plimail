# Personal API tokens

A user makes a token in Settings > Security for a script or a third-party tool, which sends it as
`Authorization: Bearer plm_...` to the few routes its scopes open: read mail, flag it, send it. The old backend
had the same feature (`backend/src/routes/apiTokens.js`, `services/apiTokenAllowlist.js`); this one keeps its
principle (an explicit allowlist, a hash in the table, a re-authentication to make a token) and its table.
Contract: `packages/contract/src/api/api-tokens.ts`. Code: `apps/api/src/auth/apiTokens.ts` (format,
verification, storage), `apps/api/src/auth/apiTokenAllowlist.ts` (the allowlist), `apps/api/src/auth/bearer.ts`
(the request chain), `apps/api/src/routes/apiTokens.ts` (the four routes).

Not to be confused with the native apps' [device tokens](auth.md#device-tokens) (`plmd_...`), which stand in for
a whole session.

## The switch of the instance

Tokens work only while `system_settings.api_tokens_enabled` is `'true'`. It is `'false'` on a new instance
(the migrations seed it) and an admin turns it on with `PATCH /api/admin/settings { "api_tokens_enabled": true }`
([admin.md](admin.md#adminupdatesettings)); the web app has that switch in Administration > Services et clés. Off,
`apiTokens.list` answers `enabled: false`, `apiTokens.create` answers 403 `tokens_off`, and every token answers
401: nothing is deleted, so turning the switch on again brings the tokens back.

## The token

- `plm_` followed by 32 random bytes in base64url (47 characters). The prefix lets secret scanners and the
  request chain recognize it.
- Shown once, in the answer of `apiTokens.create`. Only its SHA-256 (hex) is stored, in `api_tokens.token_hash`
  (unique index). The lookup is by hash; the stored and computed hashes are then compared in constant time.
- Every token expires: 7, 30, 90 or 365 days (`expiresInDays`), no other choice.
- At most 20 per user (`API_TOKEN_MAX`), expired ones included until they are revoked.
- `confirmed_with` records what confirmed it (`password` or `totp`); `oidc` is never written by this version.
- Neither the token nor its hash is ever logged or put in an error. Log lines name the token id.

Storage: the old backend's table `api_tokens` (`id`, `user_id`, `name` (60), `token_hash`, `scopes` jsonb,
`created_at`, `expires_at`, `last_used_at`, `last_used_ip`, `confirmed_with`, `oidc_provider_id`): no
migration. Rows the old backend wrote (`mfat_` tokens, scopes `read`, `organize`, `draft`) are listed with the
scopes this version knows (none) and can be revoked; they never authenticate here. Deleting the user deletes
its tokens (foreign key). A backup does not carry them.

A token ends:

- when its owner revokes it (`apiTokens.revoke`) or it expires;
- with all the user's tokens, on a password change by the user (`auth.changePassword`), a password reset
  (`auth.resetPassword`), an admin password set (`admin.setUserPassword`), an admin's "revoke sessions"
  (`admin.revokeUserSessions`) or an admin turning off the user's two-factor;
- the ones confirmed with two-factor, when the user turns two-factor off (`totp.disable`);
- for as long as the sign-in policy forbids it: with `mfa_enforcement = required`, a token confirmed with a
  password answers 401; with `internal_auth_disabled = true`, every token does. This is checked at each use.

New: the old backend kept the tokens on a password change by the user, so a token an intruder had made kept
working after the victim changed the password. Signing out the other sessions (`auth.revokeOtherSessions`)
still leaves the tokens: they are listed beside them and revoked one by one. The web says so in the confirmation
when the user has a token in force.

## Scopes

| Scope           | Opens                                                                                                                                                                                                 |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mail:read`     | `accounts.list`, `mail.listFolders`, `mail.unreadCounts`, `mail.listMessages`, `mail.getThread`, `mail.getMessage`, `mail.getBody`, `mail.getAttachment`, `mail.getAttachmentScan`, `search.messages` |
| `mail:organize` | `mail.bulkRead`, `mail.bulkStar`: flags only, nothing a token does moves or deletes a message                                                                                                         |
| `mail:send`     | `mailSend.send`, `mailSend.sendStatus`, `mailSend.cancelSend`                                                                                                                                         |

Any valid token, whatever its scopes, may call `apiTokens.self` and `system.version`. Not `system.health`: an
admin's token would read every account's health there; monitors have `HEALTH_TOKEN`.

No team chat route takes a token (specs/api/chat.md), except `chat.webhookIngress`, which any valid token passes
because the token plays no part there: the secret in its URL is the credential, and the token's user is never read.

`mailSend.send` from a token sends only what the request holds: a body with `draft`, `forwardedMessages`,
`forwardedAttachments`, `uploadedAttachments` or `handled` (it sets a flag, which is `mail:organize`) answers `403 { error, code: "token_field_refused" }` (a draft
would be expunged after the send, and attaching another message would read mail without `mail:read`).

## Allowlist

`apps/api/src/auth/apiTokenAllowlist.ts` lists, by contract id, every route a token may call and the scope it
needs. A route that is not listed answers a token
`403 { "error": "This API token cannot be used for this request", "code": "token_not_allowed" }`, and a listed
route whose scope the token lacks `403 { "error": "This API token needs the <scope> scope", "code":
"scope_missing" }`. A route added later is closed to tokens until someone adds it there on purpose. Never on
the list: sign-in, sessions, devices, passkeys, two-factor, password, the token routes themselves, admin, account
or user deletion. `apiTokenAllowlist.test.ts` walks every route of the contract with a token holding every
scope and checks that only the listed ones get past the gate.

The check sits on the route itself (the first guard of every route, `route.ts`), so it is decided on the route
that would answer, not on a pattern of the path. A path that matches no route answers 404 as usual.

## Request chain

Under `/api`, a request whose `Authorization` is `Bearer plm_...` (scheme in any case):

1. With the session cookie too: `400 { error, code: "ambiguous_credentials" }`, as for a device token.
2. More than 30 bad tokens from the address (the IPv6 /64) in 15 minutes: `429 { error, code: "rate_limited" }`
   with `Retry-After`. A good token hands its hit back.
3. Malformed, unknown, expired, switch off, or forbidden by the policy:
   `401 { "error": "Invalid or expired API token", "code": "invalid_token" }` with
   `WWW-Authenticate: Bearer error="invalid_token"`, on every path.
4. More than 300 requests with the token in a minute: `429 { error, code: "rate_limited" }` with `Retry-After`.
5. Otherwise the request runs as the token's user, in a session built for it that is never stored (`id`
   `api-token:<token id>`, no cookie, never admin). The CSRF header is not needed (a
   browser never attaches the header by itself), and there is no screen lock (nothing is stored to lock).
6. The route gate of [Allowlist](#allowlist), then the route as for a browser. Ownership is the route's own:
   the token acts for its user only.

`last_used_at` and `last_used_ip` are written after the answer, at most once a minute per token, or when the
address changes. The WebSocket does not take an API token (closed as unauthorized).

## apiTokens.list

`GET /api/api-tokens`. Session. A token gets 403 (not on the allowlist).

`200 { enabled, reauth, expiryChoices, maxTokens, tokens }`:

- `enabled`: the switch of the instance.
- `reauth`: what confirms a new token. `oidc` when the account has no password or password sign-in is off;
  `totp` when the user has two-factor on; `totpSetup` when two-factor is required and the user has no
  authenticator; `password` otherwise.
- `expiryChoices`: `[7, 30, 90, 365]`. `maxTokens`: `20`.
- `tokens`: the user's tokens, newest first: `{ id, name, scopes, createdAt, expiresAt, lastUsedAt, lastUsedIp,
expired }`. Never the token or its hash.

## apiTokens.create

`POST /api/api-tokens`. Session. Body `{ name, scopes, expiresInDays, password?, totpCode? }`:

- `name`: 1 to 60 characters once trimmed, no control character.
- `scopes`: one or more of `mail:read`, `mail:organize`, `mail:send`; stored without duplicates, in that order.
- A body that breaks the schema: `400 { "error": "Invalid body: ..." }`.

In this order:

1. Switch off: `403 { "error": "API tokens are turned off on this server", "code": "tokens_off" }`.
2. `expiresInDays` not one of the choices: `400 { error, code: "bad_expiry" }`.
3. 20 tokens already: `409 { error, code: "limit" }`, before a two-factor code is spent.
4. The confirmation, by `reauth`:
   - `password`: `password` checked against the account, counted on the sign-in limiter (user and address).
     Wrong or missing: `400 { "error": "Incorrect password", "code": "wrong_password", "reauth": "password" }`;
     a wrong one is logged as `login_fail`.
   - `totp`: `totpCode`, the current code; a code confirms once (its step is claimed, as at sign-in). 5 tries per
     15 minutes per user. Wrong or missing: `400 { error, code: "wrong_code", reauth: "totp" }`; a wrong one is
     logged as `totp_fail`.
   - `totpSetup`: `403 { error, code: "totp_setup_required", reauth }`.
   - `totp` or `password` set less than one hour ago ([admin.backupReauth](admin.md#adminbackupreauth)):
     `403 { error, code: "means_too_new", reauth }`.
   - `oidc`: `403 { error, code: "sso_only", reauth }` (single sign-on cannot confirm a token in this version).
   - Over a limit: `429 { error, code: "rate_limited", reauth }` with `Retry-After`.
5. Stored under the user row's lock: the row must still hold the password hash and two-factor state the
   confirmation was checked against, the user must still be under the limit, and the switch and the sign-in
   policy must still allow the token. Otherwise `409 { error, code: "sign_in_changed" }` or
   `409 { error, code: "limit" }`. Never 401: the web app signs out on a 401.

`201 { token, apiToken }`: the token, shown once, and its listing. Logged as `api_token_created` in the security
log, and in the server log with the token id, its scopes and expiry.

## apiTokens.revoke

`DELETE /api/api-tokens/:id`. Session. A token gets 403 (not on the allowlist).

Deletes the user's token. `200 { "ok": true }`. Not one of the user's tokens (another user's, unknown, or an id
that is not a UUID): `404 { "error": "API token not found" }`. Logged as `api_token_revoked`. A request in flight
with the token may still finish; the next one gets 401.

## apiTokens.self

`GET /api/api-tokens/self`. API token only: no session needed, and a request without a token gets
`401 { "error": "This endpoint needs an API token" }` (rather than 404, so a client can tell a token a proxy
dropped from a server without tokens). Any valid token, whatever its scopes:
`200 { id, name, scopes, createdAt, expiresAt, username }`.
