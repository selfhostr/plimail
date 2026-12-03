# API: CalDAV task lists (V1.1)

Scope: `/api/tasks`, the tasks (VTODO) of the user's CalDAV accounts, read and written through
`packages/tasks`. The accounts are the calendar accounts (`/api/calendar/accounts`, specs/api/calendar.md):
there is no separate task account.

Source: none. The old backend had no tasks (no VTODO anywhere in `backend/src`, no task route in
`frontend/src/utils/api.js`). These routes are new, additive, and called by no frontend today. Their shapes
follow the `Task` model of `packages/tasks`.

## Conventions

- Auth: session cookie, else `401 { "error": "Not authenticated" }`. Writes need `X-Requested-With`.
- Errors are `{ "error": string }`, some with a `code`: `conflict` (409), `caldav_read_only` (503).
- Nothing is stored locally: every read asks the server (discovery for the lists, a full listing for the
  tasks of a list). Fine for the size of a task list; a cache with the incremental sync of `packages/tasks`
  is a later step.
- Ids are opaque: `<CalDAV account id>.<base64url of the address on the server>`, for a list and for a task.
  Ownership (INV-24): an id is resolved through the CalDAV account of the session's user. The address is
  http(s), on that account's server origin, without credentials, query, fragment or control character. A list
  id must be a task list the account's discovery lists; a task id must not end with `/` and must sit directly
  in such a list. The lists found are kept 5 minutes per account in the API process (`tasks.listLists`
  refreshes them); an address not among them asks the discovery once more before answering. Otherwise, or
  malformed: `404 { "error": "Not found" }`, and no request leaves for that address. The client also sends the
  password to that origin only.
- Reads (`tasks.listLists`, `tasks.listTasks`) are limited to 60 per user and minute:
  `429 { "error": "Too many requests, try again in a minute" }` with `Retry-After` (seconds).
- Every task route asks the CalDAV server, and each answer may be buffered up to its cap (25 to 50 MB): at
  most 2 of them run at once per user, shared with the address book routes that ask a server
  (`apps/api/src/addressBooks/davSlots.ts`). The next one waits for a slot, it is not refused.
- Text inputs refuse control characters (`\x00`-`\x1f`, `\x7f`) with a 400, except `description`, which
  keeps line breaks: CRLF becomes LF, and LF is the only control character let through.
- Host policy: the calendar's (same transport, same `allow_private_hosts` rule, pinned IP).
- Writes carry the `etag` the client read. The task is read again first; a different etag is a
  `409 { "error": "This task changed on the server: reload the list and try again", "code": "conflict" }`,
  nothing sent. The write itself goes with `If-Match` (create: `If-None-Match: *`); a 412 is the same 409.
  Any other refusal or network failure: `502 { "error" }`.
