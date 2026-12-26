# API index and common conventions

The HTTP API the new backend must serve so the existing frontend works unchanged. This file is the entry
point: it lists the domain specs, states the rules every route shares, and maps each route file of the old
backend to the spec that covers it. Each domain spec has a matching zod contract in
`packages/contract/src/api/`; the WebSocket is in [ws.md](ws.md) (`packages/contract/src/ws.ts`) and the
cross-cutting rules in [invariants.md](invariants.md).

`packages/contract/src/contract.test.ts` keeps the contract honest: no two routes share an id or a
method and path, every `spec` field points at an existing file and heading, and no two modules export the
same name.

## Domains

Every route has a `## <route id>` heading in its spec and one entry in the contract.

| Spec                                               | Contract                  | Scope                                                                                   | Level      |
| -------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------- | ---------- |
| [api/auth.md](api/auth.md)                         | `api/auth.ts`             | `/api/auth`, `/api/totp`, `/api/passkeys`, OIDC read routes, session, request chain     | V1         |
| [api/accounts.md](api/accounts.md)                 | `api/accounts.ts`         | `/api/accounts`: mail account CRUD, aliases, reconnect, order                           | V1         |
| [api/mail-read.md](api/mail-read.md)               | `api/mail-read.ts`        | folders, counts, message lists, threads, bodies, attachments, search                    | V1         |
| [api/mail-actions.md](api/mail-actions.md)         | `api/mail-actions.ts`     | flags, move, delete, spam, snooze, folders, sync                                        | V1         |
| [api/mail-send.md](api/mail-send.md)               | `api/mail-send.ts`        | send, drafts, scheduled sends, read receipts, signature images                          | V1         |
| [api/signatures.md](api/signatures.md)             | `api/signatures.ts`       | the signature library                                                                   | V1         |
| [api/calendar.md](api/calendar.md)                 | `api/calendar.ts`         | `/api/calendar`                                                                         | V1         |
| [api/contacts.md](api/contacts.md)                 | `api/contacts.ts`         | `/api/contacts` and the CardDAV server                                                  | V1         |
| [api/contact-groups.md](api/contact-groups.md)     | `api/contact-groups.ts`   | `/api/contact-groups`: named sets of the user's contacts                                | V1         |
| [api/admin.md](api/admin.md)                       | `api/admin.ts`            | `/api/admin`: users, invites, sign-in settings, backup, system email                    | V1         |
| [api/system.md](api/system.md)                     | `api/system.ts`           | `/api/health`, `/api/version`, `/api/update`                                            | V1         |
| [api/address-books.md](api/address-books.md)       | `api/address-books.ts`    | `/api/address-books`: remote CardDAV address books (new, no old route)                  | V1.1       |
| [api/tasks.md](api/tasks.md)                       | `api/tasks.ts`            | `/api/tasks`: CalDAV task lists (new, no old route)                                     | V1.1       |
| [api/promotions.md](api/promotions.md)             | `api/promotions.ts`       | `/api/promotions`: the Promotions folder of each account                                | V1.1       |
| [api/categories.md](api/categories.md)             | `api/categories.ts`       | `/api/categories`: category sources, Recategorize                                       | V1.1       |
| [api/ai.md](api/ai.md)                             | `api/ai.ts`               | `/api/ai/settings`, `/api/ai/run`: the assistant of the new frontend, off by default    | new        |
| [api/chat.md](api/chat.md)                         | `api/chat.ts`             | `/api/chat`, `/api/admin/chat`: team chat of an organisation (new, no old route)        | new        |
| [api/chat-profile.md](api/chat-profile.md)         | `api/chat-profile.ts`     | `/api/chat/profiles`, `/api/chat/photos`: chat photo of a member, chat only             | new        |
| [api/chat-decorations.md](api/chat-decorations.md) | `api/chat-decorations.ts` | `/api/chat/decorations`: the frame around an avatar, free choice, and address to member | new        |
| [api/chat-presence.md](api/chat-presence.md)       | `api/chat-presence.ts`    | `/api/chat/presence`: what each chat member shows (online, away, dnd, offline)          | new        |
| [api/v1-1-empty.md](api/v1-1-empty.md)             | `api/v1-1-empty.ts`       | routes of V1.1 and removed features the frontend still calls                            | V1.1-empty |
| [ws.md](ws.md)                                     | `ws.ts`                   | the `/ws` socket and its events                                                         | V1         |
| [invariants.md](invariants.md)                     | none                      | rules the engine and API must hold                                                      | V1         |

