# System API

Three unauthenticated, read-only routes the frontend calls outside `/api/<domain>`: a liveness probe, the
running version, and the update check; plus `diagnostics.report`, the one session route here (last section). They are defined directly in `backend/src/index.js` in the old
backend (l. 219-233), not in a router file. Contract: `packages/contract/src/api/system.ts`.

All three need no session. `health` and `version` are also reachable by a screen-locked session, like `auth/unlock`, `auth/logout` and
`auth/me` (see `auth.md`, "Screen lock gate"); `update` is not. They are `GET`, so the
CSRF guard does not apply. Errors are never produced by the route itself; an unexpected failure is the
generic `500 { "error": string }`.

## system.health

`GET /api/health`. No session. `200 { "status": "ok" }`. While a [restore](admin.md#adminbackuprestore) writes, that is the
whole answer, to anyone, given without the database.

Front: `BackupSettings.jsx` polls `/api/health?_=<timestamp>` after a restore and reads only `response.ok`
(a refused connection or a non-2xx answer means "down"); the body is ignored. Any query string is ignored.

Rewrite (INV-12): `status` is `"degraded"` instead of `"ok"` when any enabled account has a `problem`: the
engine reports one (`AccountHealth.problem`: reconnects keep failing, an error, no sync for too long, or an
IDLE-capable account found not idling on several health checks in a row), it has a `lastError`, it is not
connected, or it has had no successful sync for 10 minutes (an account that never synced counts from the
start of the process). The engine's text is the `problem` reported. `idling` alone is not a problem: it is
false for a moment whenever a command runs, and a polled account (`mode: "poll"`) never idles. The answer stays `200` and the route stays session-free: the restore screen and the Docker health
checks poll the HTTP code, and a monitor reads `status`. A degraded answer is also logged as a warning: when what is
wrong changes, and again after a minute at most, however many ask.

Without a session (or with a locked one) the body is only `{ "status": "ok" | "degraded" }`. The per-account
detail is raw engine state (`lastError` can name internal hosts and quote server replies), so it is withheld
from anonymous callers and from non-admin users alike. It is added as `accounts`, one entry per enabled
account `{ accountId, connected, idling, mode, lastSyncAt, lastError, problem?, bodyIndex?, semantic?,
statusFreshness? }` read from
`MailEngine.health` (`mode` is `null` until the engine reports it), only when:

- the session is unlocked and its user is an admin (re-read from the database), or
- the request carries `Authorization: Bearer <token>` equal to the `HEALTH_TOKEN` environment variable
  (compared in constant time; the token is off when the variable is unset or empty). This lets a monitor
  read the detail without a session. The token must have at least 32 characters: a shorter one makes the
  process refuse to start with an explicit error (unset it to turn the feature off). Failed Bearer attempts
  are limited to 10 per minute per client address (`clientAddress()`, in memory); past that, the address gets
  the plain `{ "status" }` answer even with the right token, until the window ends. A right token is not
  counted.

`bodyIndex` is the progress of the background body indexer of the account (the IMAP engine's
`bodyIndexProgress`, absent when the engine has none): `{ state, filled, total, skipped }`. `total` counts the
account's messages the indexer may fill (not deleted, not in Drafts, Trash or Junk), `filled` those of them
with a stored body, `skipped` those it left out for good (larger than `PLIMAIL_BODY_INDEX_MAX_BYTES`, gone
from the server, an empty answer, repeated failures). `state` is `running`, `paused` (the user was active in
the last seconds or a sync of the account runs), `backoff` (the engine backs the account's connections off),
`done` (nothing left to fill) or `off` (`PLIMAIL_BODY_INDEX=0`, or not started). A poll-only account has no
queue (it holds no connection between its polls): its bodies are filled during each poll, on the poll's own
connection once the poll's sync is done, at most `PLIMAIL_BODY_INDEX_POLL_BODIES` bodies (10) and
`PLIMAIL_BODY_INDEX_POLL_MS` (15 s) per poll, the pass ending 40 s after the poll started at the latest (a
body that has a pass to itself and is still not fetched at its end, three times, is set aside for a day so
the others go first; it is not counted in `skipped`, a slow server does the same to any body); its
`state` is `running` while bodies remain and `done` once none does, and `bodyIndex` is absent until its first
poll. The counts are refreshed by the indexer, not read on each call. It never makes the account degraded.

`semantic` is the progress of the semantic indexer for the account (specs/search-semantic.md): `{ state,
filled, total }`, `filled` messages of `total` having a vector. `state` is `running`, `paused` (a search runs, or
the body indexer still has the message), `done`, `off` (`PLIMAIL_SEMANTIC=0`) or `unavailable` (no model files,
or the runtime failed to load: search is then full-text only). Absent when the instance has no semantic indexer.
It never makes the account degraded.

`statusFreshness` says whether every folder of the account has a recent successful STATUS (the IMAP engine's
`statusFreshness`, absent when the engine has none or has not checked the account yet): `{ folders, stale,
neverObserved, oldestAgeMs, boundMs }`. Of the `folders` selectable folders the account syncs, `stale` have
had no successful STATUS within their bound, `neverObserved` none at all, and `oldestAgeMs` is the age of the
oldest last successful STATUS (null when no folder has one). The bound comes from the STATUS cadence the
engine measured for the account (packages/imap/SPEC.md rule 76): INBOX, asked every cycle, gets
`max(180 s, 3 cycles)`, the other folders `max(their fixed allowance, 2 rotations)` (`boundMs`); before a
cadence is measured, the fixed allowances. A folder is judged from when the engine started watching the
account or first saw the folder, whichever is later, and not before `max(bound, 10 minutes)` from the start of
the watch, so a restart or a new folder is not reported. A healthy account always has `stale: 0`. The engine
checks every minute and logs a warning when an account goes from none to some stale folders. It never makes
the account degraded.

Remote DAV accounts (address books, specs/api/address-books.md#periodic-sync, and calendars,
specs/api/calendar.md) are checked under the same rule: `status` is `"degraded"` when one has a `problem`,
that is its last sync stored an error (`error: <lastError>`), or no sync went through for three of its
intervals (15 minutes for CardDAV, `interval_min` for CalDAV; one that never synced counts from the start of
the process): `no successful sync recently`. With `accounts`, the detail adds `davAccounts`, one entry per
CardDAV and CalDAV account of every user `{ accountId, kind: "carddav" | "caldav", lastSyncAt, lastError,
problem? }`. There is no connection state: each sync is its own set of requests.

With `accounts` too, `https: { proxySilent, plainHttp }`: what the requests of signed-in people showed in the last 24
hours, in this process, when `APP_URL` is https. `proxySilent`: their browser is on HTTPS and no
`X-Forwarded-Proto: https` came (a proxy to configure, or `TRUST_PROXY_HOPS=0`). `plainHttp`: a browser uses Plimail
over plain HTTP, other than on the machine itself. Each is also logged once per process. Neither makes the answer
degraded. The administration shows them in « État du serveur ».

Neither the front nor `deploy/` reads anything but the HTTP code.

Source: `backend/src/index.js` l. 219.

## system.version

`GET /api/version`. No session. `200 { "version": string, "sha": string }`. `sha` is the build commit, or
`"dev"` when the build did not set it. It is empty for a request with neither a session nor the `HEALTH_TOKEN`: the
exact build of a server that is behind is of use to an attacker only.

Front: `AdminPanel.jsx` l. 5566 (About tab) shows both fields; on any failure it shows an em dash for each.

Source: `backend/src/index.js` l. 220.

## system.update

`GET /api/update`. No session. `200 { "current": string, "latest": string | null, "url"?: string,
"updateAvailable": boolean, "disabled": boolean }`.

- A request with neither a session nor the `HEALTH_TOKEN` gets the disabled form, whatever the setting.
- Update check disabled (operator setting): `{ current, latest: null, updateAvailable: false, disabled: true }`,
  with no `url`.
- Otherwise `latest` is the newest release tag without its leading `v` (null until a check has succeeded),
  `url` is the release page, and `updateAvailable` is true when `latest` is a higher version than `current`.
- The server checks the release feed at most once per cache window and keeps the last good answer when a
  check fails; the browser never talks to the release feed. The route never fails: on an unexpected error
  it answers the same shape as the disabled form but with `disabled: false`.

Front: `Sidebar.jsx` l. 563 shows a banner when `updateAvailable`; a non-OK answer or a network error is
ignored.

Source: `backend/src/index.js` l. 223-228; `backend/src/services/updateCheck.js` l. 46-66.

## diagnostics.report

`POST /api/diagnostics/report`. Session. Body `{ salt? }`, `salt` being 16 to 64 hex characters. Contract
`DiagnosticsReportBody` in `packages/contract/src/api/system.ts`.

The server half of the report that Réglages > Système lets the user copy into a bug report. The old backend
had it (`routes/diagnostics.js`, `services/diagnosticsReport.js`: an allowlist, then a PII scrub); the web
shipped without it and built a browser-only report. The rewrite keeps the principle: the answer is built from
an explicit list of fields, never by dumping rows and stripping.

`200`:

- `generatedAt`, `salt` (the one used: the caller's, or one drawn when the body has none).
- `server`: `version`, `sha` (first 12 characters), `node` (the runtime version), `uptimeSeconds`.
- `database`: `ok` (a `SELECT 1` answered), `latencyMs` (null when it did not), `migrations` `{ count, latest }`,
  the migrations bundled with this build (all are applied at start, so a running server has them).
- `totals`: `accounts`, `folders`, `messages` (cached rows not deleted) and `pendingFlagPushes` (flag changes
  not yet confirmed by IMAP), the sums of the per-account numbers below.
- `accounts`: the caller's own accounts only, in the order of the settings list. Each has `ref`, `provider`,
  `authType`, `enabled`, the engine's `state`, `mode`, `connected`, `idling`, `problem` (a boolean: the engine's
  text can quote a server), `syncErrorCode` (the stored code), `recentErrors` (a count per error code over the
  last 10 errors this process kept for the account: the same ring as `sync.status`), `lastSyncAgeSeconds`
  (engine time, else the stored one), `folders`, `messages`, `pendingFlagPushes`. A disabled account reports
  `state: "stopped"` and no engine detail.

**What never leaves.** No address, account name, host, IP, username, user id, account id, folder name,
subject, sender, error text or secret. Accounts are named by `ref = HMAC-SHA256(key = salt, message = account
id)`, hex, first 10 characters: it is stable inside one report, differs between reports (another salt), and
cannot be reversed to an id. The web computes the same `ref` for the accounts of its half of the report with
the salt it sent, so the two halves line up. `provider` is a coarse label from the OAuth provider or the IMAP
host (`gmail`, `outlook`, `icloud`, `yahoo`, `fastmail`, `purelymail`, `zoho`, `proton`; `imap` for any other
host, `unknown` without one): the host itself is never returned. The test suite plants known values (address,
host, name, password, ids) and asserts that none appears in the answer.

**Errors.** `400` for a salt that is not 16 to 64 hex characters; `401` without a session; `429` when the
user asks more than 6 times in a minute (in memory, per user; the report runs a few counting queries).
A locked session is refused like the rest of `/api`. CSRF applies (it is a `POST`).

**Front.** `DiagnosticsGroup` sends a fresh `salt` per report and merges the answer into the text. When the
call fails the browser part is still produced, with a line saying the server part is unavailable.