- Writes edit the object as read: what Plimail does not model (alarms, X- properties, overridden instances,
  other clients' parameters) goes back unchanged. The recurrence rule is read-only.

### Task writes switched off

Tasks live on CalDAV servers, so `CALDAV_READ_ONLY` covers them (specs/api/calendar.md, "Calendar writes
switched off"): `createList`, `createTask`, `updateTask`, `completeTask` and `deleteTask` answer
`503 { "error": "Calendar writes are turned off on this server (CALDAV_READ_ONLY).", "code": "caldav_read_only" }`
after the ownership check and before any request. `packages/tasks` asserts the verb again before its transport.

### Shapes

`TaskList`: `{ id, accountId, accountName, name, color: string|null, readOnly }`.

`Task`:

```json
{
  "id": "…",
  "listId": "…",
  "etag": "\"v3\"",
  "uid": "a1b2",
  "summary": "Call the garage",
  "description": null,
  "start": null,
  "due": { "value": "2026-12-05", "dateOnly": true, "tzid": null },
  "status": "NEEDS-ACTION",
  "completed": null,
  "priority": 1,
  "categories": ["car"],
  "parentUid": null,
  "rrule": null,
  "messageId": "abc@example.org"
}
```

Dates: `value` is `YYYY-MM-DD` when `dateOnly`, else `YYYY-MM-DDTHH:MM:SS` with a trailing `Z` for UTC; a
date-time with neither `Z` nor `tzid` is floating. `completed` is UTC. `priority` 1 (highest) to 9, or null.
`messageId` links a mail by its Message-ID (no angle brackets).

Task input (all optional on update): `summary` (1-1000, required on create), `description` (max 20000, null
or empty clears), `start`, `due` (`{ value, dateOnly, tzid? }` or null), `status` (`NEEDS-ACTION`,
`IN-PROCESS`, `COMPLETED`, `CANCELLED`), `priority` (1-9 or null), `categories` (max 50, each 1-100),
`parentUid`, `messageId` (angle brackets dropped). A status change resets `completed`: set to now when the new
status is `COMPLETED`, removed otherwise. A field left out keeps its value.

---

## tasks.listLists

`GET /api/tasks/lists`. 200 `{ lists: [TaskList], errors: [{ accountId, accountName, error }] }`: the
calendars of every CalDAV account that accept VTODO (a server that does not say accepts everything). An
account that fails (no answer, 401, another origin) is listed in `errors` and the others still answer. The
error is the CalDAV client's message; anything unexpected is logged and shown as `Could not read the task lists`.

## tasks.createList

`POST /api/tasks/lists`. Body `{ name, accountId?, color? }`: `name` 1-100 characters (trimmed, no control
character), `accountId` the CalDAV account (uuid; may be left out when the user has exactly one), `color`
`#RRGGBB` or null. 201: the new `TaskList`, as the server lists it afterwards.

- Account: resolved among the session user's CalDAV accounts (INV-24); another user's or unknown:
  `404 { "error": "Not found" }`, no request sent. Without `accountId`: no account,
  `400 { "error": "Add a CalDAV account first" }`; several, `400 { "error": "Choose the account of the new list" }`.
- `CALDAV_READ_ONLY`: `503` with `code: "caldav_read_only"` after the account check, before any request
  (`packages/tasks` asserts the verb again).
- On the server: discovery of the account's calendar home, then `MKCALENDAR` (RFC 4791 5.3.1) of
  `<home>/<new uuid>/` with `displayname`, `supported-calendar-component-set` = `VTODO` only, and the Apple
  `calendar-color` when given. A server that answers `405` or `501` gets the extended `MKCOL` (RFC 5689)
  with the same properties and `resourcetype` collection + calendar. Same transport and host policy as the
  other task routes (origin-bound credentials, pinned IP, `allow_private_hosts`).
- The home is then listed again and the new list read from it, so `name`, `color` and `readOnly` are what
  the server keeps. A server that does not list it as accepting VTODO:
  `502 { "error": "The CalDAV server made the list but does not offer it for tasks" }` (the collection stays
  on the server). Any other refusal or network failure: `502 { "error" }`.
- The new list joins the lists known for the account, so its id resolves at once.

## tasks.listTasks

`GET /api/tasks/lists/:id/tasks`. 200 `{ tasks: [Task], invalid: number }` sorted by summary; objects of the
list that are not tasks (events) are left out; `invalid` counts objects that could not be read. Unknown or
foreign list, or a list the server says is gone: 404. Server failure: 502.

## tasks.createTask

`POST /api/tasks/lists/:id/tasks`. Body: task input with `summary`. No summary: `400 { "error": "A task needs a title" }`.
201: the `Task` (its `etag` is null when the server rewrote it). 404, 409, 502, 503 as in Conventions.

## tasks.updateTask

`PUT /api/tasks/items/:id`. Body: task input plus `etag`. 200: the `Task`. Unknown, foreign, or no longer a
task on the server: 404. 409, 502, 503 as in Conventions.

## tasks.completeTask

`POST /api/tasks/items/:id/complete`. Body `{ etag }`. 200: the `Task` plus `advanced`. A recurring task
moves to its next instance (`advanced: true`, status back to `NEEDS-ACTION`, dates moved, a `COUNT` decreased);
otherwise it is completed now (`advanced: false`). Errors as for the update.

## tasks.deleteTask

`DELETE /api/tasks/items/:id?etag=`. 200 `{ ok: true }`. Already gone on the server counts as deleted when
the etag check passed. 404, 409, 502, 503 as in Conventions.