Shared schemas (`ErrorBody`, `CodedErrorBody`, `OkBody`, `BinaryBody`) live in `packages/contract/src/common.ts`.

## Conventions

- **Format.** JSON in, JSON out, UTF-8. A handful of routes answer binary (attachments, ZIP, `.eml`,
  images, backup) or no body (`204`, `302`); each says so.
- **Errors.** Every `4xx` and `5xx` is `{ "error": string }`. Some routes add a machine-readable `code`
  (`{ "error", "code" }`) that the frontend branches on; those codes are listed per route. The text is
  shown to the user as is on several screens, so keep it. The frontend turns any non-OK answer into an
  `Error` carrying `status` and `code`.
- **Auth.** A route is `session` (cookie, `401 { "error": "Not authenticated" }` without one) or `none`.
  Admin routes also check `is_admin` in the database (`403 { "error": "Admin access required" }`). A
  session in screen-lock state gets `423 { "error": "Locked", "locked": true }` everywhere except a few
  paths. Details and the request chain are in [api/auth.md](api/auth.md#request-chain). API tokens
  (`Authorization: Bearer`) are V1.1.
- **CSRF.** Every `POST`, `PUT`, `PATCH` and `DELETE` needs an `X-Requested-With` header (any value; the
  frontend sends `Plimail`), otherwise `403 { "error": "Missing required X-Requested-With header" }`.
  `GET`, `HEAD` and `OPTIONS` pass. Browser navigations (OAuth and OIDC redirects, downloads opened with a
  link) are `GET`s.
- **Identifiers.** Entity ids are uuids; a malformed one is a `400` before any lookup (or a `404`, as
  each route says).
- **`uid` is a string.** IMAP uids and other `BIGINT` columns arrive as decimal strings (`"4211"`, not
  `4211`). Counts computed in SQL (`::int`) are numbers. Timestamps are ISO 8601 UTC strings with
  milliseconds, or `null`. `JSONB` columns arrive parsed.
- **`null` versus absent.** The contract reproduces the old backend exactly: a nullable column is sent as
  `null`, never dropped; an optional field is omitted when the old code omitted it. Contract objects are not
  strict (`z.object`): they validate what the frontend reads, and extra fields are tolerated. Do not
  "tidy" a `null` into an absent field or an empty string; the screens test for it.
- **Malformed JSON.** A body sent as `application/json` that does not parse answers
  `400 { "error": "Invalid JSON body" }` before any validation or lookup, on every route that reads a
  JSON body. The old backend answered `500 { "error": "Internal server error" }` (its error handler ignored
  the parser's status). Intended: bad input is a `400`, never a `500` (e2e/diff/explained.ts, Errors).
  Source: `backend/src/index.js:235-238` (error handler); new code in `apps/api/src/route.ts` (`readJsonBody`).
- **NUL characters.** A U+0000 in a path param, a query value or key, or any string or key of a JSON body
  (raw JSON bodies included, binary uploads excepted) is refused before the handler runs, as the route's
  usual answer to invalid input: by default `400 { "error": "Invalid <part>: <field>: NUL character not
  allowed" }`, or the route's own message (some answer a malformed id with their `404`). Postgres cannot
  store NUL in text or jsonb, so such input used to fail as a `500`. Source: `apps/api/src/route.ts`
  (`nulPath`); test: `apps/api/src/nulInput.test.ts` (every route).
- **Limits.** JSON bodies are capped at 1 MB on auth routes; the larger limits for send and import are
  per route (`413 { "error": ... }`).

### V1.1 convention: reads are empty, writes are refused

The frontend ships unchanged and keeps calling features that are not in V1. Those routes exist and never
answer `500` or a framework `404`. The full rules and the per-route answers are in
[api/v1-1-empty.md](api/v1-1-empty.md); in short:

- **Reads answer empty**, in the old shape with nothing in it (`[]`, `{ "providers": [] }`, ...), because
  screens map over the fields without a guard.
- **Writes answer `404 { "error": "Not available in this version", "code": "not_available" }`.**
- **Exceptions**, each marked in its route: `409` for `pgp.addKey`, `302`
  redirects for the browser navigations (`/auth/oidc/*`; the OAuth account sign-in is real, [api/oauth.md](api/oauth.md)), `200` empty for the two real PGP
  routes.
- Nothing is stored: no table, no event, no job.

Removed features (`ai`, `secure-messages`) follow the same convention. The old AI routes
stay removed; the new frontend's assistant has its own routes in [api/ai.md](api/ai.md).

## Coverage of the old backend

Route files mounted in the old `backend/src/index.js` (l. 177-212) and the spec that covers each. "Routes"
counts the `router.<method>` handlers of the file; all of them have a spec section and a contract entry,
checked against the contract when this table was written.

| Mount                                        | Old file                                       | Routes             | Covered by                                                                                                                                                                                                                  |
| -------------------------------------------- | ---------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/auth`                                  | `auth.js`                                      | 29                 | [auth.md](api/auth.md)                                                                                                                                                                                                      |
| `/api/auth/oidc`, `/auth/oidc`               | `oidc.js`                                      | 6                  | [auth.md](api/auth.md) (`oidc.*` read routes), [v1-1-empty.md](api/v1-1-empty.md) (`oidc.start`, `oidc.callback`)                                                                                                           |
| `/oauth`                                     | `oauth.js`                                     | 7                  | [oauth.md](api/oauth.md) (5), [v1-1-empty.md](api/v1-1-empty.md) (2)                                                                                                                                                        |
| `/api/integrations`                          | `integrations.js`                              | 3                  | [oauth.md](api/oauth.md) (2), [v1-1-empty.md](api/v1-1-empty.md) (1)                                                                                                                                                        |
| `/api/accounts`                              | `accounts.js`                                  | 13                 | [accounts.md](api/accounts.md) (12), [mail-read.md](api/mail-read.md) (1)                                                                                                                                                   |
| `/api/mail`                                  | `mail.js`                                      | 39                 | [mail-read.md](api/mail-read.md) (15), [mail-actions.md](api/mail-actions.md) (24)                                                                                                                                          |
| `/api/mail-transfer`                         | `mailTransfer.js`                              | 3                  | [mail-transfer.md](api/mail-transfer.md) (export, import, check), [v1-1-empty.md](api/v1-1-empty.md) (exportSelection)                                                                                                      |
| `/api/mail`                                  | `send.js`                                      | 5                  | [mail-send.md](api/mail-send.md)                                                                                                                                                                                            |
| `/api/mail`                                  | `readReceipts.js`                              | 2                  | [mail-send.md](api/mail-send.md)                                                                                                                                                                                            |
| `/api/mail`                                  | `draft.js`                                     | 4                  | [mail-send.md](api/mail-send.md)                                                                                                                                                                                            |
| `/api/mail`                                  | `scheduled.js`                                 | 17                 | [mail-send.md](api/mail-send.md)                                                                                                                                                                                            |
| `/api/search`                                | `search.js`                                    | 2                  | [mail-read.md](api/mail-read.md)                                                                                                                                                                                            |
| `/api/admin/backup`                          | `backup.js`                                    | 5                  | [admin.md](api/admin.md) (6, `prepare` is new)                                                                                                                                                                              |
| `/api/admin`                                 | `admin.js`                                     | 21                 | [admin.md](api/admin.md)                                                                                                                                                                                                    |
| `/api/totp`                                  | `totp.js`                                      | 4                  | [auth.md](api/auth.md)                                                                                                                                                                                                      |
| `/api/passkeys`                              | `passkeys.js`                                  | 8                  | [auth.md](api/auth.md)                                                                                                                                                                                                      |
| `/api/api-tokens`                            | `apiTokens.js`                                 | 4                  | [api-tokens.md](api/api-tokens.md)                                                                                                                                                                                          |
| `/api/rules`                                 | `rules.js`                                     | 7                  | [v1-1-empty.md](api/v1-1-empty.md)                                                                                                                                                                                          |
| `/api/block-list`                            | `blockList.js`                                 | 3                  | [v1-1-empty.md](api/v1-1-empty.md)                                                                                                                                                                                          |
| `/api/contacts`                              | `contacts.js`                                  | 7                  | [contacts.md](api/contacts.md)                                                                                                                                                                                              |
| `/api/contact-groups`                        | `contactGroups.js`                             | 8                  | [contact-groups.md](api/contact-groups.md)                                                                                                                                                                                  |
| `/api/calendar`                              | `calendar.js`                                  | 17                 | [calendar.md](api/calendar.md)                                                                                                                                                                                              |
| `/api`                                       | `ai.js`, `aiMessages.js`, `aiWritingStyle.js`  | 17                 | [v1-1-empty.md](api/v1-1-empty.md) (removed)                                                                                                                                                                                |
| `/api`                                       | `categories.js`                                | 7                  | [categories.md](api/categories.md) (but `categories.aiClassify`: [v1-1-empty.md](api/v1-1-empty.md)), [mail-read.md](api/mail-read.md) (`mail.categoryCounts`), [mail-actions.md](api/mail-actions.md) (`mail.setCategory`) |
| `/api/sender-favicons`                       | `senderFavicons.js`                            | 1                  | [sender-favicons.md](api/sender-favicons.md)                                                                                                                                                                                |
| `/api/signature-images`                      | `signatureImages.js`                           | 2                  | [mail-send.md](api/mail-send.md)                                                                                                                                                                                            |
| `/api/signatures`                            | `signatures.js`                                | 5                  | [signatures.md](api/signatures.md)                                                                                                                                                                                          |
| `/api/secure-messages`, `/api/s`             | `secureMessages.js`, `secureMessagesPublic.js` | 9                  | [v1-1-empty.md](api/v1-1-empty.md) (removed)                                                                                                                                                                                |
| `/api/pgp`                                   | `pgp.js`                                       | 12                 | [v1-1-empty.md](api/v1-1-empty.md)                                                                                                                                                                                          |
| `/api/sieve`                                 | `sieve.js`                                     | 7                  | [v1-1-empty.md](api/v1-1-empty.md)                                                                                                                                                                                          |
| `/api/diagnostics`                           | `diagnostics.js`                               | 1                  | [system.md](api/system.md#diagnosticsreport)                                                                                                                                                                                |
| `/carddav`, `/.well-known/carddav`           | `carddav.js`                                   | 3 + WebDAV methods | [contacts.md](api/contacts.md) (`dav.ts`)                                                                                                                                                                                   |
| `/api/health`, `/api/version`, `/api/update` | `index.js` (inline)                            | 3                  | [system.md](api/system.md)                                                                                                                                                                                                  |
| `/ws`                                        | `services/websocket.js`                        | 22 events          | [ws.md](ws.md)                                                                                                                                                                                                              |

### Gaps found and how they were closed

- `/api/health`, `/api/version`, `/api/update`: called by the frontend, defined inline in `index.js`, and
  in no spec (the V1.1 file said "other specs"). Closed: [api/system.md](api/system.md) and `api/system.ts`.
- `GET /auth/oidc/:slug/start` and `/callback`: described in prose in `auth.md` only. Closed: `oidc.start`
  and `oidc.callback` in `v1-1-empty.md` and its contract.
- `GET /api/api-tokens/self`: not called by the frontend, and in no spec. Closed: `apiTokens.self` in
  [api/api-tokens.md](api/api-tokens.md) and its contract.
- CardDAV (`/carddav/...`) does not fit `RouteContract` (WebDAV methods, XML and vCard bodies, Basic auth), so
  it has its own module, `packages/contract/src/dav.ts` (`davRoutes`), checked by `contract.test.ts` like the others.
- Every path the frontend calls through `utils/api.js` (245 `request()` calls) and its raw `fetch()` calls
  matches a contract route (checked by comparing method and path, ignoring parameter names).
- Every event the old backend broadcasts, and every `case` in `useWebSocket.js`, has a section in
  [ws.md](ws.md) and a schema in `ws.ts`.
