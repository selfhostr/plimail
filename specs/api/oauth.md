# OAuth sign-in of Google and Microsoft mail accounts

Linking a mail account without giving Plimail a password. Two ways:

- **a code** for the personal accounts of Microsoft (Outlook.com, Hotmail, Live, MSN), with the app of the release:
  nothing for the host to set up. See "Sign-in with a code";
- **the provider's page** (authorization code flow with PKCE) for Microsoft 365 and for Google, with the instance's
  own app. See "Flow".

Gmail without a Google app takes an app password, like any IMAP account. Implementation:
`apps/api/src/routes/oauth.ts`, `apps/api/src/oauth/method.ts` (which way), `apps/api/src/oauth/device.ts` (the
code), `apps/api/src/oauth/signin.ts` (the provider's page), `apps/api/src/oauth/service.ts` (account storage,
revocation). Contract: `packages/contract/src/api/oauth.ts`.
The refresh of the stored tokens is unchanged: `specs/api/accounts.md`, "OAuth access tokens". The IMAP
engine and SMTP log in with SASL XOAUTH2 through the same TokenProvider.

## Configuration and when the sign-in is offered

- The instance's own Microsoft app: Settings > Administration > Services et clés > Microsoft 365
  (`integrations.saveMicrosoft`, `integrations.deleteMicrosoft`), one `integration_config` row, the secret encrypted
  with `ENCRYPTION_KEY`; else the environment: `MS_CLIENT_ID`, optional `MS_CLIENT_SECRET`, `MS_TENANT_ID` (default
  `common`). The sign-in and the token refresh use a saved app at once, without a restart.
- Google's: the environment, `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`, or a row an older version saved, which is
  only read. There is no page and no route to set it.
- A provider with a row (a client id) is taken whole from it (its secret, its tenant, default `common`), never mixed
  with the environment's values (`mergeOAuthClients`). No migration touches the table. Accounts linked before keep
  refreshing with the client id they recorded (Microsoft).
- Redirect URI: always `<origin of APP_URL>/oauth/<provider>/callback`. Never taken from the request or a
  header. `APP_URL` must be `https:` (or `http:` on `localhost`, `127.0.0.1`, `[::1]` for development) and
  carry no credentials; otherwise no sign-in is offered. `GOOGLE_REDIRECT_URI` and `MS_REDIRECT_URI` of the
  old backend are not read.
- Google is offered with its client id and secret (Google web clients need the secret even with PKCE).
  Microsoft is offered with its client id and a tenant that is a plain name; without `MS_CLIENT_SECRET` it is
  a public client: no secret is sent and the account is stored `oauth_public_client = true`, so its refresh
  sends none either.
- A provider that is not offered: `integrations.status` says `configured: false`, `accounts.autodiscover` says
  a `signIn` other than `redirect`, and its start route redirects with `oauth_error=not_configured`.

## One way in: the address

Adding an account starts with who hosts it, in the web front (`ProviderChoice`): « Google » leaves for Google's page
when `integrations.status` says `google.signIn`, else asks for the address and an app password; « Microsoft » starts a
sign-in with a code at once, with no address (`oauth.deviceStart`; on `409` `not_configured` it asks for the address),
and sends a work account to `GET /oauth/microsoft` when `microsoft.configured`, else says who turns Microsoft 365 on;
« Autre » asks for the address (`specs/api/accounts.md#accountsautodiscover`). For someone else's account an
administrator never starts a sign-in: an app password for Google, a sentence for Microsoft. The answer of
`accounts.autodiscover` says what to show, in `signIn` (`oauth/method.ts` decides, nothing else does):

| The address                                        | `signIn`                                                                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google, with a Google client                       | `redirect`: the browser goes to `GET /oauth/google?email=<address>&from=<settings or app>`                                                              |
| Google, without one                                | `password`: an app password, with the steps to create it                                                                                                |
| Microsoft, personal (`microsoftAccount: personal`) | `code` when the release ships its app; else `redirect` with an own app whose tenant takes personal accounts (`common`, `consumers`); else `unavailable` |
| Microsoft 365 (`microsoftAccount: work`)           | `redirect` with the instance's own app (a tenant other than `consumers`); else `unavailable`                                                            |
| Any other                                          | `password`                                                                                                                                              |

