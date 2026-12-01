# System API

Three unauthenticated, read-only routes the frontend calls outside `/api/<domain>`: a liveness probe, the
running version, and the update check. They are defined directly in `backend/src/index.js` in the old
backend (l. 219-233), not in a router file. Contract: `packages/contract/src/api/system.ts`.

All three need no session. `health` and `version` are also reachable by a screen-locked session, like `auth/unlock`, `auth/logout` and
`auth/me` (see `auth.md`, "Screen lock gate"); `update` is not. They are `GET`, so the
CSRF guard does not apply. Errors are never produced by the route itself; an unexpected failure is the
generic `500 { "error": string }`.

## system.health

`GET /api/health`. No session. `200 { "status": "ok" }`.

Front: `BackupSettings.jsx` polls `/api/health?_=<timestamp>` after a restore and reads only `response.ok`
(a refused connection or a non-2xx answer means "down"); the body is ignored. Any query string is ignored.

Rewrite (INV-12): the body also carries `accounts`, one entry per enabled account
`{ accountId, connected, idling, mode, lastSyncAt, lastError, problem? }` read from `MailEngine.health`, and
`status` is `"degraded"` instead of `"ok"` when any account has a `problem`: it is not connected, it has a
`lastError`, it is IDLE-capable and persistent (`mode: "idle"`) but not idling, or it has had no successful
sync for 10 minutes (an account that never synced counts from the start of the process). `mode` is `null`
until the engine reports it. The answer stays `200` and the route stays session-free: the restore screen
polls `response.ok`, so a monitor must read `status`. Every degraded answer is also logged as a warning.

Source: `backend/src/index.js` l. 219.

## system.version

`GET /api/version`. No session. `200 { "version": string, "sha": string }`. `sha` is the build commit, or
`"dev"` when the build did not set it.

Front: `AdminPanel.jsx` l. 5566 (About tab) shows both fields; on any failure it shows an em dash for each.

Source: `backend/src/index.js` l. 220.

## system.update

`GET /api/update`. No session. `200 { "current": string, "latest": string | null, "url"?: string,
"updateAvailable": boolean, "disabled": boolean }`.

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
