# Accounts API

Mail accounts of the signed-in user: CRUD, server autodiscovery, sidebar order, aliases, reconnect and
reindex. Mounted at `/api/accounts`. Every route needs a session (`401 { "error": "Not authenticated" }`
otherwise) and every `:id` and `:aliasId` is a UUID: a malformed one answers `400 { "error": "Invalid id" }`
(or `"Invalid aliasId"`) before any lookup. An account that is missing or belongs to another user always
answers `404 { "error": "Account not found" }` (aliases: `"Alias not found"`), never 403.

Contract: `packages/contract/src/api/accounts.ts`. Sources are paths in the old backend (`backend/src/...`).
API-token callers (V1.1, not part of V1) get a reduced list from `GET /api/accounts`; that variant is not
specified here.

Related specs: folders in `mail-read.md`; signature assignment is in `signatures.md`; the `account_error` WebSocket event and the live
IMAP connection are in `ws.md` and the engine specs.

## The account object

What `GET`, `POST` and `PUT` return (the old `SAFE_FIELDS`). Credentials and OAuth tokens are never returned.

| Field                                     | Type                               | Notes                                                                                                                                                                                                                         |
| ----------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                      | uuid                               |                                                                                                                                                                                                                               |
| `name`                                    | string                             | label shown in the sidebar, 255 chars at most in the DB                                                                                                                                                                       |
| `sender_name`                             | string or null                     | display name of the From header; null means use `name`                                                                                                                                                                        |
| `email_address`                           | string                             |                                                                                                                                                                                                                               |
| `color`                                   | string                             | `#rrggbb`, default `#6366f1`                                                                                                                                                                                                  |
| `icon`                                    | string or null                     | one emoji or null, see Icon below                                                                                                                                                                                             |
| `protocol`                                | string                             | `imap` for everything V1 creates                                                                                                                                                                                              |
| `imap_host`, `smtp_host`                  | string or null                     |                                                                                                                                                                                                                               |
| `imap_port`, `smtp_port`                  | integer or decimal string          | defaults 993 and 587; the form sends `"1143"`, read as a number (`""`, `"abc"`, floats: 400)                                                                                                                                  |
| `imap_tls`                                | boolean                            | derived from the port, see Ports                                                                                                                                                                                              |
| `imap_skip_tls_verify`                    | boolean                            |                                                                                                                                                                                                                               |
| `smtp_tls`                                | string                             | `STARTTLS` by default; free text in the DB, front sends `STARTTLS` or `SSL`                                                                                                                                                   |
| `auth_user`                               | string or null                     | IMAP login                                                                                                                                                                                                                    |
| `smtp_auth_user`                          | string or null                     | null means SMTP logs in as `auth_user`                                                                                                                                                                                        |
| `oauth_provider`                          | `microsoft`, `google` or null      |                                                                                                                                                                                                                               |
| `oauth_public_client`                     | boolean                            |                                                                                                                                                                                                                               |
| `enabled`                                 | boolean                            |                                                                                                                                                                                                                               |
| `include_in_unified_inbox`                | boolean                            |                                                                                                                                                                                                                               |
| `notifications_muted`                     | boolean                            |                                                                                                                                                                                                                               |
| `notifications`                           | `all`, `computer`, `phone`, `none` | Where its new mail notifies: the browsers, the native apps, both or nowhere. `none` exactly when `notifications_muted`. See [accounts.update](#accountsupdate). Always sent since v2.8 (migration `0101_notification_places`) |
| `notificationFolders`                     | string[]                           | camelCase on purpose (the web reads it). IMAP paths whose new mail sends a Web Push, `["INBOX"]` by default. New in Plimail: the old backend pushed INBOX only. See `accounts.updateNotificationFolders`                      |
| `last_sync`                               | ISO timestamp or null              |                                                                                                                                                                                                                               |
| `sync_error`                              | string or null                     | raw error text of the last failed connection                                                                                                                                                                                  |
| `sync_error_code`                         | string or null                     | stable code, see Error codes                                                                                                                                                                                                  |
| `sync_status`                             | object                             | live sync state from the engine, see Sync status                                                                                                                                                                              |
| `sort_order`                              | integer                            | 0 for the first account in the sidebar                                                                                                                                                                                        |
| `folder_mappings`                         | object                             | role to folder path, `{}` by default (`sent`, `drafts`, `trash`, ... as the engine defines)                                                                                                                                   |
| `signature`                               | string or null                     | sanitized HTML copy of the assigned library signature, see `signatures.md`                                                                                                                                                    |
| `signature_id`                            | uuid or null                       | library entry assigned to the account                                                                                                                                                                                         |
| `signature_enabled`                       | boolean                            | false means the composer leaves the signature out                                                                                                                                                                             |
| `created_at`                              | ISO timestamp                      |                                                                                                                                                                                                                               |
| `categorization_enabled`                  | boolean                            | V1.1 feature flag, see `v1-1-empty.md`                                                                                                                                                                                        |
| `auto_cc_addresses`, `auto_bcc_addresses` | string[]                           | automatic recipients, see below                                                                                                                                                                                               |
| `verified`                                | boolean                            | true once the user proved they receive mail at `email_address`, see Address verification. New, absent from the old backend                                                                                                    |
| `verification`                            | "checking", "code" or null         | what the server does about an unverified address, see Address verification                                                                                                                                                    |

`GET /api/accounts` adds `aliases` (array of alias objects, oldest first) to each account. `POST` and `PUT`
return the account without `aliases`.

The password fields (`auth_pass`, `smtp_auth_pass`) are write-only. The front never receives them and
there is no "has password" flag.

The `signature` field is run through the signature sanitizer on every read, not only on write, so a
value stored before the sanitizer tightened is still safe.

## Password storage

`auth_pass` and `smtp_auth_pass` are stored encrypted at rest, never in clear.

- Algorithm: AES-256-GCM, 12-byte random IV per value, 16-byte authentication tag.
- Key: `ENCRYPTION_KEY`, 64 hex characters (32 bytes), validated as strictly hex (a key of the right length
  with a typo must be rejected, not silently shortened).
- Stored text: `enc:v1:<iv hex>:<tag hex>:<ciphertext hex>`, three lowercase-hex parts after the
  prefix. The prefix is the version marker; a future format uses `enc:v2:`.
- Writing needs the key: with no valid key, encrypting throws and the request fails; credentials are
  never stored in clear as a fallback. An empty or null password is stored as is (not encrypted).
- Reading: a value without the `enc:v1:` prefix is returned unchanged (plaintext rows from before
  encryption, kept readable); a value that does not split into exactly three parts, whose tag is not 16
  bytes, or whose tag does not verify (wrong key after a rotation, tampering) reads as null and is logged.
  Callers treat null as "corrupted credential" and report a connection error instead of crashing.
- The decrypted password goes only to the account's own IMAP and SMTP hosts, see Password and hosts.

## Sync status

`sync_status` is the engine's live view of the account's sync, read from its in-memory health on each
request (`GET /api/accounts`, and the account `POST` and `PUT` return): nothing is stored, so after a restart
it is empty until the engine has tried the account.

| Field                | Type                  | Notes                                                                                      |
| -------------------- | --------------------- | ------------------------------------------------------------------------------------------ |
| `last_success_at`    | ISO timestamp or null | the engine's last successful sync; the stored `last_sync` until it has one                 |
| `last_error_at`      | ISO timestamp or null | the latest failure behind the error (a repeat of the same error moves it); null if unknown |
| `last_error_reason`  | reason code or null   | see below; null when there is no error                                                     |
| `last_error_message` | string or null        | the fixed English message of the reason, never the server's text                           |

The error fields clear when the engine clears its error, at the next successful sync (for IMAP, of a session
that held). The message carries no address, login or password: it is chosen from the reason, never copied
from the server (`sync_error` keeps the raw text). The reason is `syncErrorReason(code, text)` (packages/imap
`conn/errors.ts`), first match wins:

| Reason            | When                                                             | Message                                                                                   |
| ----------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `imap_disabled`   | code `ms_imap_disabled_personal` or `ms_imap_disabled_work`      | The provider accepted the sign-in but IMAP access is turned off for this mailbox.         |
| `oauth_sign_in`   | code `oauth_reauth`                                              | The sign-in with the provider no longer works: sign in again.                             |
| `oauth_app`       | code `oauth_app_config`                                          | The provider refused the app itself: an administrator must fix its configuration.         |
| `auth_refused`    | code `auth_failed`, or a login refusal in the text               | The server refused the login: check the user name and password.                           |
| `tls`             | certificate, self-signed, TLS or SSL error, wrong version number | The secure connection failed: TLS certificate or protocol error.                          |
| `timeout`         | ETIMEDOUT, timed out, timeout                                    | The server did not answer in time.                                                        |
| `unreachable`     | ENOTFOUND, EAI_AGAIN, ECONNREFUSED, EHOSTUNREACH, ENETUNREACH    | The server could not be reached: unknown host, connection refused or network unreachable. |
| `connection_lost` | ECONNRESET, EPIPE, connection closed or reset                    | The connection to the server was closed or reset.                                         |
| `server_busy`     | a provider refusal (too many connections, rate limit, try again) | The server refused the connection for now: too many connections or a rate limit.          |
| `unknown`         | anything else                                                    | The sync failed for another reason.                                                       |

## Error codes

`sync_error_code` is stored next to `sync_error` so the front can say what to do without parsing server
text. The front (`utils/accountErrors.js`) maps the code, never the text, to copy and actions; the raw text is
shown under "Details". An error with a missing or unknown code reads as `connection`.

| Code                        | Meaning                                                                                         | Front action               |
| --------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------- |
| `ms_imap_disabled_personal` | Microsoft accepted the sign-in but IMAP is off for an Outlook.com, Hotmail, Live or MSN mailbox | open Outlook, retry        |
| `ms_imap_disabled_work`     | same for a work or school mailbox, the IT admin must turn it on                                 | retry                      |
| `oauth_reauth`              | the OAuth sign-in no longer works (refresh token expired or revoked, password changed)          | sign in again              |
| `oauth_app_config`          | the provider rejected the app itself (unknown client, bad or expired secret, disabled app)      | retry, admin fixes the app |
| `auth_failed`               | the server rejected a password account's login                                                  | edit the account, retry    |
| `connection`                | anything else                                                                                   | retry                      |

How the code is chosen (`classifyAccountError(account, detail, { authFailure })`), first match wins:

1. Microsoft account and the text matches `User is authenticated but not connected` (Outlook's answer when
   IMAP is off): `ms_imap_disabled_personal` when the tenant is `consumers` or the address is in a personal
   Microsoft domain (outlook, hotmail, live, msn, passport, windowslive, with country variants such as
   `hotmail.co.uk` or `outlook.com.br`), else `ms_imap_disabled_work`. This is checked before any
   authentication rule because the IMAP client reports it as an auth failure that signing in again cannot fix.
2. OAuth account and (auth failure, or text matches `AUTHENTICATE failed`): the code recorded by the last
   terminal token-refresh failure if there is one (`oauth_reauth` or `oauth_app_config`); else `connection`
   when this process got a new access token for the account in the last 15 minutes (a fresh token the server
   still rejects is not a sign-in problem and "sign in again" would loop); else `oauth_reauth`.
3. Password account and auth failure: `auth_failed`.
4. Otherwise `connection`.

Token refresh failures are classified from the token endpoint's JSON: Microsoft AADSTS codes
`50076 50079 50133 50173 65001 70000 70008 70043 700082` and OAuth errors `invalid_grant`,
`interaction_required`, `consent_required`, `login_required` mean `oauth_reauth`; AADSTS
`50011 50194 70002 500011 700016 7000112 7000215 7000222 7000218` and OAuth errors `invalid_client`,
`unauthorized_client` mean `oauth_app_config`; anything else (5xx, throttling, network) is transient and
yields no code, the stored access token is tried as before. The code and text are cleared when a connection
succeeds. New OAuth accounts are linked, and broken ones signed in again, with the consent flow of
`specs/api/oauth.md`; the accounts the old backend linked keep receiving and sending: see the next section.

## OAuth access tokens

Accounts with `oauth_provider` `google` or `microsoft` log in to IMAP and SMTP with SASL XOAUTH2. Their access
token lives about one hour; without a refresh they stop syncing and sending after that. The refresh is
`apps/api/src/oauth/tokens.ts` (`createTokenProvider`), the `TokenProvider` the IMAP engine is given (#130)
and the send side asks before each login: `getAccessToken(accountId, { forceRefresh })`.

- **When**: the stored token (`oauth_access_token`, decrypted) is used while `oauth_token_expiry` is more
  than 5 minutes away. Closer than that, past it, or with `forceRefresh` (the server just rejected the
  token), it is refreshed. A row without `oauth_token_expiry` keeps its stored token until a server
  rejects it, as before.
- **Google**: `POST https://oauth2.googleapis.com/token`, form `client_id`, `client_secret`
  (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), `refresh_token`, `grant_type=refresh_token`. Google
  usually returns no new refresh token: the stored one is kept.
- **Microsoft**: `POST https://login.microsoftonline.com/<tenant>/oauth2/v2.0/token`, form `client_id`,
  `refresh_token`, `grant_type=refresh_token`, `scope` = `https://outlook.office.com/IMAP.AccessAsUser.All
  https://outlook.office.com/SMTP.Send offline_access`. A refresh token only works with the client that
  obtained it: the client is the account's `oauth_client_id`, else `MS_CLIENT_ID`; the tenant is
  `oauth_tenant_id`, else `MS_TENANT_ID`, else `common`. `client_secret` (`MS_CLIENT_SECRET`) is sent only
  when that client is the configured one and the account is not a public (device-code) client
  (`oauth_public_client`). An answer `AADSTS90023` (a public client may not send a secret) is retried once
  without the secret and the account is marked public. Microsoft rotates the refresh token: the new one
  is stored. An account without a recorded client or tenant gets the ones the refresh used.
- **Clients**: the variables above, from the environment, with the old names; a value saved on the old
  Settings page (`integration_config`, secret encrypted) wins field by field, as it did. Read once at start.
- **Storage**: access token, refresh token (when a new one came) and `oauth_token_expiry` (now +
  `expires_in`, 3600 s when absent) are written encrypted (`enc:v1`), only if the row still holds the
  refresh token the refresh used: a sign-in that finished meanwhile wins, and the token just obtained is
  still returned to the caller.
- **Concurrency**: one call at a time per account. Callers that waited behind a refresh read the new token;
  a forced call that waited behind a refresh which ended after it asked takes that token instead of
  refreshing again (Microsoft rotation: two racing refreshes could strand the account).
- **Terminal failure** (classified as in "Error codes" above, or no readable refresh token: `oauth_reauth`;
  no client configured for the provider, or a tenant that is not a plain name: `oauth_app_config`, without
  any request): the account gets `sync_error` = the provider's text and `sync_error_code` = the code, the
  caller gets an error whose message starts with the OAuth error (`invalid_grant: ...`), and the failure is
  remembered for that refresh token: the endpoint is not called again for it, whatever the caller does,
  until the row holds another refresh token. No retry loop.
- **Transient failure** (network, timeout after 10 s, 5xx, throttling, an answer that is not JSON): the
  stored token is returned while it has not expired, else the error goes up without a code. The endpoint is
  not called again for that account within 30 seconds.
- **Shadow run** (`IMAP_READ_ONLY`, `SMTP_DISABLED`): a refresh is not a change to the mailbox and is not
  blocked. It writes the new tokens to the database, which in the shadow run is the copy. Google keeps the
  refresh token; Microsoft issues a new one, but the one production holds stays valid until it expires, so a
  shadow refresh does not log production out. With `SMTP_DISABLED` the send side asks for no token at all.
  `OAUTH_REFRESH_DISABLED` (any value but empty, `0` or `false`, read at every call, boot line
  `OAUTH_REFRESH_DISABLED_BOOT_LINE`) turns refreshes off: the provider never contacts Google or Microsoft,
  returns the stored token while it has not expired (not on a forced call: the server just rejected it),
  and otherwise throws a transient error; it writes neither tokens nor `sync_error`.

Source: `backend/src/routes/oauth.js` l. 463-566 (Microsoft refresh), 771-827 (Google refresh);
`backend/src/services/microsoftOAuthClient.js` l. 30-37, 85-92 (client of a stored account);
`backend/src/services/oauthEnv.js` (blank and placeholder values); `backend/src/routes/integrations.js`
l. 41-85, 226-240 (Settings values over `.env`); `backend/src/services/imapManager.js` l. 1958-1985
(5-minute margin, stored token kept on a failed refresh); `backend/src/services/accountErrorCode.js` l. 36-82.

## Password and hosts

A stored password goes, without the user typing it, only to that account's own IMAP or SMTP host. Hosts are
compared trimmed, lowercased and without trailing dots (`isAccountMailHost`). CalDAV and server filters
rely on the same rule. This is why `PUT` refuses a change of the connection without the password, see
`accounts.update`.

## Ports and hosts policy

Applied on `POST` and `PUT` when a host or port is present. The policy comes from system settings
`allow_private_hosts`, `allow_nonstandard_ports` and `allow_insecure_tls` (cached 30 s, invalidated when an
admin changes them; admin API is out of this spec). Turning off `allow_insecure_tls` or `allow_private_hosts` closes
and opens again the IMAP sessions the setting may have allowed (`accounts/policyChange.ts`), in the background.

- Host: literal and DNS check. Refused when it is `localhost` (also `.local`, `.localhost`, `.internal`,
  with or without a trailing dot), a private or reserved IPv4 or IPv6 literal (including inet_aton shapes
  such as `0x7f.1`, IPv4-mapped IPv6, 6to4, Teredo, NAT64), a non-ASCII host that does not convert to
  ASCII, or a name whose A or AAAA records include a private or reserved address. DNS resolution errors are
  ignored (the connection fails later). Skipped entirely when `allow_private_hosts` is true.
  Error text: `Host cannot be a local address`, `Host cannot be a private or reserved IP address`,
  `Host resolves to a private or reserved IP address`, `Host is not a valid hostname`.
- Port: a number or a decimal string (the frontend sends strings), integer 1 to 65535, else `Port <p> is not a valid port number`. Unless `allow_nonstandard_ports`
  (or the env switch `ALLOW_PRIVATE_IMAP_HOSTS=true`) the port must be 143 or 993 for IMAP and 465 or 587
  for SMTP, else `Port <p> is not allowed. Allowed: 143, 993`. **Decision:** the 1 to 65535 range holds even
  with `allow_nonstandard_ports` (the old code skipped every port check then and saved `70000`).
- Reserved ranges (one list, `apps/api/src/accounts/hosts.ts`, shared by accounts, CalDAV, SMTP, the image
  proxy and the unsubscribe call): IPv4 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24,
  192.0.2/24, 192.88.99/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4 (multicast), 240/4
  (includes 255.255.255.255); IPv6 `::/96` (unspecified, loopback, IPv4-compatible), 100::/64, 2001::/32
  (Teredo), 2001:2::/48, 2001:db8::/32, 3fff::/20, 5f00::/16, fc00::/7, fe80::/10, fec0::/10, ff00::/8. An
  IPv4 address carried in IPv6 must itself be public: `::ffff:0:0/96`, `::ffff:0:0:0/96`, `64:ff9b::/96`,
  `64:ff9b:1::/48` (RFC 8215, IPv4 in bits 48-63 and 72-87; a non-zero bits 64-71 is refused) and 2002::/16.
- Even when `allow_private_hosts` (or the env switch) allows private hosts, a cloud provider's metadata address
  (169.254.169.254, fd00:ec2::254, 168.63.129.16 and the others of core's `isMetadataAddress`, in any spelling) is
  never connected to: IMAP, SMTP, ManageSieve, JMAP, CalDAV, CardDAV and the autodiscovery. Loopback stays
  allowed then: Proton Bridge and a mail server on the same machine are reached there.
- The error is returned as `400 { "error": "IMAP: <text>" }` or `"SMTP: <text>"`.
- `imap_skip_tls_verify=true` is refused on `POST`, and on `PUT` when it turns the flag on, while
  `allow_insecure_tls` is false: `400 { "error": "Skipping TLS verification is not allowed: admin must enable
  \"Allow insecure TLS\"" }` (no `code`). The old backend accepted it and only ignored it at connection time
  (`rejectUnauthorized` stayed true); this is stricter at write time on purpose. An unchanged `true` on `PUT`
  is accepted so that a form that sends every field back still saves. There is no SMTP skip flag.
- `imap_tls` is not sent by the client: it is stored as `imap_port % 1000 === 993` (so 993 is implicit TLS,
  everything else STARTTLS). `PUT` recomputes it whenever `imap_port` is in the body, whatever `imap_tls` the
  body carries. Same rule as the old backend (`backend/src/routes/accounts.js:200,380`); since the port policy
  allows 143 and 993 only (unless non-standard ports are on), `x993` matters only for ports such as 1993.

## Icon

`icon` is exactly one emoji or null. `null`, `undefined`, an empty string and whitespace all mean null.
Otherwise the trimmed value must be at most 32 UTF-16 units, be one grapheme, and match a single emoji
sequence: a flag (two regional indicators), a keycap (`0-9 # *`, optional FE0F, 20E3), a tag-sequence flag
(Scotland, Wales), or an emoji presentation character with an optional skin tone, joined by ZWJ to more of
the same. Plain symbols such as the copyright sign, letters under combining marks, and invisible tag
characters are refused. Error: `400 { "error": "icon must be a single emoji" }`, or `"icon must be a
string"` for a non-string.

## Automatic Cc and Bcc

`auto_cc_addresses` and `auto_bcc_addresses` are lists of bare addresses added to every message sent from the
account. Settable on `PUT` only. Normalisation (`normalizeAddressList`): null or undefined gives `[]`; a
non-array is refused; each entry must be a string; entries are trimmed, empty ones dropped, duplicates
(case-insensitive) dropped keeping the first spelling; each entry is at most 254 chars, free of CR, LF and
NUL, and matches `name@host.tld` with no display name, angle brackets, commas, semicolons, colons,
parentheses or spaces; at most 10 addresses. If both lists are in the same request, an address in both
(case-insensitive) is refused. All errors are `400 { "error": "<text>" }` with the label `Automatic Cc` or
`Automatic Bcc` in front, for example `Automatic Cc: "x" is not a single email address (use
name@example.com)` or `"a@b.co" cannot be in both Automatic Cc and Automatic Bcc`.

## Header injection

`name`, `sender_name`, `email_address` (create), alias `name`, `email` and `reply_to` are refused with 400
if they contain CR, LF or NUL: they end up in message headers.

## accounts.list

`GET /api/accounts`. Session.

Response `200`: array of account objects, each with `aliases`, ordered by `sort_order` then `created_at`.
Empty array when the user has no account. Each alias is `{ id, account_id, name, email, reply_to, signature,
signature_id, created_at }` with `signature` sanitized.

Front: loaded at startup and after every account change; the sidebar order is the array order.

Source: `backend/src/routes/accounts.js` l. 74-151.

## accounts.create

`POST /api/accounts`. Session. Body JSON:

| Field                              | Type           | Required | Default / limits                 |
| ---------------------------------- | -------------- | -------- | -------------------------------- |
| `name`                             | string         | yes      | non-empty, no control chars      |
| `email_address`                    | string         | yes      | no control chars                 |
| `sender_name`                      | string or null | no       | null                             |
| `color`                            | string         | no       | `#6366f1`                        |
| `icon`                             | string or null | no       | null, see Icon                   |
| `protocol`                         | `imap`, `jmap` | no       | `imap`                           |
| `imap_host`, `smtp_host`           | string         | no       | validated when present           |
| `imap_port`, `smtp_port`           | integer        | no       | 993, 587                         |
| `imap_skip_tls_verify`             | boolean        | no       | false                            |
| `smtp_tls`                         | string         | no       | `STARTTLS`                       |
| `auth_user`, `auth_pass`           | string         | no       | password stored encrypted        |
| `smtp_auth_user`, `smtp_auth_pass` | string or null | no       | null; empty string becomes null  |
| `signature`                        | string or null | no       | sanitized, see below             |
| `signature_enabled`                | boolean        | no       | true; a non-boolean is refused   |
| `jmap_session_url`                 | string         | no       | JMAP only, at most 2048 chars    |
| `jmap_token`                       | string         | no       | JMAP only, instead of a password |

**JMAP accounts** (`protocol: "jmap"`, RFC 8620 and 8621; the JMAP plan). New, read-only for now:
mail is synced and read, every write is refused (see "JMAP accounts are read-only" below). The IMAP and
SMTP fields are ignored (stored null). The session is found and signed in to before anything is saved:
`jmap_session_url` is the session URL, or a host or origin whose `/.well-known/jmap` leads to it; without it,
the domain of `email_address` is looked up (SRV `_jmap._tcp.<domain>`, then
`https://<domain>/.well-known/jmap`). A server that only the SRV record names, outside that domain, gets no
credentials: the answer is an error naming it, and the user confirms by giving its address as
`jmap_session_url`. Discovery sends no credentials, never goes from https to http and follows at most 5 redirects; every
request goes through the guarded transport (https only and public hosts only, unless the admin allows
insecure servers or private hosts). Credentials: `jmap_token` (an API token, sent as Bearer; stored in
`auth_pass`, `auth_user` null) or `auth_pass` with `auth_user` (default: the address) as Basic. The session
must offer `urn:ietf:params:jmap:mail`. The session URL and the JMAP account id are stored in
`jmap_accounts` with the row, in the same transaction, and the account starts syncing.

OAuth fields (`oauth_provider`, tokens, client) are ignored in this body: Microsoft and Google accounts are
created only by the sign-in flow (`specs/api/oauth.md`), so a crafted request makes a plain password account.

Responses:

- `200` the account object. The row is inserted with `sort_order` = highest existing + 1 for this user (a
  new account goes last), `imap_tls` derived from the port, `enabled` true.
- `400` `Name and email required`, `icon must be a single emoji` / `icon must be a string`,
  `signature_enabled must be a boolean`, `Name and email address cannot contain control characters`,
  `Sender name cannot contain control characters`, `IMAP: <host or port error>`, `SMTP: <...>`,
  `Too many accounts (max 50)` (the user already has 50 accounts; new, the old backend had no cap),
  `Invalid body: ...` for a `protocol` other than `imap` and `jmap` (new, the old backend stored any
  string, and such an account never synced); for JMAP, `Password or API token required`,
  `Give a password or an API token, not both`, `A valid email address is required` and the probe's error
  (`JMAP: authentication failed`, `JMAP discovery: ...`, `JMAP: the server offers no mail account for these
  credentials`, ...); nothing is saved then.
- `429` `Too many accounts added, try again in a minute` with `Retry-After` (seconds): more than 10 creates
  a minute per user, checked first (before the body checks). New.
- `429` `Too many sign-in attempts for this mailbox, try again in a few minutes` with `Retry-After`: more than
  15 logins with a typed password on one server and user name in 10 minutes, for one user over all their
  accounts. `accounts.create`, `accounts.test` and `accounts.update` count together, and so does
  `accounts.reconnect` while the account's error is a refused password. Each of these starts the engine's wait
  after a refused password over, so without the count Plimail could be used to guess a password.
- `500` `Failed to add account` (database or encryption failure, e.g. missing `ENCRYPTION_KEY`).

Side effects: when `protocol` is `imap` an immediate connection attempt starts in the background (its
failure is logged and recorded in `sync_error`, it never fails the request). If a `signature` was sent, it is
sanitized, stored, and adopted into the signature library as an entry named `Name (address)` (just the
address when the name is empty or equals it) and assigned to the account; the response then carries that
`signature_id` and the entry's HTML. If adoption fails the account keeps its signature copy and no library
entry (logged only). The address verification then starts by itself, see Address verification.

Sharp edges: the connection is not tested before saving. A wrong password is created fine and shows up as
`sync_error_code: "auth_failed"` on the account. There is no separate "test connection" route; the front
tests by creating the account and then calling `accounts.reconnect` with `wait=1`. `smtp_port`/`imap_port`
strings are accepted (`Number()` coerced) for validation but stored as sent. The unique key is not
enforced: the same address can be added twice.

Source: `backend/src/routes/accounts.js` l. 153-223, 305-316; `services/encryption.js`;
`services/hostValidation.js`; `services/connectionPolicy.js`; `services/accountOrder.js` l. 1-8.

## accounts.reorder

`PATCH /api/accounts/order`. Session. Body `{ "ids": string[] }`: every account of the user, first to last.
Declared before `/:id` routes (a path `/order` is not an id).

- `200 { "ok": true }`: `sort_order` rewritten to 0..n-1 in one transaction, rows locked first.
- `400 { "error": "ids must list your accounts" }`: not an array, empty, more than 500 entries, or a
  non-UUID entry.
- `409 { "error": "ids must list each of your accounts once" }`: the list is not exactly the user's accounts
  (missing, extra, foreign or duplicate id). Nothing is changed.
- `500 { "error": "Failed to reorder accounts" }`.

Front: the sidebar (move up / move down in the account menu) applies the swap locally, sends the whole new
order, and on any error restores the old order and shows a notification with the error text. A 409 means
another tab added or removed an account.

Source: `backend/src/routes/accounts.js` l. 235-250; `services/accountOrder.js`.

## accounts.autodiscover

`POST /api/accounts/autodiscover`. Session. Body `{ "email": string }`, 254 chars at most. Only the address
is read; a `password` in the body is ignored. Nothing is saved: the front pre-fills the Add account form and
the user's save goes through `accounts.create`, which validates as if typed.

Rate limit: 20 requests per minute per user, key `autodiscover:<userId>`.

Responses:

- `200` `AutodiscoverResult`:
  `{ source, domain, imap: { host, port, tls }, smtp: { host, port, tls } | null, username, smtpUsername,
  oauth, provider, oauthAvailable, signIn, microsoftAccount, caldavUrl }`. `tls` is `SSL` or `STARTTLS`. `username` falls back to the full address.
  `smtpUsername` is null unless it differs from `username`. `oauth` is `google`, `microsoft` or null.
  `provider` says the same thing for the front (`google`, `microsoft`, or `imap` when `oauth` is null).
  `signIn` is what to show next: `redirect` (the provider's page), `code` (a code to type at Microsoft), `password`
  (the IMAP/SMTP form) or `unavailable` (Microsoft, which takes no password, and no app here for this kind of
  account); see `specs/api/oauth.md`, "One way in". `oauthAvailable` is `signIn` being `redirect`.
  `microsoftAccount` is `personal` (Outlook.com, Hotmail, Live, MSN), `work` (Microsoft 365) or null. `caldavUrl` is an https URL or null, always
  null when `oauth` is set. `source` is one of `ispdb`, `autoconfig`, `wellknown`, `srv`, `mx`, `mx-ispdb`,
  `guess`.
- `400 { "error": "A valid email address is required" }`: not a string, empty, over 254 chars, no `@` after
  a non-empty local part, whitespace or angle brackets in the local part, or a domain that does not
  normalize.
- `429 { "error": "Too many lookups, try again in a minute" }` with a `Retry-After` header in seconds.
- `502 { "error": "Could not look up the settings for this address" }`: unexpected failure.

Known addresses need no lookup: `gmail.com` and `googlemail.com` are Google, `outlook.com`, `hotmail.com`,
`live.com`, `msn.com` and their usual country variants (`outlook.fr`, `hotmail.co.uk`, ...) are Microsoft (fixed
servers, `source` `ispdb`, nothing fetched). For other domains a hosted mailbox is found by the MX (below;
`*.olc.protection.outlook.com` is Outlook.com, `*.mail.protection.outlook.com` Microsoft 365) or,
when the MX is a filter, by `autodiscover.<domain>` being a CNAME to `autodiscover.outlook.com` (Microsoft 365,
`source` `mx`).

Lookup order (source in brackets): the domain's own `https://autoconfig.<domain>/mail/config-v1.1.xml`
(`autoconfig`), `https://<domain>/.well-known/autoconfig/mail/config-v1.1.xml` (`wellknown`), Thunderbird's
ISPDB `https://autoconfig.thunderbird.net/v1.1/<domain>` (`ispdb`), SRV records `_imaps._tcp`, `_imap._tcp`,
`_submissions._tcp`, `_submission._tcp` (`srv`), the provider behind the lowest-priority MX (Google and
Microsoft 365 by MX name with fixed servers, else the ISPDB for the MX's registrable domain: `mx`,
`mx-ispdb`), then guesses `imap.<domain>` / `mail.<domain>` on 993 SSL and `smtp.<domain>` / `mail.<domain>`
on 587 STARTTLS, choosing the first name that resolves (`guess`). The first three document sources are
requested in parallel and taken in the order autoconfig, wellknown, ispdb. If the chosen source has no SMTP,
the guess supplies it.

Safety rules: every fetch is HTTPS only, through a fetch that refuses private targets unless the instance
allows them, 6 s timeout, 256 KiB cap, XML entities not expanded. Only usable servers are kept: TLS is
`SSL` or `STARTTLS`; authentication, when listed, must include a password mechanism; the host passes the
literal host check; the port passes the instance's port policy; IMAP `SSL` must be on a port ending in 993
and STARTTLS must not (because `imap_tls` is later derived from the port). Among usable servers, implicit
TLS wins over STARTTLS whatever the document order. No server is connected to.

If no source gives an IMAP server (not even a guess that passes the policy) the route answers 400 with the
same "valid email address" error. The front treats any error as "discovery failed" and leaves the form as it
is.

Source: `backend/src/routes/accounts.js` l. 252-276; `services/accountAutodiscover.js`.

## JMAP accounts are read-only

Until the JMAP actions exist (the JMAP plan, lot 8), a request that would write to the mailbox of a
JMAP account answers `400 { "error": "JMAP accounts are read-only for now: this action is not supported yet" }`
before its handler runs, so nothing is written, in the database or on any server: flags (`mail.setRead`,
`mail.setStar`, the bulk forms, `mail.markAllRead`), moves, deletes, archive, spam, copy, snooze, folders
(create, rename, move, delete, empty), labels, unsubscribe, sending and drafts (`mailSend.send`,
`sendReaction`, `answerReadReceipt`, `saveDraft`, `deleteDraft`, `createScheduled`), `mailTransfer.import`,
and `mail.bulkMoveToAccount` (from or to a JMAP account). `rules.run` runs in the background: the engine
refuses the rules of a JMAP account there, the other accounts' run goes on. A request naming
several accounts is refused whole when one of them is JMAP. The list is `JMAP_WRITE_ROUTES` in
`apps/api/src/mail/jmapWriteGate.ts`; the engine refuses the same writes again (`JmapReadOnlyError`), and
inbox rules and the block list do not run on JMAP mail. Reading, search in the synced rows, categories,
pins and mutes work as for IMAP. `accounts.update` on a JMAP account ignores the IMAP and SMTP fields and
never removes its user name (present: Basic, absent: an API token in `auth_pass`); a new password
reconnects it.

## accounts.update

`PUT /api/accounts/:id`. Session. Partial update: only keys present in the body are written. The settings
form sends back what `GET` returned, so every non-secret writable field is also readable.

Writable fields: `name`, `sender_name`, `color`, `icon`, `enabled`, `include_in_unified_inbox`,
`notifications_muted`, `notifications`, `auth_user`, `auth_pass`, `sort_order`, `imap_host`, `imap_port`, `imap_tls`,
`imap_skip_tls_verify`, `smtp_host`, `smtp_port`, `smtp_tls`, `smtp_auth_user`, `smtp_auth_pass`,
`folder_mappings`, `signature_enabled`, `categorization_enabled`, `auto_cc_addresses`, `auto_bcc_addresses`.
Any other key is ignored silently.

Per-field rules: `auth_pass` and `smtp_auth_pass` are encrypted when non-empty (an empty string for
`auth_pass` is stored as is, and for `smtp_auth_pass` becomes null); `smtp_auth_user` and `smtp_auth_pass`
store null for an empty value; `include_in_unified_inbox` and `notifications_muted` must be booleans (the old code coerced any value with
`!!`; the contract refuses a non-boolean with `400 Invalid body: ...`, and the front always sends booleans);
`signature_enabled` must be a boolean; `icon` as above; `auto_cc_addresses`, `auto_bcc_addresses` as above;
`imap_tls` is overwritten from `imap_port` when `imap_port` is present. `sort_order` is accepted as sent
(the sidebar uses `accounts.reorder` instead).

Where it notifies: `notifications` is `all`, `computer` (Web Push, the open pages and the sound of the web), `phone` (the
native apps) or `none`, which is the mute (`notifications_muted: true`); anything else unmutes. The older switch still
works: `notifications_muted: true` mutes, and `false` on a muted account makes it notify everywhere, the app it was
turned on from included (on an account that is not muted it changes nothing). With both keys, `notifications` decides.

Signature: the key `signature` is never written here (signatures are assigned from the library). If it is
present and, once sanitized, equal to the stored one it is ignored; if it differs the request is refused
`409 { "error": "Signatures are now edited in Settings > Signatures. Reload the page to use it.", "code":
"signature_moved" }`. This lets an old cached settings form keep saving unrelated edits.

OAuth-owned accounts (`oauth_provider` set): the server and password fields (`imap_host`, `imap_port`,
`imap_tls`, `imap_skip_tls_verify`, `smtp_host`, `smtp_port`, `smtp_tls`, `auth_pass`, `smtp_auth_user`,
`smtp_auth_pass`) are dropped from the body, so no request can point a sign-in at another server. `auth_user`
stays editable (shared mailboxes) but an empty one is ignored.

A change of the connection needs the password again (see Password and hosts): a stored password is only sent where it
already goes. What counts, for IMAP and SMTP: the host (case, whitespace and trailing dots ignored), the port, the
encryption, the username (an empty one is the address; an empty SMTP one the IMAP one) and turning the certificate check
off. `auth_pass` must then be a non-empty string in the same body, and `smtp_auth_pass` too when the SMTP side changes
and the account has its own SMTP password. Taking that SMTP password off counts as a change as well: SMTP would sign in
with the IMAP one, at a server that may have been set just before. Otherwise `400 { "error": "Type the password again to
change the connection: the stored one is only sent where it already goes", "code": "password_required_for_host",
"password": "imap" | "smtp" }`; `password` says which one is missing. The code keeps its name, from when only the host
counted. A Google or Microsoft account has no password here and is not asked for one. The rule is the one of
an administrator's change of someone's account ([admin-user-accounts](admin.md#admin-user-accounts)).

Responses: `200` the account object; `400` the validation errors above, `No valid fields to update` when no
writable key is present, `Name cannot contain control characters`, `Sender name cannot contain control
characters`, `IMAP: ...` and `SMTP: ...` for host or port; `404 Account not found`; `409` as above; `429` with
`Retry-After` after 20 edits of the connection (or of `enabled`) in a minute, or 15 logins with a typed password in
10 minutes (as `accounts.create`).
Note the old code checks `imap_port` and `smtp_port` for whitelist compliance but a host may be changed
without a port.

Side effects, after the response is sent (fire and forget, errors only logged), serialized per account so a
rapid double toggle cannot run two overlapping disconnect then connect chains:

- `enabled` set to false: disconnect the account's live connection.
- Else, when any of `enabled`, `auth_user`, `auth_pass`, `imap_host`, `imap_port`, `imap_tls`,
  `imap_skip_tls_verify` is in the body and the account is an enabled IMAP one: clear the connect backoff
  (auth failures back off for hours and would leave corrected credentials unused), disconnect, re-read the
  row, connect. SMTP-only edits and cosmetic edits do not reconnect.

Source: `backend/src/routes/accounts.js` l. 85-88, 225-233, 278-303, 318-450; `services/mailPasswordHosts.js`;
`utils/addressList.js`.

## accounts.delete

`DELETE /api/accounts/:id`. Session.

- `200 { "ok": true }`. The row is deleted first (cascading to messages, folders, aliases and scheduled
  sends of the account), then the live connection is dropped in the background so a slow logout does not
  block the response.
- `404 Account not found`; `500 Failed to delete account`.
- `?serverFilters=off` (optional; without it nothing is asked of the mail server, and the answer is as above): once the
  account is gone, also stops the filters and the out-of-office reply Plimail put on the mail server. Plimail's
  script is no longer active, or its include leaves the user's own script, which is otherwise untouched; the script
  stays stored. The answer waits at most 10 s for the server and adds `serverFilters`: `off`, `none` (nothing of
  Plimail's ran), `failed` (they may still run: login refused, server read-only, or a reply known to run there on a
  server that does not answer) or `unknown` (no filters Plimail can reach, and no sign of any). The account is
  removed in every case. `adminAccounts.removeMail` takes and answers the same.

Front: before deleting, the account screen asks `GET /api/mail/scheduled/count?accountId=` (other spec) to warn how
many unsent scheduled messages go with it.

Source: `backend/src/routes/accounts.js` l. 452-469.

## accounts.reconnect

`POST /api/accounts/:id/reconnect`, optional query `wait` (any non-empty value, the front sends `1`).
Session.

An explicit reconnect means "try now": the connect backoff is cleared first, otherwise the button would
answer `ok` while the engine silently skipped the attempt.

- Without `wait`: `200 { "ok": true }` immediately, the attempt runs in the background. The front then
  clears the error locally (`sync_error` and `sync_error_code` to null) and waits for events.
- With `wait`: the previous error is forgotten first (so a "connection already in progress" result reads as
  still connecting, not as the old failure), then the route waits up to 20 s and answers
  `200 { "ok": true, "connection": ... }`:
  - `{ "connection": "connected" }`: the login succeeded (checked every 250 ms; the route does not wait for
    the first folder and INBOX sync, which can take longer than the wait).
  - `{ "connection": "connecting" }`: the wait ran out with the account neither connected nor in error.
    The engine joins a connect already under way and returns at once (#132), so the route keeps looking
    at the engine's health and the account's `sync_error` until the wait is over, instead of answering
    as soon as the engine call returns. The engine keeps retrying.
  - `{ "connection": "failed", "code": <error code>, "error": <raw text> }`: the error recorded on the
    account; `code` falls back to `connection`.
- `404 Account not found`.
- `429 Too many reconnect requests, try again in a minute` with `Retry-After`: more than 20 reconnects a
  minute per user (all accounts together), checked before the account lookup. New.

One reconnect attempt per account runs at a time, and lasts until its connect logs in or fails (at most
the wait). A reconnect asked meanwhile (with or without `wait`) is queued and runs once that attempt is
over; a further one joins the queued attempt. So a click during a long connect is not swallowed by the
engine's join, and many clicks make one extra attempt. With `wait`, the previous error is forgotten when
the queued attempt begins, and the health is read only from then on.

The front uses `wait=1` as "Try again" after an OAuth sign-in whose mailbox refused the connection, and
treats any result other than `failed` as success.

Source: `backend/src/routes/accounts.js` l. 471-490; `services/connectReport.js`.

## accounts.test

`POST /api/accounts/test`. Session. New route: the old backend has none (its front created the account,
then read `sync_error`). The shape is the new frontend's proposal (issue #49, 2026-12-02), which uses it
in the account form and the first-run flow instead of `create` then `reconnect?wait=1` then `delete`.

Tests settings without saving anything: one IMAP login and, when an SMTP server is given, one SMTP AUTH,
both closed at once. No row is written, the engine is not called, no event is emitted.

Body: the connection fields of `accounts.create`, all optional (`email_address`, `imap_host`,
`imap_port`, `imap_skip_tls_verify`, `smtp_host`, `smtp_port`, `smtp_tls`, `auth_user`, `auth_pass`,
`smtp_auth_user`, `smtp_auth_pass`), plus `accountId` (uuid) to test an edit of a saved account: a field
left out is then the saved one, the passwords included (decrypted in memory, never returned). Other
keys are ignored. Effective values: IMAP user `auth_user`, else `email_address`; SMTP user
`smtp_auth_user`, else the IMAP user; SMTP password `smtp_auth_pass`, else the IMAP one; implicit TLS on
any x993 IMAP port, STARTTLS elsewhere (as `create`); `smtp_tls` defaults to `STARTTLS`; an empty or
null `smtp_host` means no SMTP test.

Checks, in order, all before any connection:

- `429 Too many connection tests, try again in a minute` with `Retry-After`: 10 tests per user per
  minute (each one opens two connections to a host the user chose).
- `accountId` not one of the session user's accounts: `404 Account not found` (INV-24).
- An OAuth account: `400 This account signs in with OAuth: use Reconnect to test it`.
- A saved account whose `protocol` is neither `imap` nor `jmap`: `400 Unknown protocol: only imap and jmap
  accounts can be added`; it is never tested as IMAP.
- A JMAP account (`protocol: "jmap"`, or a saved JMAP account): the JMAP probe of `create` (discovery,
  then the session with the credentials), nothing saved. A saved account is tested at its stored session
  URL with its stored secret unless a new one is typed, and that secret goes to the saved host only, also when
  the address redirects; a typed `jmap_session_url` on another host without
  a new secret is `400 { error, code: "password_required_for_host" }`. Answers
  `200 { "ok": true, "protocol": "jmap", "jmap": <result>, "session_url": <url found> | null }`.
- No IMAP host: `400 IMAP host required`.
- With `accountId`, a connection that differs from the saved one while its password is not typed again:
  `400 { error, code: "password_required_for_host", password }`, the rule of `accounts.update` ("Password and hosts").
- Control characters in a user name: `400`.
- No password: `400 Password required`.
- The hosts and ports policy of `create` ("Ports and hosts policy"), same messages (`IMAP: ...`,
  `SMTP: ...`), and `imap_skip_tls_verify: true` refused without the insecure TLS setting (unless the
  saved account already has it, as `update`).
- A body that does not parse: `400 Invalid body: <field> <reason>`.

Then both servers are tried in parallel, each bounded by 20 s (the wait of `reconnect?wait=1`); a probe
that hangs past it answers a timeout. The connection rules are the engine's: the host is resolved once,
every address is checked against the blocked ranges (unless private hosts are allowed), and the client
connects to a checked address with the name only as TLS servername, so a DNS answer that changes between
the check and the connection is not followed; certificates are verified unless insecure TLS is allowed
and the account skips the check; a non-TLS IMAP or SMTP server must upgrade with STARTTLS under the
same rule as a real connection (mail-send.md), and SMTP set to no TLS is refused unless insecure TLS is
allowed. With `SMTP_DISABLED`, the SMTP side contacts nothing and answers
`{ ok: false, code: "connection", error: <the SMTP_DISABLED text> }`.

`200 { "ok": true, "imap": <result>, "smtp": <result> | null }`, whatever the servers said. A result is
`{ "ok": true }` or `{ "ok": false, "code": <error code>, "error": <text> }`: `code` is one of the
account error codes above (`auth_failed` for a rejected login, else `connection`), `error` the server's
text prefixed `IMAP: ` or `SMTP: `, at most 300 characters, with the password masked if a server echoed
it. Neither the body nor a password is ever logged.

Deviation from the proposal: none in the shape. The IMAP probe opens its own client in `apps/api`
(`accounts/probe.ts`) with the rules of the engine's connector, because `@plimail/imap` does not export
the connector; it should move there once it does.

Source: no old route; behaviour of the new frontend's request (issue #49, 2026-12-02 13:24Z and 13:47Z).

## accounts.listAliases

`GET /api/accounts/:id/aliases`. Session. `200` array of alias objects ordered by creation:
`{ id, account_id, name, email, reply_to, signature, signature_id, created_at }`, `signature` sanitized on
read. `404 Account not found`.

Source: `backend/src/routes/accounts.js` l. 492-506.

## accounts.createAlias

`POST /api/accounts/:id/aliases`. Session. Body `{ name, email, reply_to?, signature? }`.

- `200` the created alias row (the DB row, same fields as the list; `reply_to` null when empty).
- `400 Name and email required`; `400 Fields cannot contain control characters` (name, email or reply_to).
- `404 Account not found`.

A `signature` is sanitized and stored, then adopted into the library like for an account (entry named
`Name (email)`), and the response carries `signature_id` and the entry's HTML. An alias with a null
signature sends with its account's signature. The alias address is not checked against the account's
domain and not checked for uniqueness. The order of checks: body validation, then ownership.

Source: `backend/src/routes/accounts.js` l. 508-528.

## accounts.updateAlias

`PUT /api/accounts/:id/aliases/:aliasId`. Session. Body `{ name, email, reply_to?, signature? }`; `name` and
`email` are required on every call (full replace of those three columns).

- `200` the updated alias row.
- `400` as for create.
- `404 Alias not found` (alias missing, or not under this account of this user).
- `409` `signature_moved` (same body as `accounts.update`) when `signature` is present and differs from the
  stored one after sanitizing. `signature` is never written here.

Source: `backend/src/routes/accounts.js` l. 530-550.

## accounts.deleteAlias

`DELETE /api/accounts/:id/aliases/:aliasId`. Session. `200 { "ok": true }`; `404 Alias not found`.

Source: `backend/src/routes/accounts.js` l. 552-560.

## Folders of an account

`GET /api/accounts/:id/folders` is specified in `specs/api/mail-read.md#maillistfolders` (route id
`mail.listFolders`) and is not part of the accounts contract.

## accounts.updateNotificationFolders

`PUT /api/accounts/:id/notification-folders`. Session. Body `{ "folders": string[] }`: the IMAP paths whose
new mail sends a Web Push. Each path is a non-empty string of at most 512 characters, at most 500 paths;
repeats are dropped, order kept. An empty list means no push at all for the account (INBOX included).

- `200` the updated account (same shape as `accounts.update`, with `notificationFolders`).
- `400 { "error": "Invalid folders" }` for a body that is not that shape, `400 Invalid id` for a bad id.
- `404 Account not found`: unknown account or another user's.
- Paths are not checked against the synced folders: a path that does not exist never notifies.

Push rules, in the notifier (`packages/push`): nothing is sent while `PUSH_DISABLED` or `IMAP_READ_ONLY`, for a
muted or disabled account, or for a folder not in the list (all read fresh on every event). INBOX pushes its
alerts (`alertMessages`, INV-23: new unread mail, rules and block list applied). Another folder in the list
pushes the event's `messages` (new to the database and unread; the first sync and backfill list none, so
nothing from them alerts, INV-23) with the same payload. A folder that is not notified does not use the
user's push rate budget. The user's notification rules then apply (`auth.md#authpatchpreferences`): a muted thread never
pushes, an important sender (`notifyVips`) pushes from any folder and in quiet hours
(except from a `\Junk` or `\Trash` special-use folder), quiet hours silence
the rest.

Push payload (JSON, all devices): `title`, `body`, `icon`, `badge`, `url`, `count` (number of messages the push
is about, also the N of the English body `"N new messages"`), `messageId` (only when `count` is 1),
`unreadCount` (INBOX unread of the user; left out when unknown). `count` is new in Plimail: the old backend
sent no such field.

Source: none, new in Plimail (requested by the web on #49). Old behaviour kept as the default:
`backend/src/services/imapManager.js` l. 5130-5195 (INBOX only), `inboxRules.js` l. 346-366.

## accounts.reindex

`POST /api/accounts/:id/reindex`. Session. Starts a full backfill of the account's folders (the "Reindex"
button).

- `200 { "ok": true, "alreadyRunning": boolean }`. When one is already running for the account nothing new
  starts and `alreadyRunning` is true: one this route started, or the walk the engine starts by itself
  after the first INBOX fill of a new account (#122, read from `MailEngine.reindexRunning`).
- `404 Account not found`: unknown account, or account not enabled, or not IMAP.
- `500 Failed to start reindex`.

Source: `backend/src/routes/accounts.js` l. 575-590.

## accounts.setSyncedFolders

`PUT /api/accounts/:id/synced-folders`. Session. New in the new backend (asked on #49 for the first-run
screen): which folders of the account are synced. The old backend synced every folder and had no such
choice, no column and no route.

- **Body.** `{ "paths": string[] }`: the IMAP paths (`MailFolder.path`, as `mail.listFolders` gives them)
  to sync, 1 to 2000 of them, each 1 to 500 characters. Duplicates are ignored. `INBOX` is always synced,
  listed or not.
- **Effect.** Replaces the account's choice: every folder of the account (its `folders` rows) that is not
  in `paths` stops being synced; the listed ones are synced again. A left-out folder is not walked by a
  reindex, not polled with STATUS, not synced on demand nor after a move into it; its message rows stay as
  they are and nothing is deleted on the IMAP server. A folder that appears on the server later is synced
  (the choice stores the folders left out, `folder_sync_exclusions`). A folder taken back in is synced
  right away. The engine reads the choice again before the answer (`reloadSyncSelection`, not in
  MailEngine, one read at a time per account so a slower read never brings back an older choice); a sync
  already running on a folder just left out finishes. The choice follows the folder: `mail.renameFolder`
  moves it to the new path (subtree included), `mail.deleteFolder` drops it, so a folder made later under
  that path is synced.
- `200 { "ok": true }`.
- `400 { "error": "Invalid id" }`: the id is not a UUID. `400 { "error": "paths must be a list of 1 to
  2000 folder paths" }`: missing, empty, too long, or not a list of non-empty strings.
  `400 { "error": "Unknown folder: <path>" }`: a path that is not a folder of the account (the first one).
- `401`. `404 { "error": "Account not found" }`: not an account of the session's user (INV-24).
- **Rollback.** The old backend ignores `folder_sync_exclusions` and syncs every folder again.

Source: none in the old backend (new route, #49). Storage: core migration `0009_folder_sync_exclusions`.

## Address verification

New in the new backend; the old backend had none. `email_address` is free text at `accounts.create`, and a
successful IMAP login proves nothing about it (the user chooses the server). Any feature that grants access by
address (calendar sharing first) must not trust `email_address` alone: it asks
`isVerifiedAddressOf(db, userId, address)` (`apps/api/src/accounts/addressVerification.ts`), or reads the
verified addresses with `verifiedAddressesOf` / `verifiedAddressHolders` from the same file. Aliases
(`account_aliases`) are not verified and must not be used to grant access either.

- **Proof.** A code of 8 digits goes to `email_address` through the instance's **system email** (the admin's
  `system_email_config`), never through the account's own SMTP server: that server is the user's choice and
  would see the code. Plimail reads the code back from the mailbox itself; the user types it when it cannot.
- **By itself.** Adding an account (`accounts.create`, `oauth` sign-in), or correcting the login of one no code was
  ever sent for, starts it in the background: once the account is connected (up to 2 minutes; a refused login
  gets no mail), the code goes out within the send limits. No system email: nothing happens. The answer of the
  route never waits for it nor fails because of it. JMAP accounts (read-only) and disabled ones are left alone.
- **Reading back.** After each send, Plimail searches INBOX, then up to two junk folders (special use first), for
  the random `Message-ID` it sent the mail under: 14 times over 90 seconds, then once a minute for 28 minutes. The
  code in the mail must be the one sent under that `Message-ID`; the address is then verified and that one mail is
  deleted (UIDVALIDITY and `Message-ID` checked before the expunge), with its row. The mail of an
  earlier send proves the address as well, and is deleted too, also when the code was typed meanwhile. A system
  email provider that rewrites the `Message-ID` leaves the code to type. A restart of the server stops the
  reading.
- **`verification`** of an account: `checking` while the first phase runs, `code` when a code is pending and was not
  found (it can be typed), else null. Every change comes with an `accounts_changed` event (`mail`).
- **No alert.** That mail is taken out of `alertMessages` and of the pushes, recognised by its account and its
  whole subject, code included (`accounts/verificationMails.ts`). Other mail of the same moment still alerts.
- **Provider sign-in.** A Google sign-in of a Gmail or Workspace address, a Microsoft work account whose address is
  the `email` claim with `xms_edov`, and a personal Microsoft account at outlook, hotmail, live or msn prove the
  address: verified with no mail. Any other goes through the code.
- **Which address.** The code goes to the address in the compared form, never to the text it was read from: what is proven
  is what was written to. A domain with a character a URL would stop at (`/`, `:`, `?`, `#`, `%`, brackets) is no address.
  Addresses compare in one form, computed in one place (`normalizeAddress`): an ASCII
  local part and an IDNA (ASCII) domain, both lower case. An address with a non-ASCII local part, spaces,
  quotes or a list cannot be verified (`invalid_address`).
- **How long.** A proof holds while the account's `email_address` is byte for byte the one the code was
  sent to, and for 365 days; then `verified` turns false and the user verifies again.
- **Tries.** A code is valid 30 minutes and allows 5 tries. A try is taken (atomically) before the code is
  compared, and every write to the pending code is conditional on the code read, so parallel requests never
  compare more than 5 codes. After the fifth wrong code the pending code is dropped.
- **Sends.** Counted per user and per address in a log that outlives the account (removing and adding it
  again starts no new budget): one per minute for a user and an address, 10 an hour and 20 a day per user,
  5 an hour per address whoever asks, and 200 an hour for the whole instance (sign-up may be open: many
  accounts must not turn the system email into a flood of outside addresses). Then, in memory, 30 an hour
  per client address (IPv6 by /64), across users; it is checked after the others, so only a send that goes
  out uses it. A send the system email could not attempt (`503`) is not counted in the log.
- **Storage.** `email_account_verifications` and `address_verification_sends` (migration
  `0050_account_address_verifications`): one proof row per account (`ON DELETE CASCADE`) with the normalized
  address, the account's address as it was, `verified_at`, an HMAC of the pending code (key derived from
  `ENCRYPTION_KEY` for this use only), its expiry and the tries; the send log, one row per code sent, kept a
  day. The code itself is never stored.
- Accounts created before this have `verified: false` until their user verifies them.

## accounts.sendVerification

`POST /api/accounts/:id/verification`. Session. No body. Sends a new code to the account's address.

- `200 { "sent": true, "expires_at": ISO timestamp }`.
- `400 { "error": "This account has no valid address", "code": "invalid_address" }`.
- `401`. `404 { "error": "Account not found" }` (INV-24).
- `409 { "error": "This address is already verified", "code": "already_verified" }`.
- `429 { "error": "Too many codes sent; wait before asking for another", "code": "verification_rate_limited" }`
  with `Retry-After` (seconds): one of the send limits above.
- `502 { "error": "The code could not be sent", "code": "verification_send_failed" }`: the system email
  server refused it.
- `503 { "error": "Address verification needs the system email, which is not set up", "code":
  "system_email_unavailable" }`, also while `SMTP_DISABLED` is on.

Source: none in the old backend (new route).

## accounts.confirmVerification

`POST /api/accounts/:id/verification/confirm`. Session. Body `{ "code": string }` (1 to 32 characters;
spaces and dashes are ignored).

- `200 { "verified": true }`, also when the address is already verified.
- `400 { "error": "This code is not the right one", "code": "verification_code_invalid", "attempts_left":
  number }`. `400 { "error": "Invalid body: ..." }` for a missing code.
- `401`. `404 { "error": "Account not found" }` (INV-24).
- `409 { "error": "No code is pending for this address; send a new one", "code": "verification_not_pending" }`:
  none sent, expired, or sent to another address.
- `429 { "error": "Too many wrong codes; send a new one", "code": "verification_attempts" }`: the fifth wrong
  code, or a try after it; the pending code is dropped.

Source: none in the old backend (new route).