`unavailable` never leads to a password: Microsoft ended them for Outlook.com on 16 September 2024 and for Exchange
Online before that. The front says that an administrator has to set Microsoft 365 up, with a link to that section
for an administrator. `personal` is a domain of Outlook.com (known by name, or by its MX
`*.olc.protection.outlook.com`); a personal account opened on another address is found by nothing and gets the usual
form. For someone else's account (`adminAccounts.autodiscover`), signing in is the person's own: a Microsoft address
is `unavailable`, a Google one `password`.

## Sign-in with a code

The OAuth 2.0 device authorization grant (RFC 8628), as Microsoft documents it
(learn.microsoft.com/entra/identity-platform/v2-oauth2-device-code). The app is the release's
(`BUILTIN_APPS.microsoft` in `oauth/builtin.ts`), a public client: its id is not a secret, there is no secret and no
redirect URI, so it works whatever the address of the instance (plain HTTP on a local network included) and never
goes through the relay. In a build whose id is a `REPLACE_WITH_...` placeholder, nothing is offered. Not offered either
with `OAUTH_REFRESH_DISABLED` (shadow run: Microsoft is never contacted).

1. `oauth.deviceStart` asks `https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode` for a code with the
   scopes `openid email profile https://outlook.office.com/IMAP.AccessAsUser.All
   https://outlook.office.com/SMTP.Send offline_access`. The client gets the short code, Microsoft's page (refused
   unless `https` on `microsoft.com`, `microsoftonline.com` or `live.com`), and an id of ours.
2. The person opens the page, types the code, signs in and accepts. Microsoft shows them the name of the app.
3. The client calls `oauth.deviceCheck` every `interval` seconds. The server asks the token endpoint at most once per
   interval, whatever the client does; `slow_down` adds 5 seconds for good; without an answer (timeout, 5xx, 429) the
   wait doubles up to 60 seconds, then goes back. Nothing polls in the background: a sign-in nobody waits for links
   nothing.
4. Granted: the `id_token` is checked as in "Flow", step 4 (no `nonce`: this grant has none), with tenant
   `consumers`, then the account is linked as in step 5 and connected as in step 6. The address is the token's, never
   what was typed. The account records the app's client id, tenant `consumers` and `oauth_public_client`, so its
   refresh uses them whatever app the instance has. It sends through `smtp-mail.outlook.com`, the server Microsoft
   names for Outlook.com.

Rules:

- The device code and the tokens stay on the server, in memory until the account is stored: never in an answer, in
  the session row or in the log.
- A sign-in answers only the session and the user that started it. One per user: starting again replaces it. A
  restart of the server ends it.
- It lives as long as Microsoft says, 15 minutes at most. Starts share the budget of the other sign-ins (10 per user
  and minute).
- A locked screen is refused (`423`, as all of `/api`), and the session is read again once Microsoft answered: locked
  or signed out meanwhile, nothing is linked (`locked`). Cancelled or replaced meanwhile: nothing either.
- Signing in again (`accountId`) follows the repair rules of step 5: another account is `wrong_account`.
- Residual risk, inherent to the grant: someone can start a sign-in on their own instance and talk a person into
  typing the code. Microsoft's page names the app and asks for confirmation before it grants anything.

An Outlook.com mailbox refuses IMAP until its owner allows it (Settings > Mail > Forwarding and IMAP; off by
default). The account is linked all the same; its connection then fails with `ms_imap_disabled_personal`, and once
IMAP is on a reconnect is enough, without a new code.

## Flow

