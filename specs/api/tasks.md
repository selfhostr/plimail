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
- Writes edit the object as read: what Plimail does not model (other alarms, X- properties, overridden
  instances, other clients' parameters) goes back unchanged. Only the properties of a field the body changes
  are rewritten.

### Task writes switched off

Tasks live on CalDAV servers, so `CALDAV_READ_ONLY` covers them (specs/api/calendar.md, "Calendar writes
switched off"): `createList`, `renameList`, `deleteList`, `createTask`, `updateTask`, `completeTask` and
`deleteTask` answer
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
  "rrule": "FREQ=WEEKLY;INTERVAL=2;BYDAY=TH",
  "messageId": "abc@example.org",
  "reminderMinutes": 15,
  "sortOrder": 2048
}
```

Dates: `value` is `YYYY-MM-DD` when `dateOnly`, else `YYYY-MM-DDTHH:MM:SS` with a trailing `Z` for UTC; a
date-time with neither `Z` nor `tzid` is floating. `completed` is UTC. `priority` 1 (highest) to 9, or null.
`messageId` links a mail by its Message-ID (no angle brackets).

Three fields map to properties other clients share:

- `rrule`: the RRULE value without its name, as ical.js writes it back (`FREQ=WEEKLY;INTERVAL=2;BYDAY=TH`),
  or null. Any rule another client wrote is read as is.
- `reminderMinutes`: a reminder that many minutes before `due` (0 is at the due time), or null. It is one
  VALARM: the first whose TRIGGER is a duration with `RELATED=END`, zero or negative
  (`TRIGGER;RELATED=END:-PT15M`). Alarms at an absolute time, relative to the start, or after the due
  date are another client's: they read as no reminder and are never changed.
- `sortOrder`: the manual order among the tasks of a list, smaller first, from `X-APPLE-SORT-ORDER`
  (what Apple Reminders and tasks.org write), or null. A value that is not a safe integer reads as null.

Task input (all optional on update): `summary` (1-1000, required on create), `description` (max 20000, null
or empty clears), `start`, `due` (`{ value, dateOnly, tzid? }` or null), `status` (`NEEDS-ACTION`,
`IN-PROCESS`, `COMPLETED`, `CANCELLED`), `priority` (1-9 or null), `categories` (max 50, each 1-100),
`parentUid`, `messageId` (angle brackets dropped), `rrule` (max 500, null stops the repeat), `reminderMinutes`
(integer 0 to 525600, a year; null removes it), `sortOrder` (integer; null removes it). A status change resets
`completed`: set to now when the new status is `COMPLETED`, removed otherwise. A field left out keeps its value.

- `rrule` written: the parts of RFC 5545 3.3.10, each once (`FREQ`, `UNTIL`, `COUNT`, `INTERVAL`, `BY*`,
  `WKST`), `FREQ` one of `DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`, `INTERVAL` and `COUNT` 1 to 9999, not both
  `COUNT` and `UNTIL`. Each BY part only where its frequency takes it (RFC 5545 table, narrower for
  `BYMONTH`): `BYMONTH` 1-12 YEARLY only (ical.js does not keep to it in a MONTHLY rule, and no Plimail
  screen writes it elsewhere), `BYDAY` everywhere, `BYMONTHDAY` ±1-31 except WEEKLY, `BYYEARDAY` ±1-366 and `BYWEEKNO` ±1-53 YEARLY only,
  `BYSETPOS` ±1-366 next to another BY part; `BYDAY` ordinals only MONTHLY (±1-5) and YEARLY (±1-53, none with
  `BYWEEKNO`); no `BYHOUR`, `BYMINUTE`, `BYSECOND`; 31 values at most per part. Otherwise
  `400 { "error" }` with one of `Invalid repeat rule`, `A repeat rule needs a FREQ`,
  `A task repeats daily, weekly, monthly or yearly`, `A repeat rule takes COUNT or UNTIL, not both`,
  `A <freq> rule cannot use <PART>`.
- `UNTIL` has the value type of the start (else due) date (RFC 5545 3.3.10): a date (`20261231`) for an
  all-day task, a date-time (`20261231T090000Z`) otherwise; the other kind is
  `400 { "error": "UNTIL must be a date, like the start or due date" }` (or `... a date and time ...`). A
  date-time in UTC or with a `tzid` takes an `UNTIL` in UTC (`20261231T080000Z`), a floating one a floating
  `UNTIL` (`20261231T090000`); else `400 { "error": "UNTIL must be in UTC (ending in Z), as the start or due
  date has a time zone" }` or `... must be a floating time (no Z), like the start or due date`. Also checked
  when an update changes that kind of the date (date to date-time, floating to zoned, or the reverse) under
  a kept rule.
- Completing a repeating task that moves to its next instance removes the `ACKNOWLEDGED` of its `VALARM`s
  whose `TRIGGER` is a duration (RFC 9074): they move with the task and have not rung for the new instance.
  An absolute alarm (`TRIGGER;VALUE=DATE-TIME`, another client's) keeps its `ACKNOWLEDGED`: its time does not
  move, and clearing it would ring a past alarm again at once.
- A rule that never gives a date is refused: a `BYMONTHDAY` none of the `BYMONTH` months has (31 February),
  or, walked from the task's start (else due) date, no instance (`FREQ=DAILY;INTERVAL=7;BYDAY=MO` from a
  Tuesday, the first Monday of April between the 15th and the 21st):
  `400 { "error": "This repeat rule gives no date to repeat on" }`. The walk is bounded: 50 000 candidate
  days, 75 ms (the clock read at every candidate, as one can cost milliseconds, and at each candidate year a YEARLY rule lays out, so a
  rule whose candidates are dear, `FREQ=YEARLY;BYSETPOS=-366;BYDAY=MO,...,SU;BYMONTH=1,...,12`, is
  refused within about 80 ms instead of holding the event loop for seconds) and 400 years past the start.
  The candidate and year bounds give that 400; the time bound gives
  `400 { "error": "This repeat rule takes too long to work out" }`. Which bound stops a rule with no date
  first can depend on the load of the server, so a client reads both as "refused". A rule that ends by its
  own `COUNT` or `UNTIL` is fine.
  A rule equal to the one read is not checked (another client's `FREQ=HOURLY` sent back unchanged passes).
  A new rule on a task with neither `start` nor `due` (after the write):
  `400 { "error": "A repeating task needs a start or due date" }`. Only the RRULE is replaced: RDATE,
  EXDATE and overridden instances stay.
- `reminderMinutes` set without a `due` (after the write): `400 { "error": "A reminder needs a due date" }`.
  Setting it rewrites the TRIGGER of the reminder alarm (its other properties stay; its `ACKNOWLEDGED` goes,
  RFC 9074, as it has not rung at the new time), or adds `BEGIN:VALARM` with a new `UID`,
  `ACTION:DISPLAY`, `DESCRIPTION` the summary and the trigger. Null removes that one alarm.
- A write that removes `due` and leaves `reminderMinutes` out removes the reminder too; one that leaves
  neither `start` nor `due` and leaves `rrule` out removes the repeat too. A value the body gives wins
  (and gets the 400 above).
- `sortOrder` is written as `X-APPLE-SORT-ORDER:<n>`.
- These checks run before anything is sent: a 400 reaches no server.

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

## tasks.renameList

`PUT /api/tasks/lists/:id`. Body `{ name, color? }`: `name` 1-100 characters (trimmed, no control character),
`color` `#RRGGBB` to set the Apple `calendar-color`, null to remove it, left out to keep it. 200: the `TaskList`
as the server lists it afterwards (same `id`).

- The id resolves as in Conventions (INV-24): another user's, off the account's server, or not a task list
  of the account: `404 { "error": "Not found" }`, nothing sent to that address.
- `CALDAV_READ_ONLY`: `503` with `code: "caldav_read_only"` after the id check, before any request.
- The account's discovery runs again (the lists held are refreshed). The list gone: 404. A list the server
  says this login cannot write (`current-user-privilege-set` without write):
  `409 { "error": "The CalDAV server does not let this account change this list", "code": "read_only_list" }`.
- On the server: `PROPPATCH` (RFC 4918 9.2) of the list with `displayname`, and `calendar-color` set or
  removed. A property the server refuses in its multistatus:
  `502 { "error": "The CalDAV server did not rename the list: displayname (403 Forbidden)" }`; any other
  refusal or network failure, `502 { "error" }`.
- A list that also takes events is a calendar: renaming it renames that calendar everywhere.

## tasks.deleteList

`DELETE /api/tasks/lists/:id`. 200 `{ ok: true }`: the list and every task in it are deleted on the server.

- Id, `CALDAV_READ_ONLY` and read-only list: as for `tasks.renameList` (404, 503, 409 `read_only_list`).
- A list whose collection takes anything but VTODO (also VEVENT, or a server that does not say, which means
  every component) is a calendar: deleting it would delete its events.
  `409 { "error": "This list is also a calendar with events: delete it from the calendar app", "code": "calendar_list" }`,
  nothing deleted. Only a list made for tasks alone (as `tasks.createList` makes them) is deleted.
- On the server: `DELETE` of the collection (RFC 4918 9.6.1), no etag precondition (a collection has none
  that every server honours). Already gone (404, 410) counts as deleted. Any other refusal or network
  failure: `502 { "error" }`.
- The list leaves the lists held for the account, so its id answers 404 at once.
- No rule keeps the last list or a "default" one: the old backend had no tasks to copy a rule from, and a
  user without a task list can make one (`tasks.createList`). The front asks for a confirmation (it shows how
  many tasks go with the list).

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
otherwise it is completed now (`advanced: false`). Errors as for the update, plus: a rule (another client's,
or one whose dates moved) that gives no next instance within the bounds of the walk above,
`400 { "error": "This repeat rule gives no date to repeat on" }` (or `takes too long to work out` past the
time bound; `Invalid repeat rule` for an `INTERVAL` over 9999, as one step of ical.js costs as many days),
nothing written. Every expansion runs under
that budget (candidates and time, one budget for the whole completion), so no rule can hold the API.

- The next instance keeps to the months and days of its rule: its `BYMONTH` and `BYMONTHDAY`, or, for a
  MONTHLY or YEARLY rule with no day part (`BYDAY`, `BYMONTHDAY`, `BYYEARDAY`, `BYWEEKNO`), the day of the
  anchor (and, YEARLY without `BYMONTH`, its month), as RFC 5545 3.3.10 takes what the rule does not say
  from DTSTART. ical.js breaks them in a few cases, and such an instance is skipped (an RDATE is kept):
  `FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29` gives 2028-02-29, not 2026-03-01; `FREQ=YEARLY` from 2028-02-29
  gives 2032-02-29, not 2029-03-01 (ical.js moves 29 February to 1 March); `FREQ=YEARLY;BYMONTH=2,3` from a
  31 January gives 31 March, not 3 March; `FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYMONTHDAY=29` from 2026 gives
  no date (none of 2026, 2030, ... is a leap year), so the 400 above.
- A MONTHLY rule with `BYMONTH` (another client's: Plimail refuses to write one) never lands outside its
  months, but ical.js may skip one of them: `FREQ=MONTHLY;BYMONTH=4;BYMONTHDAY=30` from 2026-01-06 gives
  2027-04-30 (ical.js gives 2026-01-30 first, skipped, then misses April 2026).

## tasks.deleteTask

`DELETE /api/tasks/items/:id?etag=`. 200 `{ ok: true }`. Already gone on the server counts as deleted when
the etag check passed. 404, 409, 502, 503 as in Conventions.