1. **Start** (`GET /oauth/<provider>`, session). Refused with a redirect (below) when: not offered
   (`not_configured`); the session is screen-locked (`locked`); more than 10 starts per user
   and minute (`limit`); `accountId` is given and is not a UUID of this user's account with this provider
   (`account_not_found`, nothing stored). Otherwise a pending flow is stored in the session under a random
   `state` (24 bytes): provider, user id, PKCE verifier (48 random bytes, base64url), nonce (16 bytes), the
   account to repair and its address, where to come back (`from`), time. At most 5 pending flows per session
   (the oldest dropped), each valid 10 minutes. Answer `302` to the provider's authorize endpoint with
   `client_id`, the fixed `redirect_uri`, `response_type=code`, `state`, `nonce`,
   `code_challenge=BASE64URL(SHA256(verifier))`, `code_challenge_method=S256`, and `login_hint` = the
   account's address on a repair, else the `email` of the query when it is a plain address (one `@`, no space,
   no angle bracket or quote; anything else is dropped). The hint only opens the provider's page on it: who
   signs in is checked at the callback, as ever.
   - Google: `https://accounts.google.com/o/oauth2/v2/auth`, scope `https://mail.google.com/ openid email
     profile`, `access_type=offline`, `prompt=consent select_account` (a refresh token on every consent).
     No CalDAV/CardDAV scope: the calendar and contacts of a Google account are not wired to OAuth.
   - Microsoft: `https://login.microsoftonline.com/<tenant>/oauth2/v2.0/authorize`, scope `openid email
     profile https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send
     offline_access`, `response_mode=query`, `prompt=select_account`.
2. **Callback** (`GET /oauth/<provider>/callback`, no guard: the route reads the session itself). The flow
   named by `state` is removed from the session first, whatever happens next (one use: a replayed callback
   finds nothing). No signed-in user: redirect `/?oauth_error=session`, nothing stored. No such flow, an
   expired one, one of the other provider, or one started by another user than the session's: `state`, and
   the provider is not called (the lookup is an own-property one: `__proto__` names nothing). A session
   locked since the start (idle lock): `locked`, nothing exchanged or linked. `error=access_denied`: `denied`; any other `error`, or no `code`: `provider`.
3. **Exchange**: `POST` to the token endpoint (`https://oauth2.googleapis.com/token`,
   `https://login.microsoftonline.com/<tenant>/oauth2/v2.0/token`) with `grant_type=authorization_code`,
   `code`, the same `redirect_uri`, `client_id`, `code_verifier`, the secret when there is one (Microsoft:
   also `scope`). 10 s deadline, redirects refused, answer read with the 64 KB ceiling. Non-2xx or no
   `access_token`: `exchange` (a reused code is `invalid_grant` there). No `refresh_token`:
   `no_refresh_token`. Google answering a `scope` without `https://mail.google.com/` (the user unticked it):
   `scope`.
4. **Identity**: the `id_token` of the answer. It comes straight from the token endpoint over TLS, so its
   signature is not checked (OpenID Connect Core 3.1.3.7, item 6); these are, else `identity`: `aud` is the
   client id (several audiences: `azp` too), `exp` not past and `iat` not ahead (5 min skew), `nonce` is the
   flow's. Google: `iss` `https://accounts.google.com` (or without scheme), `email_verified` true, `email` an
   address, `sub` present (the subject). Microsoft: `iss` `https://login.microsoftonline.com/<tid>/v2.0` with
   `tid` equal to the claim `tid`; a GUID tenant must be that `tid`; `consumers` only the personal-accounts
   tenant `9188040d-6c67-4c5b-b112-36a304b66dad`, `organizations` anything but it; `oid` a GUID (the subject
   is `<tid>:<oid>`). The address: in a multi-tenant app `email` and the domain of `preferred_username` are
   whatever the signing tenant's admin wrote, so a work account needs the optional claim `xms_edov` true (its
   email domain is verified by the tenant that owns it), then `email`, else `preferred_username`; a personal
   account (the consumers tenant) uses its Microsoft sign-in name `preferred_username`, else `email`.
5. **Link**, in one transaction under an advisory lock per user (the account checks and the cap see a
   settled list; concurrent sign-ins of one user cannot pass the cap together):
   - Repair (`accountId` at the start): the account must still be the user's with this provider
     (`account_not_found`), and the signed-in address must be its address, compared without case, and the
     subject the recorded one when there is one, else `wrong_account` with `signedInAs` and `expected`
     (nothing changes).
   - Else the user's account with that address (without case). Another provider or a password account:
     `exists` (switching it to XOAUTH2 behind the user's back could break it); same provider but another
     recorded subject (another person at the provider claiming that address): `exists`. Same provider and
     subject (or none recorded): signed in again.
   - The subject is recorded in `oauth_account_identities` (migration `0022_oauth_identities`, one row per
     account, cascade on delete). Accounts the old backend linked have none until signed in again.
   - Signed in again: access and refresh token (encrypted `enc:v1` with `ENCRYPTION_KEY`, as passwords),
     expiry (now + `expires_in`, at most 1 day), `oauth_public_client`, `oauth_client_id`, `oauth_tenant_id`
     replaced; `sync_error` and `sync_error_code` cleared.
   - New: refused past 50 accounts (`limit`). Row with `name` = the id_token's name or the address, a
     provider color, `protocol=imap`, `imap.gmail.com` / `outlook.office365.com` port 993 TLS,
     `smtp.gmail.com` / `smtp.office365.com` port 587 STARTTLS, `auth_user` = the address, no password, the
     tokens as above, `sort_order` at the end.
   - Two users linking the same mailbox get one account each; nothing is shared.
6. **Connect**: a new account is started in the engine, a signed-in-again one reconnected (forgets the error
   and the backoff); in the background. A failure is written to `sync_error` with its code.
7. **Back**: `302` to `/settings/accounts` when the start had `from=settings`, else `/`, with
   `?oauth_success=<provider>&oauth_result=1` or `?oauth_error=<code>&oauth_result=1`
   (`oauth_result` only when the outcome was stored). No address or server text in the URL. The outcome waits
   in the session for `oauth.result`. Every redirect: `Cache-Control: no-store`, `Referrer-Policy: no-referrer`.

`/oauth/*` is behind the session middleware but not the CSRF guard (browser navigations): the state bound to
the session is the CSRF protection of the callback, and the start refuses the pages of other sites. The callback reads
the session again after the exchange: locked or signed out meanwhile, nothing is linked (`locked`).

## The selfhostr relay (built-in Google app)

Not deployed today, and no Google app ships: Gmail takes an app password. Microsoft does not use it (its built-in app
signs in with a code); the relay's own code still knows both providers.

Without a client of its own, an instance uses the selfhostr app, so nobody has to create one to link a mailbox. Providers accept only registered redirect URIs and one instance cannot register its own
address in somebody else's app, so every instance uses the same fixed one,
`https://auth.selfhostr.io/oauth/<provider>/callback`, served by `apps/oauth-relay`. The relay forwards the
browser to the instance that started the flow. It never sees a token, a password or the PKCE verifier: the code
exchange stays on the instance (step 3 of "Flow"), with `redirect_uri` = the relay URL.

### Which client is used

For Google, first match: a saved client, then the environment (`GOOGLE_CLIENT_ID`; with a client id set it is
"own", even incomplete: it is never completed with the built-in one), then the built-in app of the release
(`apps/api/src/oauth/builtin.ts`: client id and secret). The built-in app needs `OAUTH_RELAY_URL` (default
`https://auth.selfhostr.io`; empty, `off`, `0` or `false` turns it off; an origin, `https:`, or `http:` on
localhost) and a usable `APP_URL`. An own client keeps the old redirect URI (`<origin of APP_URL>/oauth/<provider>/callback`)
and never touches the relay. The token refresh uses the same client as the sign-in (the built-in one is placed
in `clients`).
`integrations.list` says `source: "builtin"` and `redirectUri` = the relay URL for a built-in client.
Google's secret ships in the source: for a distributed app it is not a secret (as in Thunderbird); it only
identifies the app. Never a real value in a test or an example.

### Flow through the relay

1. Start: as step 1 of "Flow", with `redirect_uri` = `<OAUTH_RELAY_URL>/oauth/<provider>/callback`, and one more
   thing before the `302`: the instance registers the flow with the relay, server to server,
   `POST <relay>/v1/states` `{ "state", "provider", "origin" }` (`state` is the flow's random state, `origin`
   the origin of APP_URL), 5 s deadline, redirects refused. Anything but `201` (or no answer): the flow is not
   stored, redirect with `oauth_error=provider`. The relay is not asked for anything else.
2. The provider redirects the browser to the relay with `code` and `state` (or `error`).
3. The relay looks the state up (below), removes it, and answers `302` to
   `<origin>/oauth/<provider>/callback?state=<state>&code=<code>` (or `&error=<error>`), the origin it recorded.
4. The instance continues at step 2 of "Flow" unchanged: the session holds the flow, the state is the CSRF
   protection, the code is exchanged with the verifier and the relay redirect URI.

### State format and signing

No signed state and no secret shared with the instances: the state is the instance's own random 24 bytes
(base64url, 32 characters), kept by the relay as `SHA-256(state)` only, with provider, origin and the time. A
guessable or forged state does not exist: either the relay holds it (registered by the instance that created
it, who alone knows the value) or the callback is refused. Registration refuses a state already held (`409`),
so a state cannot be replaced. This replaces a signature: nothing to verify, nothing to leak, no key to rotate,
and expiry and one-use are the relay's own.

### Relay endpoints

- `GET /health`: `{ "ok": true }`.
- `POST /v1/states`: body at most 1 KB JSON. `state`: `^[A-Za-z0-9_-]{22,64}$`. `provider`: `google` or
  `microsoft`. `origin`: a bare origin (no path, query, credentials), `https:` with a DNS name (no IP literal, no
  `localhost`, a dot, at most 253 characters), or `http:` on `localhost`/`127.0.0.1` only when
  `RELAY_ALLOW_LOCAL=true`; not in `RELAY_DENIED_ORIGINS`, and when `RELAY_ALLOWED_ORIGINS` is set, in it
  (exact origins or `https://*.example.org`). `400` bad body or origin, `403` denied or not allowed, `409` known state,
  `429` over 30 registrations per client address and minute, `503` over `RELAY_MAX_PENDING` (default 100000)
  pending states. `201 {}` otherwise. A state lives 10 minutes (the instance's own flow lifetime).
- `GET /oauth/<provider>/callback`: query `state` (required, same pattern), `code` (at most 2048 characters,
  printable) or `error` (`^[A-Za-z_]{1,64}$`; `error_description` is dropped: it is free text). Provider other
  than `google` or `microsoft`: `404`. Unknown, expired, already used state, a state of the other provider, no
  `code` and no `error`, or a malformed value: `400` with a plain text page, no redirect, and the state is
  removed whatever the outcome (one use: a replay or a provider mix-up finds nothing the second time). Every
  answer: `Cache-Control: no-store`, `Referrer-Policy: no-referrer`. Over 60 callbacks per client address and
  minute: `429`.
- Storage: memory only. A relay restart drops the flows in progress (the user starts again); nothing else is lost.
- Logs: `provider`, the hash of the state (12 characters), the outcome and the origin; never the `code`, the
  state, or the query string.

### Failure modes

Relay down at start: the instance shows `oauth_error=provider`, nothing was stored. Relay down at callback: the
browser shows the provider's error page; nothing was linked. Instance down when redirected: the browser error;
the state is already used, the user starts again. An expired state (user took over 10 minutes): `400` page.

### Security analysis

- Open redirect: the relay redirects only to the origin the starting instance registered under that state, once,
  built as `origin + /oauth/<provider>/callback` (the path is fixed, only `state`, `code`, `error` are copied,
  each validated and URL-encoded). A request cannot name a destination. The origin is validated at registration
  as above.
- State forgery, replay, mix-up: states are 192-bit random values held by the relay, single use, bound to the
  provider; the callback of the other provider path finds the state refused. On the instance the flow is bound
  to the session, the user and the provider (steps 2 of "Flow"), so a state registered for another session
  forwards a code the instance does not accept.
- A code in the URL passes through the relay and the browser: it is single use and useless without the PKCE
  verifier (which stays in the session of the instance) and, for Google, the client secret.
- Residual risk, inherent to any shared app: someone running their own server can register a state for their
  origin and send a user to the provider's consent page of the selfhostr app; the user then sees "Plimail" and
  the code reaches that server. Mitigations: PKCE binds the code to a verifier the attacker chose, so this is
  phishing, not a flaw of an honest flow; the consent page shows the app and the scopes; rate limits; the
  operator can set `RELAY_DENIED_ORIGINS` or switch to `RELAY_ALLOWED_ORIGINS` (a closed list) at any time. Own
  clients remain available to those who do not accept this.
- Denial of service: registrations are rate limited per address and capped; a state is 100 bytes in memory.

## Microsoft: what the registrations must be

- **The app of the release** (sign-in with a code), created once by whoever publishes Plimail: supported account types
  "Personal accounts only", "Allow public client flows" on, no redirect URI and no secret. The value to put in
  `BUILTIN_APPS.microsoft.clientId` is its Application (client) ID.
- **The app of an instance** (Microsoft 365), created by its administrator in their directory: a "Web" platform with
  the redirect URI the administration shows and a client secret; or "Mobile and desktop applications" with the same
  URI, public client flows on and no secret. Tenant: the directory's ID for the organization alone, `common` for any.
  Delegated permissions `IMAP.AccessAsUser.All`, `SMTP.Send`, `offline_access`, `openid`, `email`, `profile`, and the
  optional claims `xms_edov` on the ID token (step 4 of "Flow" refuses a work address without it) and `acct` (it tells
  a guest of the directory, whose address the sign-in then does not prove: Plimail sends its verification mail).

## Sign in again (reauth)

An account whose refresh fails for good is marked `sync_error_code = oauth_reauth` (or `oauth_app_config`)
by the TokenProvider (`specs/api/accounts.md`). The front shows it in the account banners and on the status
page with a "Se reconnecter" link to `GET /oauth/<provider>?accountId=<id>`: the flow above with the repair rules. For
a personal Microsoft account the route sends the browser to `/settings/accounts?signin=<id>` instead (302), where the
front starts a sign-in with a code; a native app calls `oauth.deviceStart` with the account's id. The IMAP engine forces a refresh when the server rejects a token (`AUTHENTICATE failed`) and
before expiry (5 minutes), as before.

## Removal

`accounts.delete` of a Google account, and `admin.deleteUser` for each Google account of the user, read the
refresh token and the recorded subject before the delete, then revoke the token at
`https://oauth2.googleapis.com/revoke` (form `token`), in the background, unless `OAUTH_REFRESH_DISABLED` is on
(shadow run: Google is never contacted) or another Google account of any user may hold the same grant
(revoking one token ends the whole grant of that Google user and client): with a recorded subject, another
account with that subject, or one of the same address with no subject recorded; without a recorded subject
(an account the old backend linked), any other Google account at all. The outcome is only logged.
Microsoft has no endpoint to revoke one refresh token: deleting the row drops it.

## integrations.status

`GET /api/integrations/status`. Session.

`200` `{ "microsoft": { "configured": bool, "builtinApp": false, "builtinAppShipped": false,
"personalAccounts": false, "personalVia": null, "workAccounts": false, "workRedirect": bool,
"personalRedirect": false }, "google": { "configured": bool, "signIn": bool, "envRedirectUri": false } }`.
The old shape; `configured` (and `workRedirect`, `signIn`, the same value) is true when that sign-in is
offered. The front reads `configured`.

Source: `backend/src/routes/integrations.js` l. 130-160 (shape).

## integrations.list

`GET /api/integrations`. Admin, read only (`403 { "error": "Admin access required" }` otherwise).

`200` `{ "google": Client, "microsoft": Client & { "tenantId": string } }`, `Client` =
`{ "clientId": string | null, "secretSet": bool, "source": "settings" | "environment" | "builtin" | "none", "configured":
bool, "redirectUri": string | null, "scopes": string[] }`. The client as used now (`source` says where it comes
from); the secret is never sent, only `secretSet`. `configured` is what `integrations.status` says;
`redirectUri` the one to register at the provider, null when APP_URL cannot carry a sign-in; `scopes` what the
sign-in asks for.

Source: `backend/src/routes/integrations.js` l. 104-117 (the old answer had another shape and a masked secret).

## integrations.saveMicrosoft

`PUT /api/integrations/microsoft`. Admin. The instance's own Microsoft app.

Body `{ "clientId": string, "clientSecret"?: string | null, "tenantId"?: string }`. `clientSecret`: a string replaces
the stored one, absent keeps it, null removes it (a public client). `tenantId`: absent keeps it, blank means `common`.
Another `clientId` starts without the secret and the tenant of the one before: they belonged to it. Saving the
environment's own client id takes its secret and tenant over.

`200`: the new `integrations.list`. `400 { error, code }`: `client_id` (blank, or characters other than printable
ASCII) or `tenant` (not a plain name). Google has no such route (`404`).

## integrations.deleteMicrosoft

`DELETE /api/integrations/microsoft`. Admin. Removes the saved app: back to the environment's, or to none. `200`: the
new `integrations.list`.

## oauth.deviceStart

`POST /api/oauth/microsoft/device`. Session. Body `{ "accountId"?: string }` (sign that account in again).

`200` `{ "id", "userCode", "verificationUri", "expiresIn", "interval" }`, seconds for the last two. `404`
`account_not_found`: not a Microsoft account of this user. `409` `not_configured`. `429` `limit`, with `Retry-After`.
`502` `provider`: Microsoft gave no usable code. Errors are `{ error, code }`. `Cache-Control: no-store`.

## oauth.deviceCheck

`POST /api/oauth/microsoft/device/:id/check`. Session. A POST: it may link the account.

`200`, one of:

- `{ "status": "pending", "retryAfter": <seconds> }`;
- `{ "status": "done", "accountId", "email", "created" }`;
- `{ "status": "failed", "error", "signedInAs"?, "expected"? }`, `error` one of `locked`, `expired`, `denied`,
  `provider`, `exchange`, `identity`, `no_refresh_token`, `scope`, `account_not_found`, `wrong_account` (with the two
  addresses), `exists`, `limit`, `failed`. The person starts again.

An outcome is answered again until the code would have expired. `404`: no such sign-in for this session (cancelled,
replaced, or the server restarted): start again.

## oauth.deviceCancel

`DELETE /api/oauth/microsoft/device/:id`. Session. `200 { "ok": true }`: nothing will be linked, even if Microsoft is
granting it at that moment. `404` as above.

## oauth.result

`GET /oauth/result`. Session.

`200` `{ "result": null }`, or once after a callback `{ "result": { "ok": true, "provider", "accountId",
"email", "created" } }` / `{ "result": { "ok": false, "provider", "error", "signedInAs"?, "expected"? } }`;
read and forgotten. `Cache-Control: no-store`. A locked session: `423 { "error": "Locked", "locked": true }`
and the outcome stays for after the unlock. `error` is one of `not_configured`, `locked`,
`account_not_found`, `session`, `state`, `denied`, `provider`, `exchange`, `identity`, `no_refresh_token`,
`scope`, `wrong_account`, `exists`, `limit`, `failed`.

Source: `backend/src/routes/oauth.js` l. 69-74 (read once).

## oauth.googleStart

`GET /oauth/google`. Session. Query `accountId?` (repair), `email?` (a new account: the typed address, for
`login_hint`), `from?` (`settings` | `app`). `302` as in "Flow", step 1. Opened from a page of another site
(`Sec-Fetch-Site` `cross-site` or `same-site`): `302` to the settings, no sign-in started and no start counted.

Source: `backend/src/routes/oauth.js` l. 588 (behaviour; PKCE, nonce and the `user` check are new).

## oauth.microsoftStart

`GET /oauth/microsoft`. Same as `oauth.googleStart`.

Source: `backend/src/routes/oauth.js` l. 88.

## oauth.googleCallback

`GET /oauth/google/callback`. No guard (session read by the route). Query `code`, `state`, `error`,
`error_description` from the provider. `302` as in "Flow", steps 2 to 7.

Source: `backend/src/routes/oauth.js` l. 622 (behaviour; the id_token checks, the one-use state and the
redirect without text are new).

## oauth.microsoftCallback

`GET /oauth/microsoft/callback`. Same as `oauth.googleCallback`.

Source: `backend/src/routes/oauth.js` l. 123.
