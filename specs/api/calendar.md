# API: calendar (CalDAV client, events, invitations)

Scope: everything under `/api/calendar`, V1. Contacts and CardDAV are in `contacts.md`. No WebSocket
event is emitted by any calendar route or service (see "WebSocket" below).

Source root of the old backend: `backend/src/` of the reference clone. Line numbers below are from
`routes/calendar.js` unless another file is named.

## Conventions

- Auth: session cookie. Every route is behind `requireAuth`; without a session, or if the user row is gone:
  `401 { "error": "Not authenticated" }` (`middleware/auth.js` 4-23).
- Errors are `{ "error": string }`, sometimes with a machine `code` the front switches on:
  `conflict`, `read_only`, `no_sender`, `not_organizer`, `not_organizer_time`, `no_caldav`,
  `mail_password_host`, `mail_password_confirm`, `gone`, `busy`, `bad_attendee` (front: `components/calendar/*`, `invitations.js`).
  `bad_attendee` is new: the old routes dropped the code `eventInput` computed and sent only the message; the
  front reads no such code, so the extra field is harmless.
- `:id` and `:eventId` must be UUIDs, else `404 { "error": "Not found" }` before the handler runs (l. 39-41).
  A well-formed id that is not the user's gives `404` too (never 403).
- Ids in bodies (`calendarId`, `accountId`, `mailAccountId`) are checked with the same UUID regex.
- **Decision (V1):** bodies are checked against the contract types before the handler runs, so a field of the
  wrong JSON type is a 400 even where the old code ignored or coerced it (`updateAccount { name: 5 }`,
  `updateCalendar { visible: null }`, a numeric `lang`), and a body error wins over the 404 of an unknown
  calendar or event and over the 503 of `CALDAV_READ_ONLY`. The front always sends the documented types.
  Exceptions kept lenient on purpose: `scope` (any string for zod; the routes refuse a value they do not know
  with `400 { error: "Unknown scope", code: "scope_unsupported" }`) and the search `q` (length checked after the
  trim).
  A malformed `:id` or `:eventId` is still the `404 Not found` of the old router, answered before any body
  error. An attendee that is not an object with a string `email` is `400 Invalid attendee address` (code
  `bad_attendee`), as in the old route, not `Invalid attendees`.
- Calendar data lives on a remote CalDAV server. Plimail keeps a local copy (the raw iCalendar text plus
  `etag`, `uid`, `range_start`, `range_end`) refreshed by a background sync. Reads come from the local copy;
  writes go to the server first (guarded by the stored etag) and are stored locally only once it accepted them.

### Date, time and time zone formats returned to the front

All produced by expansion (`services/icalEvents.js` 334-353, 355-441):

| Field          | Timed event                                                                                                | All-day event                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `start`, `end` | UTC instant, ISO 8601 with `Z` and milliseconds (`2026-03-04T09:00:00.000Z`)                               | plain date `YYYY-MM-DD`; `end` is exclusive (a one-day event ends the next day) |
| `timezone`     | the event's own IANA name (or the VTIMEZONE id) it was written in, else `null` for a floating or UTC event | `null`                                                                          |
| `allDay`       | `false`                                                                                                    | `true`                                                                          |

- Floating times (no zone) are read in the `tz` query parameter's zone when given and valid, else as UTC.
- The server never converts to the viewer's zone: the front formats the UTC instant itself and uses
  `timezone` only to show or edit the event in its own zone.
- On input (POST/PATCH): timed `start`/`end` are anything `Date.parse` accepts (the front sends ISO UTC);
  all-day `start`/`end` must match `YYYY-MM-DD`. `timezone` must be a name `Intl` knows (max 100 chars).
- `recurrence.until` is a plain date `YYYY-MM-DD` in both directions (day of the last occurrence, in the
  event's zone).
- `recurrenceId` (an occurrence's id): `YYYY-MM-DD` for all-day; for timed, the occurrence's wall clock in
  the series' zone as `YYYY-MM-DDTHH:mm:ss`, or UTC with a trailing `Z` when its zone differs from the series'
  or there is no series. Accepted shape on input: `^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}Z?)?$`.

### Recurrence: expanded on the server

`GET /events` returns **occurrences, not series**. The server parses each stored iCalendar object with ical.js,
expands RRULE, RDATE, EXDATE and RECURRENCE-ID overrides over the requested window, and returns one entry per
occurrence. The front never expands anything. Details:

- Overrides (exceptions) come first, then the series' own occurrences in order. A CANCELLED override removes
  its occurrence. An override carries the series' `recurrence` rule so editing "all" from it shows the rule.
- Occurrence entry: `id = "<eventId>:<recurrenceId or ''>"`, `eventId`, `recurrenceId` (null for a single
  event), `isRecurring`, `recurrence` (`{freq, interval, until, count}` or null), `recurrenceCustom` (true when
  the rule is one the form cannot express: several RRULEs, RDATE, BYDAY other than the start's weekday, a
  freq outside DAILY/WEEKLY/MONTHLY/YEARLY, any other rule part).
- Safety budgets: at most 20000 iterations per series, 60000 steps per resource and window, 400 days maximum
  window. A series that exceeds its budget returns what it had, or is skipped with a warning (the response
  is never a 500 for one bad event).
- Reproducing the limits and the "custom" rule is part of the contract: the front hides the recurrence form
  when `recurrenceCustom` is true.

### iMIP (invitations by mail)

Two paths deliver invitations, chosen per CalDAV account by probing the server once an hour
(`services/calendarInvites.js` 21-31, `caldavClient.js` `schedulingInfo`):

- **Server schedules** (RFC 6638 `calendar-auto-schedule`): the event is saved with an ORGANIZER the server
  knows and the server mails attendees. `mode = 'server'`. Plimail sends nothing; on an answer it asks the
  server not to also reply (`Schedule-Reply: F`) because Plimail mails the REPLY.
- **Server does not schedule**: Plimail mails an RFC 6047 message itself, `mode = 'mail'`, from the user's own
  mail account (SMTP) for the organizer address. Content-Type `text/calendar; method=...` via nodemailer
  `icalEvent`, plus an `invite.ics` attachment; plain-text body with title, when, where, description.
- Methods: `REQUEST` (new invitation `kind:'invite'`, or `kind:'update'` when the event already had
  attendees and its content changed), `CANCEL` (to removed attendees, or to all when deleting), `REPLY`
  (attendee answer to the organizer). `CANCEL` sets STATUS:CANCELLED and increments SEQUENCE. Alarms are
  stripped from every outgoing object. An edit that changes nothing attendees see (reminder only, same time
  written another way) sends no update (`inviteContent`).
- Subject labels come from the request (`mailLabels`, keys `invite update cancel accepted declined tentative
  when where`, `{title}` placeholder, max 200 chars, no CR/LF), falling back to English. `lang` (`^[a-zA-Z-]{2,20}$`,
  default `en`) and `timezone` (default `UTC`) format the "when" line.
- A mail failure does not fail the write: the HTTP status is still 200 and the body carries
  `inviteError` (+ `inviteErrorCode`, e.g. `no_sender`) next to `invitesSent`. With sending switched off
  (`SMTP_DISABLED`, see [mail-send](mail-send.md#sending-switched-off-smtp_disabled)) nothing is mailed and the code is `smtp_disabled`.
- **Reading an invitation from a mail**: see `calendar.listInvitations`. The message list does not carry the
  invitation: sync only records where a `text/calendar` or `application/ics` part is (`inviteParts.js`
  detectInviteParts, max 256 KiB per part, max 2 parts, `text/calendar` first); the object is fetched from IMAP
  on demand by `calendar.listInvitations`. The message detail route of the mail package also exposes the
  `invite` field produced by the parser (mail-read spec); this spec only covers the calendar side.
- **Catch-up of old mail** (`catchUpInvites`, background): messages of the last 30 days with no recorded
  invitation are probed by fetching the raw source, at most 100 per run. A message whose size known to the
  database (stored attachment sizes plus the stored text and HTML bodies; there is no `messages.size`
  column) is over 2 MB is never fetched: it is marked as "not an invitation" at once. A fetched source over
  2 MB gets the same mark.
- **Answering from a mail** is `calendar.replyInvitation` (same route whether the invite came from mail or
  from the calendar). The mail bar in the reader (`MailInviteBar.jsx`) finds its invitation in the list
  `GET /invitations` by `messageIds`, so opening a mail triggers no extra request.

### CalDAV sync (client only)

Plimail is a CalDAV **client** of external servers (Nextcloud, MDaemon, etc.). Details in
`services/caldavSync.js`, `services/caldavClient.js`:

- A timer ticks every 60 s and syncs accounts whose `last_sync_at` is older than `interval_min` (5..1440,
  default 15), three at a time. First sync is started in the background after an account is added.
- Per calendar: skip when the server's `ctag` is unchanged; otherwise list etags, fetch only changed events
  by multiget (batches of 100), delete local rows the server no longer lists (only rows older than the sync's
  start), write `ctag` last. Events removed by the user in the last hour are tombstoned so a concurrent sync
  does not resurrect them.
- Calendar home discovery (up to a dozen requests) is cached per account for 24 h, redone on manual sync or
  when the cached home fails (404/410).
- A calendar the server stops listing is deleted locally only if its own URL answers 404/410; otherwise it is
  kept and an error is recorded. Calendars on another origin are not synced (the password is only sent to the
  origin of the account's server URL) and produce an error message.
- Errors are joined with `; ` into `caldav_accounts.last_error`, shown as `lastError`.
- Auth schemes: Basic and Digest are handled (`caldavClient.js` `digestHeader`). Redirects max 5, response
  size limits 10 MiB per response, 50 MiB per listing, 25 MiB per event data.
- SSRF: the server URL host is validated (`hostValidation`, admin policy `allowPrivateHosts`); plaintext http
  is only accepted for a private address when private hosts are allowed. Rechecked on every connection.

### Calendar writes switched off (`CALDAV_READ_ONLY`)

New in this backend (the old one has no such switch); asked for the shadow run, which
serves real accounts and must not change their calendars. `CALDAV_READ_ONLY` set to anything but empty, `0` or
`false` switches every CalDAV/WebDAV write to a remote calendar server off. It is read at each use, and fails
closed. Reads (`GET`, `HEAD`, `OPTIONS`, `PROPFIND`, `REPORT`) are untouched, so sync and the shadow comparison
work; any other verb (`PUT`, `DELETE`, `MOVE`, `MKCALENDAR`, `PROPPATCH`, `POST`, ...) counts as a write.

- **One point of control**: `assertCaldavMethodAllowed` (`packages/calendar/src/readOnly.ts`) is called first
  in the one request function of the CalDAV client (`caldavClient.ts`, redirect hops included) and first in
  the network transport (`pinnedFetch` in `apps/api/src/calendar/transport.ts`), so an injected transport is
  never reached either. It throws `CaldavReadOnlyError` (`code: "caldav_read_only"`) before any lookup or
  socket. `packages/calendar/src/readOnly.arch.test.ts` fails on any write verb written elsewhere in the
  calendar code or any other path to the network.
- **Answer**: the routes that write refuse before any lookup or local write, so no local copy diverges from the
  server: `503 { "error": "Calendar writes are turned off on this server (CALDAV_READ_ONLY).", "code":
  "caldav_read_only" }`. Refused: `calendar.createEvent`, `calendar.updateEvent` (including a move and an
  attendee's local-only edits), `calendar.setEventReminders`, `calendar.deleteEvent`, `calendar.replyEvent`, and `calendar.replyInvitation`
  for an invitation that sits in a calendar. A mailed invitation is still answered by mail (when
  `SMTP_DISABLED` allows it); writing it into a calendar is refused and reported as `calendarError`. A write
  that gets past the route check is still refused by the client and answers the same 503.
- **Not affected**: account and calendar settings (`addAccount`, `updateAccount`, `updateCalendar`, `syncAccount`,
  `removeAccount`, `setReminderDefaults`), which change only the local database or read from the server; the internal CardDAV server
  ([contacts](contacts.md)), which writes only to the local database and never contacts a remote server.

### Create keys

An app that lost the answer of a creation cannot tell whether the event is there. `calendar.createEvent`,
`contacts.create` ([contacts](contacts.md#contactscreate)) and `addressBooks.createContact`
([address books](address-books.md#addressbookscreatecontact)) take the header of a send, `X-Idempotency-Key`: here a
UUID, one per item, made by the app and sent again with every retry. New in V1. It is optional: without it nothing
changes. Another value than a UUID is a 400 (letter case does not count). Code: `apps/api/src/create/keys.ts`.

**Whether the server takes it**: `auth.me` says `createKeys: true`. An older server leaves the field out and ignores the
header, so two calls make two items there: an app reads the field before it sends a creation again by itself.

**The same key again** answers as the first call did, with the same item (`invitesSent` and `inviteError` included; a
contact as it is now), and creates and mails nothing. Otherwise 409, with a `code`:

- `busy`: another try with this key is running, or a sync of the account is. The app sends the same request again a little
  later.
- `create_changed`: the item exists, made by this key with another content, and was left as it is. `id` is the event,
  contact or card (absent when the key made an item of another kind): the app updates it with what the person
  wrote last. When the event is now wanted on another account and the update says `other_account`, and only then, the app
  deletes it and creates it there with a new key. Until that creation is known to be done, the app remembers that the
  event was deleted: it creates it at the next save, and says that it is in neither calendar yet.
  The phone apps keep it past their end ([an event being moved](../mobile-offline.md#an-event-being-moved)).
- `create_gone`: the item was made, then deleted. The app says so; a new key creates it again.

Rules:

- Same content: the calendar or book, the texts (their ends and kind of line break aside), the times as instants, the
  recurrence, the addresses of the guests in any order, the reminder and the colour; for a contact every field. Left out,
  as two tries may differ there: the names of the guests, `lang`, `mailLabels`, and `timezone` unless the event is a timed
  series. Absent, null and empty are the same.
- The key is the user's. The same one from somebody else is another key: it creates their own item and says nothing of
  the first.
- **On the server**: the UID, so the name of the file, is derived from the user and the key under a key of the instance.
  It is never the key itself, which reaches no address, file name or iCalendar text. With `If-None-Match: *` the calendar
  or contact server refuses a second item by itself, even when the row below is gone.
- **In the database**: table `create_keys` (migration `0111_create_keys`), one row per key, with a hash of the content under
  a key of the instance (never the text) and what was reached: `claimed`, `sent` (the write left: the item may be
  there), `stored`, `mailing`, `done`, `gone`. One statement gives the key to one try, for 5 minutes from its last step, in
  one process or several.
- **After a lost answer** (`sent`), the next try first reads the address on the server, then syncs the account and looks
  for the UID (a server may name the file itself), and only then writes. When the item is there it ends the first
  creation, guests included, whatever its own content; then it answers, `create_changed` if that differs.
- **Guests** get one invitation. A try that failed after the event was stored leaves it to the next one. One that stopped
  while the mail was leaving is not repeated: the answer is a 200 with `inviteErrorCode: "check_sent"`.
- A refusal (4xx) of the calendar or contact server frees the key, unless an earlier try had no answer.
- A key is remembered 30 days after its first use; the old ones of a user go with each new one, and all with the user. A
  key used again later: the server still has the item, and what it said is no longer known, so `create_changed`.
- The item is looked for on the server before it is said to be missing. A calendar or book that could not be read does not
  say so: `busy` while a sync of the account runs, else 502 with the error, and the key is kept. Only the calendar or book
  of the first try counts: another one of the account that fails, or a broken event beside it, holds nothing up.
- Limits: an item moved by another program to a calendar or book that cannot be read counts as missing. An item stored
  without an answer, then deleted by another program than Plimail before the retry, is made again.

### CardDAV

There is no CardDAV client in the old code (the `0027` migration columns `source`, `external_url` exist but no
route or service uses them). CardDAV is **server only**: see `contacts.md`.

### WebSocket

None of the calendar routes or services emit a WebSocket event. The front refreshes by polling and by
re-fetching: the invitation list every 5 minutes, on tab visibility, and 15 s after the mail `sync_complete`
window event (`hooks/useInvitationWatch.js`); events after every write and after a `conflict`.

## Port notes for issue #20 (phase 1, "portés depuis le code existant")

Logic to port as it is (algorithms, same inputs and outputs, then retested against the examples here):

- `services/icalEvents.js` (1236 lines): expansion, `buildEvent`, `applyEdit` (scope this/all, series shift,
  exceptions kept), `seriesMarkers`, `occurrenceOnly`, `removeOccurrence`, `itipObjects`, `setReply`,
  `setInviteReply`, `replyMessage`, `mergeInvite`, `itipMessage`, `resourceInfo`, `vtimezoneBlock`, step budgets.
  Uses `ical.js` (already named in PLAN.md). Pure, no I/O: port first.
- `services/calendarInbox.js` (`invitations`, `publicInvitation`): pure, port as is.
- `services/calendarSearch.js`: fold, candidate selection, `searchOccurrence`, `bySearchOrder`. The SQL
  fragment (`SQL_SEARCHABLE`, `translate` with accent table, `ILIKE ... ESCAPE`) depends on Postgres; keep the
  behaviour (case and accent insensitive, unfolded lines, unescaped `\,`), rewrite the query with Kysely.
- `services/inviteParts.js`: pure, port as is.
- `services/caldavClient.js`: WebDAV/CalDAV client (PROPFIND, REPORT, PUT, MOVE, DELETE, Digest, discovery,
  scheduling probe, redirect and origin checks). Port as is; it has no DB access.
- `services/caldavSync.js`: port the algorithm; replace `query()` with Kysely and the globals (`homes`,
  `syncing`, `removed`) with an object owned by the package.
- `services/calendarInvites.js`: `planInvites`, `mailLabels`, `mailItip`, `whenText` port as is; SMTP goes
  through `packages/smtp` instead of `smtpTransport.js` / `outgoingMail.js`.
- `services/mailInvites.js`: rewrite the engine seam: the old code calls `engine.fetchMultipleAttachments`
  of the IMAP manager; the new code needs a `MailEngine` method for "fetch parts of one message" (decision:
  `mailEngine.ts` is frozen; see open questions).
- Routes: re-implement in Hono with zod; the per-route SQL is small. Keep the read-then-write ordering
  (server first, local second) and the 409/sync-on-conflict behaviour.

Needs adaptation, not a straight port: `services/ownership.js` (`findOwnedAccount`), `encryption.js` (same
AES-256-GCM format), `connectionPolicy.js`, `hostValidation.js`, `accountAutodiscover.js`,
`mailPasswordHosts.js`, `rateLimiter.js` (`consume`): owned by other packages.

Tables used: `caldav_accounts`, `calendars`, `calendar_events`, `calendar_invite_replies`, `mail_invites`,
plus `email_accounts`, `account_aliases`, `messages`, `folders` (migrations 0076, 0077, 0078, 0106).

---

## calendar.listAccounts

`GET /api/calendar/accounts`. Auth: session.

Response 200: array, ordered by creation, one per CalDAV account:

```json
[
  {
    "id": "uuid",
    "name": "Work",
    "serverUrl": "https://cal.example.org/dav/",
    "username": "ann",
    "intervalMin": 15,
    "lastSyncAt": "2026-03-01T10:00:00.000Z",
    "lastError": null,
    "calendarCount": 3,
    "eventCount": 120
  }
]
```

`lastSyncAt` and `lastError` are null before the first sync / when the last sync was clean. The password is
never returned.

Side effects: none. Source: `routes/calendar.js` 43-58, 98-101.

## calendar.addAccount

`POST /api/calendar/accounts`. Auth: session.

Body: `serverUrl` (string, required), `username`, `password` (strings, required unless `mailAccountId`),
`name` (string, optional, trimmed, max 100, default the server's host name), `intervalMin` (optional, clamped
5..1440, default 15), `mailAccountId` (uuid, optional).

With `mailAccountId`: `password` must be absent (else 400 "Send either a password or a mail account, not
both"); the mail account's stored password and, if `username` is missing or empty, its `auth_user` are used.
The mail account must be the user's, with a password and without OAuth: unknown or not owned 404 `Not found`;
OAuth or no password 400 "This mail account has no password to connect with". The password is only used when the
server URL is the mail account's own IMAP or SMTP host, or the CalDAV host that the address's autodiscovery
names (looked up server-side), or an origin `dav.discover` confirmed for this account in the last 15 minutes
(specs/api/dav-discovery.md#davdiscover); else 400 with `code: "mail_password_host"`.
An SRV target outside the mail domain (the autodiscovery's CalDAV URL read from `_caldavs._tcp`, or a
`dav.discover` suggestion) also needs `confirmPassword`, the mail password typed again (RFC 6764 section 8):
missing or wrong, 400 `{ error, code: "mail_password_confirm" }`, nothing sent. It is compared with the stored
password in constant time and never sent anywhere; 5 tries per user and minute, then 429.

The lookup is the accounts autodiscovery (`accounts.autodiscover`): the address's autoconfig documents
(`autoconfig.<domain>`, `/.well-known/autoconfig`, Thunderbird ISPDB) and the `_caldavs._tcp` SRV record with its
`path=` TXT, in that order. Only an HTTPS URL whose host passes the same host check as a server URL
(private addresses refused unless the admin allowed them) counts; a mail account on a provider sign-in has none.
It is a read: `CALDAV_READ_ONLY` does not stop it, and nothing is sent to the CalDAV server. Host names are
compared case-insensitively and without a trailing dot.

Response 200: the account object of `calendar.listAccounts` (same shape; counts are 0).
Errors 400 `Server URL, username, and password are required`, `Invalid name`, `Invalid server URL`,
`Server URL must be http(s).`, `Server URL must use HTTPS.`, host validation message, or the server's own
failure message from the discovery probe (bad credentials, no calendar found). A server that cannot be reached
(refused, reset, timed out) is always `Could not reach the CalDAV server`, without the socket reason the old
backend appended (`: connect ECONNREFUSED <address>`): the URL may name any public host and port, and the
reason would tell which ports are open. The reason is logged.

Side effects: probes the server (`discoverCalendars`) before saving; upserts on `(user_id, server_url,
username)` (same account added again updates the password and name and clears `last_error`); stores the
password encrypted; starts a background sync (failure only logged). Sharp edge: the response is 200 (not 201),
and adding again is an update, not a conflict.

Source: `routes/calendar.js` 61-96, 103-163; `services/caldavClient.js` `discoverCalendars`.

## calendar.listMailAccounts

`GET /api/calendar/mail-accounts`. Auth: session.

Response 200: array of the user's enabled IMAP mail accounts that have a stored password and no OAuth, ordered
by `sort_order`, then address:
`[{ "id": "uuid", "email": "ann@example.org", "host": "imap.example.org", "username": "ann", "connected": false }]`.
`connected` is true when a CalDAV account with the same username on `https://<imap_host>/` or
`https://<smtp_host>/` exists. A null `imap_host` or `auth_user` is answered `""` (the old code sent `null`;
the front only tests truthiness).

Source: `routes/calendar.js` 164-178.

## calendar.addAccountFromMail

`POST /api/calendar/accounts/from-mail`. Auth: session.

Body: `accountId` (uuid, required, the mail account), `serverUrl` (string, optional: a CalDAV server the front
found by autoconfig or DNS, tried first).

Behaviour: the mail account's own password is used; `serverUrl` is honoured only if a server-side lookup finds
the same host for the address, it is the account's own mail host, or `dav.discover` confirmed its origin for
this account in the last 15 minutes (specs/api/dav-discovery.md#davdiscover); an SRV target outside the mail
domain needs `confirmPassword` as in `calendar.addAccount` (missing or wrong: 400 `mail_password_confirm`, never
silently dropped). Otherwise it is silently dropped (warning
logged) and the mail hosts are tried (`findCalDavServer([imap_host, smtp_host])`). The saved account's name is
the mail address.

Response 200: account object. Errors: 404 `Not found` (bad uuid, unknown or not owned mail account);
400 `Invalid server URL`, `This mail account has no password to connect with`, URL validation messages;
400 `{ error, code: "no_caldav" }` when no server answers (front shows its own message with the host).

Side effects as `calendar.addAccount`. Source: `routes/calendar.js` 180-215.

## calendar.updateAccount

`PATCH /api/calendar/accounts/:id`. Auth: session. This is also how the **CalDAV password is changed**.

Body (all optional): `name` (non-empty string, trimmed, max 100; anything else ignored), `intervalMin` (clamped
5..1440), `password` (non-empty string; stored encrypted; anything else ignored), `reminders` (boolean, `false`
turns off the reminders of every calendar of the account, `true` brings them back; a calendar's own switch is
kept; row in `caldav_account_reminder_mutes`, migration `0080`). Unknown fields ignored. The
server URL and username cannot be changed.

Response 200: account object (fresh counts, `reminders`). 404 `Not found`.
Side effects: none beyond the update; no sync is triggered (the next tick or a manual sync uses the new
password). The new password is not tested against the server. Source: `routes/calendar.js` 217-230.

## calendar.syncAccount

`POST /api/calendar/accounts/:id/sync`. Auth: session. No body.

Awaits a full sync with rediscovery of the calendar home. Response 200:
`{ "ok": boolean, "error": string | undefined, "account": <account object> }`. A failing sync is still HTTP 200
with `ok:false` and the joined error text. If a sync of this account is already running: 409
`{ "error": "A sync is already in progress" }`. 404 `Not found`.
Side effects: clears the scheduling probe cache for the account. Source: `routes/calendar.js` 232-239;
`services/caldavSync.js` 118-187.

## calendar.testAccount

`POST /api/calendar/accounts/:id/test`. Body `{ password? }`. Signs in to the account's own server (never another one)
with that password, or the stored one, and looks for its calendars. Nothing is saved or synced. 200 `{ ok: true }` or
`{ ok: false, error }`, worded as in `calendar.addAccount`. Unknown or foreign id: 404. More than 10 tests a minute,
CardDAV ones included: 429 with `Retry-After`.

## calendar.removeAccount

`DELETE /api/calendar/accounts/:id`. Auth: session. Response 200 `{ "ok": true }`; 404 `Not found`.
Deletes the account; calendars and events cascade. Clears the scheduling and discovery caches. Nothing is sent
to the server. Source: `routes/calendar.js` 241-247.

## calendar.listCalendars

`GET /api/calendar/calendars`. Auth: session. Query: `all=1` also lists ignored calendars (the front's
`allCalendars`, used only by account settings); any other value or absent leaves them out.

Response 200: array ordered by account creation then display name (or server name):

```json
[
  {
    "id": "uuid",
    "accountId": "uuid",
    "accountName": "Work",
    "name": "Team",
    "serverName": "team",
    "displayName": "Team",
    "ignored": false,
    "color": "#6366f1",
    "visible": true,
    "readOnly": false,
    "eventColors": ["#4b6bff", "#2fd17c", "#f2b033"]
  }
]
```

`eventColors`: the colours an event of this calendar may be given (see [Event colour](#event-colour)), in palette
order. `name` is `displayName` when set, else `serverName`. `displayName` is null when unset. `color` falls back from
the user's colour to the server's, then `#6366f1`. Source: `routes/calendar.js` 66-72, 249-260.

After the user's CalDAV calendars come the calendars subscribed to by URL (see `calendar.subscribeIcs`), in the
order they were added, ignored ones only with `all=1`; then the accepted shares. A subscribed calendar is its own
account (`accountId` is its id, `accountName` the feed's host), always `readOnly: true`, `serverName` the
feed's own name, and carries `subscription: { host, lastRefreshAt, lastError, nextRefreshAt }` (no other
calendar has that field). They are not in the change feed of `sync.changes` yet.

## calendar.updateCalendar

`PATCH /api/calendar/calendars/:id`. Auth: session. These are the calendar settings.

Body (all optional): `visible` (boolean, non-boolean ignored), `color` (`#RRGGBB`, else 400 `Invalid color`),
`displayName` (string max 200 or null; CR/LF turned into spaces, trimmed; empty string or null clears it),
`ignored` (boolean, else 400 `Invalid value`), `reminders` (boolean, else 400 `Invalid value`: `false` switches the
calendar's reminders off, `true` back on; a row in `calendar_reminder_mutes`, migration `0080`; nothing happens to
a subscribed calendar). Name too long or not a string: 400 `Invalid name`.

The calendar object of a calendar of the user's own CalDAV accounts carries `reminders` (its own switch) and
`accountReminders` (the switch of its account); both are absent on a subscribed or shared calendar. A reminder
rings only when both are on.

Response 200: the calendar object. 404 `Not found`.
Side effects: `ignored: true` on a calendar that was not ignored deletes its local events (the server is
untouched); `ignored: false` on an ignored one clears its `ctag` and starts a background sync of the account.
Source: `routes/calendar.js` 262-298.

A subscribed calendar takes the same body with the same checks. Ignoring it deletes its stored events and stops
its refresh; taking it back makes it due at once and fetches it in the background.

## calendar.createCalendar

`POST /api/calendar/calendars`. Auth: session. New in the rewrite (the old backend could not create a
calendar; asked by the new web client on #49, 2026-12-02 18:39).

Body: `accountId` (one of the user's CalDAV accounts, else 404 `Not found`), `name` (CR/LF turned into
spaces, trimmed, 1 to 200 characters, else 400 `Invalid name`), `color` (optional `#RRGGBB`, else 400
`Invalid color`). `CALDAV_READ_ONLY` refuses it first: 503 `{ error, code: "caldav_read_only" }`.

Effect: in the account's calendar home (the one the sync keeps, else discovered again), a `MKCALENDAR`
(RFC 4791 5.3.1) of `<home>/<new uuid>/` that sets the display name, the color (Apple `calendar-color`) and
`VEVENT` as the only component. Only a `201` is a success. The row is then stored as the sync would store it
(`calendars`, unique on account and URL, so the next sync updates the same row), with `color` set locally too
when one was given (servers that ignore `calendar-color` keep the user's choice).

Response 200: the calendar object, as `calendar.listCalendars` lists it. Errors: a server `403` is 403
`{ error: "This calendar is read-only", code: "read_only" }` (no right to create there); any other server
refusal or an unreachable server is 502 `{ error }`. Extended `MKCOL` (RFC 5689) is not tried.

## calendar.deleteCalendar

`DELETE /api/calendar/calendars/:id`. Auth: session. New in the rewrite (#49, 2026-12-02 18:39).

`:id` must be one of the user's calendars (ignored ones included), else 404 `Not found`. A calendar subscribed
to by URL is unsubscribed: its row and events are deleted, nothing is sent anywhere, and `CALDAV_READ_ONLY`
does not hold it back. Otherwise `CALDAV_READ_ONLY`: 503 `caldav_read_only`, before anything else. A calendar the server lists as read-only is refused with 403
`read_only` without asking the server.

Effect: `DELETE` of the collection on the server, without a version (servers give collections no stable
etag); `404` or `410` count as already deleted. Then the row and its events are removed locally. A server
`403` (a server that keeps its default calendar, a shared calendar) is 403 `read_only`; any other refusal or
an unreachable server is 502 and nothing local changes. The web asks for a confirmation that says the events
go too, before sending it.

Response 200 `{ "ok": true }`.

## calendar.listEvents

`GET /api/calendar/events?from=<ISO>&to=<ISO>&tz=<IANA>`. Auth: session.

Query: `from`, `to` (anything `Date.parse` accepts, required, `to > from`, at most 400 days apart), `tz`
(optional, max 100 chars, the viewer's zone for floating events; not validated here, an unknown zone is
ignored while expanding). Only visible, non-ignored calendars are read, subscribed ones included (their events
`readOnly: true`, `eventId` the id of the stored event of the feed).

Response 200 `{ "events": [Occurrence] }`. Order: by resource, not globally sorted: the front sorts.
`"truncated": true` is added when the window holds more than one answer takes (50 000 occurrences, 64 million
characters of text): some occurrences are left out, first those of series denser than 500 in the window.

```json
{
  "id": "9f...:2026-03-04T09:00:00",
  "eventId": "9f...",
  "calendarId": "uuid",
  "readOnly": false,
  "summary": "Standup",
  "location": null,
  "description": null,
  "url": null,
  "allDay": false,
  "start": "2026-03-04T08:00:00.000Z",
  "end": "2026-03-04T08:30:00.000Z",
  "timezone": "Europe/Zurich",
  "status": "CONFIRMED",
  "organizer": { "name": "Ann", "email": "ann@example.org" },
  "attendees": [{ "name": "Bob", "email": "bob@example.org", "status": "NEEDS-ACTION" }],
  "reminderMinutes": 10,
  "color": null,
  "recurrenceId": "2026-03-04T09:00:00",
  "isRecurring": true,
  "recurrence": { "freq": "DAILY", "interval": 1, "until": null, "count": null },
  "recurrenceCustom": false,
  "organizerIsMe": true,
  "myStatus": null
}
```

- `organizerIsMe`: organizer address is one of the user's addresses (mail accounts and aliases, CalDAV logins
  that are addresses, addresses the CalDAV server lists for the user). `myStatus`: when someone else organizes,
  the user's own PARTSTAT (`NEEDS-ACTION` when none), else null.
- `status` is the raw STATUS (`CONFIRMED`, `TENTATIVE`, `CANCELLED`) or null. `attendees[].status` raw
  PARTSTAT or null. `reminderMinutes`: minutes before start of the first relative VALARM the web can edit
  (see `calendar.getEventReminders`: an `EMAIL` alarm, one after the start or one `RELATED=END` is skipped),
  else null. Writing it (create, update) replaces those editable VALARMs with one and keeps the others.
- `color`: the event's own colour, `#rrggbb`, or null when it wears its calendar's (see [Event colour](#event-colour)).
- A resource that cannot be parsed or exceeds its budget is skipped (logged), never a 500. A rule with an INTERVAL
  over 9999 or more than 100 BYDAY values is not followed: the first occurrence is given, `recurrence` null and
  `recurrenceCustom` true.

Errors: 400 `Invalid date range`, `Date range too large`. Source: `routes/calendar.js` 294-331;
`services/icalEvents.js` 334-441.

## calendar.searchEvents

`GET /api/calendar/events/search?q=<text>&tz=<IANA>`. Auth: session. Rate limit: 60 per minute per user.

`q` trimmed, 2..200 chars, else 400 `Invalid search`. Over the limit: 429 `{ "error": "Too many searches, try again in a
minute" }` with `Retry-After` (seconds). `tz` unknown to `Intl` is ignored.

Matches case- and accent-insensitively in summary, location, description, organizer and attendees (name and
address), over visible non-ignored calendars. Up to 500 candidate resources (ordered by end date, open-ended
series first) are expanded; one entry per matching resource: its next (or current) occurrence looking 731 days
ahead, else its latest past occurrence (looking back 31 days, then 366, then 731). Upcoming first, soonest
first; then past, most recent first. At most 50 results.

Response 200 `{ "events": [Occurrence + { "upcoming": boolean }], "truncated": boolean }`; `truncated` is true
when more than 50 matched or 500 candidates were hit. Source: `routes/calendar.js` 333-381, 383-388;
`services/calendarSearch.js`.

## calendar.createEvent

`POST /api/calendar/events`. Auth: session.

Body: `calendarId` (uuid, required), `summary` (string max 1000), `location`, `description` (string or null,
max 100000), `allDay` (true only if literally `true`), `start`, `end` (required strings; see formats; timed:
`end >= start`; all-day: `end > start`, exclusive), `timezone` (IANA, optional), `recurrence` (null or
`{ freq: DAILY|WEEKLY|MONTHLY|YEARLY, interval?: 1..1000, until?: YYYY-MM-DD, count?: 1..10000 }`; `count`
wins over `until`), `attendees` (array max 200 of `{ email, name? }`; email trimmed, lowercased, matched
against a simple address regexp, max 320; duplicates dropped; name max 200, CR/LF turned to spaces),
`reminderMinutes` (integer 0..100000 or null), `color` (`#rrggbb` of the calendar's `eventColors`, or null; see
[Event colour](#event-colour)). Mail options: `lang`, `timezone`, `mailLabels` (see iMIP).

Header: `X-Idempotency-Key` (optional), one UUID per event, so that a retry does not make a second one: see
[Create keys](#create-keys), with its three 409.

Response 200 `{ "ok": true, "eventId": "uuid", "invitesSent"?: number, "inviteError"?: string,
"inviteErrorCode"?: string }`.

Errors: 404 `Calendar not found` (unknown, not owned, ignored or malformed id); 403 `{ error: "This calendar is
read-only", code: "read_only" }`; 400 `Invalid title`, `Invalid location`, `Invalid description`, `Invalid dates`,
`The end must be after the start`, `Invalid time zone`, `Invalid recurrence`, `Invalid attendees`,
`Invalid attendee address` (`code: "bad_attendee"`), `Invalid reminder`, `Invalid color` (not a string),
`{ error: "This colour is not available for this calendar", code: "color_unavailable" }`; 400 `{ code: "no_sender" }` when attendees
are given on a non-scheduling server and no mail account matches the organizer; 409 `{ code: "conflict" }`;
502 `{ error }` with the CalDAV server's refusal text; 503 `{ error, code: "caldav_read_only" }` while calendar writes are
switched off, checked first (see [Calendar writes switched off](#calendar-writes-switched-off-caldav_read_only)).

Side effects: creates the object on the CalDAV server (`PUT` with `If-None-Match: *`, href
`<calendar url>/<uid>.ics`), re-reads it and stores what the server holds; with attendees, sets the organizer
and mails a `REQUEST` (mode mail only). A new UID is a random UUID, or comes from the key. A timed event with a `timezone` gets a
generated VTIMEZONE block. Sharp edge: with no `timezone`, a timed event is written in UTC.

Source: `routes/calendar.js` 389-458 (validation), 621-647; `services/icalEvents.js` 749-772.

## calendar.dueReminders

`GET /api/calendar/reminders/due?from=<ISO>&to=<ISO>&tz=<IANA>`. Auth: session. New in V1 (no old route): asked
by the web on #49 ([noe] DEMANDE, event reminders, 2026-12-03). The web polls it every minute with the window
[now - 2 h, now + 3 days] and keeps "dismiss" and "snooze" on the device (localStorage), so the server has no
state of its own here and writes nothing.

Query: `from`, `to` (anything `Date.parse` accepts, required, `to > from`, at most 31 days apart), `tz`
(optional, max 100 chars, the viewer's IANA zone: floating times are read in it and an all-day event starts at
its midnight; without it, the user's `calendarTimezone` preference (`auth.md#authpatchpreferences`) when set;
otherwise, or for a zone Intl does not know, UTC midnight). Only the session user's events
(`calendar_events.user_id`) in visible, non-ignored calendars are read, as in `calendar.listEvents`; no id is
taken from the request (INV-24).

Response 200 `{ "reminders": [DueReminder] }`: every reminder whose instant `at` is in `[from, to)`, sorted by
`at`: the VALARMs below and the user's default reminder (`eventReminderMinutes`, below).

```json
{
  "key": "9f...|2026-03-04T09:00:00|29546165",
  "eventId": "9f...",
  "calendarId": "uuid",
  "recurrenceId": "2026-03-04T09:00:00",
  "summary": "Standup",
  "location": null,
  "allDay": false,
  "start": "2026-03-04T08:00:00.000Z",
  "end": "2026-03-04T08:30:00.000Z",
  "at": "2026-03-04T07:45:00.000Z"
}
```

- What counts: the VALARMs of the event with `ACTION` `DISPLAY`, `AUDIO` or none (`EMAIL` and `PROCEDURE`
  are left out). A relative `TRIGGER` (duration, `RELATED=START` by default or `RELATED=END`) is due at the
  occurrence's start (or end) plus the duration, for every occurrence of a series; an override (RECURRENCE-ID)
  uses its own VALARMs, a cancelled or excluded occurrence has none. An absolute `TRIGGER;VALUE=DATE-TIME` is
  due once, on the occurrence of the VEVENT that holds it: the event, the override, or a series' first
  occurrence (DTSTART).
- The default reminder (`eventReminderMinutes` of the preferences, `auth.md#authpatchpreferences`; 60 unless the
  user set it, 0 off): every occurrence of every event is also due that many minutes before its start, VALARM or
  not. An all-day occurrence has no hour to count back from: it is due at 9:00 (in `tz`, else the user's zone,
  else UTC) on its first day, or, for a default of a day or more, that many whole days before (1440: 9:00 the day
  before). A VALARM and the default due in the same minute give one entry (one key).
- A cancelled occurrence (`STATUS:CANCELLED`) and one the user declined (an `ATTENDEE` with one of the user's
  addresses, `invites.knownAddresses`, and `PARTSTAT=DECLINED`) give no reminder, VALARM or default.
- Without `tz`, the zone is the user's `calendarTimezone`, else the zone saved with their quiet hours
  (`quietHours.timezone`, the browser's when they were set), else UTC.
- A relative trigger more than 100000 minutes (about 69 days) from its occurrence is ignored, so the rows read
  are those within that reach of the window. An alarm whose `ACKNOWLEDGED` (RFC 9074, set by another client
  when it was dismissed there) is at or after its instant is left out.
- `key` is `<eventId>|<recurrenceId or empty>|<floor(at / 60000)>`, the key the web dismisses and snoozes on;
  two alarms of one occurrence due in the same minute give one entry.
- `recurrenceId`, `summary`, `location`, `allDay`, `start`, `end`: as in `calendar.listEvents` (an all-day
  event has plain dates, end exclusive).
- A resource that cannot be parsed or exceeds its budget is skipped (logged), never a 500. Read only: no write
  to the database or the CalDAV server, no WS event.

Errors: 400 `Invalid date range`, `Date range too large`. Source: none in the old backend (new route); the
expansion is the one of `calendar.listEvents` (`services/icalEvents.js` 334-441).

### Reminder push

Not a route: a background task of the API (`apps/api/src/push/reminderPush.ts`) that sends each reminder of
`calendar.dueReminders` (VALARMs and the default reminder) once, when it comes due, to every way the user can get it:

- Web Push to the browsers subscribed (`push_subscriptions`), so it rings with the tab closed or the PWA in the
  background. The service worker shows nothing while one of its windows is visible and focused.
- Through the relay to the native apps whose install declared `calendar_reminder` (`push.md#features`), unless
  `REMINDER_PUSH_MOBILE` is `0`, `false` or `off` (default on). An install that did not declare it gets nothing: an
  iOS app shows a push it cannot read as « Nouveau message ». Payload: `push.md#calendar-reminder`.
- A `calendar_reminder` WebSocket event (`ws.md#calendar_reminder`) to the open pages of the user in this process.
  The web shows a desktop notification from it (Notification API, permission asked by the user's click) when the
  page is hidden or not focused, and its toast (read from `calendar.dueReminders`) in any case.

How:

- At start, then every `REMINDER_PUSH_TICK_MS` (60 s) half a second after each whole minute (a reminder is due on a
  whole minute, so it goes out within a second of it), it reads the events of visible, non-ignored calendars of every user, leaving out the calendars and accounts
  whose reminders the user switched off (`calendar.updateCalendar`, `calendar.updateAccount`; `calendar.dueReminders`
  leaves them out too): those
  with a VALARM within its reach, and every event starting in the next 2 days (the widest default, a day, plus a
  day for an all-day event), and computes the reminders due in `[now - 10 min, now)` with the expansion of
  `calendar.dueReminders` (recurrences, overrides, absolute triggers, `ACKNOWLEDGED`, the default reminder,
  cancelled and declined occurrences left out), floating times and all-day events in the user's `calendarTimezone`,
  else `quietHours.timezone`, else UTC. Events of a user whose default is off and that have no VALARM are not
  parsed. Events only: tasks live on the CalDAV servers and are not expanded here. A reminder of a timed event
  already over is dropped.
- Once per user and reminder, across restarts and API processes: the reminder (`key` as above) is claimed in
  `calendar_reminder_pushes (user_id, key, due_at, sent_at)` (migration `0073`) with `INSERT ... ON CONFLICT DO
  NOTHING`, and only the process whose insert took it sends. A crash between claim and send loses that reminder
  (at most once, never twice). Claims older than 2 days are deleted.
- One notification per appointment: a reminder also claims keys that do not depend on the calendar, in the same
  table and in the same way, and is dropped when another event of the user already holds one of them. The keys
  end with the reminder's minute: `u|<hash of the iCal UID>|<recurrence id>` (the same event copied or shared
  between calendars keeps its UID) and `t|<hash of the title>|<occurrence start>` (the same appointment entered
  twice). The title is normalized: Unicode NFKC, trimmed, lower case, runs of spaces reduced to one; an empty title
  is never merged. Two appointments with different titles at the same time, or one title at two start times or
  with two reminders, are different.
- Catch-up is bounded: a reminder due up to 10 minutes ago is sent after a restart or a stall, older ones never, so
  a restart does not ring a burst of old reminders.
- Quiet hours (`quietHours`) do not apply: they silence new mail, and a reminder is a time the user asked to be
  told about (the phone's own calendar rings through the same quiet hours). The do-not-disturb of the device still
  applies.
- Nothing is sent or claimed while `PUSH_DISABLED` / `IMAP_READ_ONLY` is on. Without VAPID keys the browsers and
  the apps get nothing, the WebSocket event still goes.
- Logs: one `info` line `reminder sent` per reminder with `userId`, `eventId`, `key`, how many browsers (`web`) and
  app installs (`apps`) got it, whether a page was open (`ws`) and how late it went (`lateS`); never the title or
  the place. When a browser or an app of the user did not get it, the same line is a `warn`. A send that fails is
  also logged by the push layer (`push: scheduled send alert failed`, `push: native app send failed`).
- Web Push payload (JSON, on top of `push.md#payload`): `kind: "reminder"`, `title` (event title), `body` (English
  fallback), `url` (`/calendar?view=day&week=<day in the user's zone>&open=<eventId>`), `reminderKey`, `start`,
  `allDay`, `location`. The service worker rewrites the body in the browser's language ("in 15 minutes (9:15 AM)",
  "tomorrow, 9:00") plus the location, tags the notification `reminder:<key>`, and opens the agenda on the event
  on a click. With "hide content" on it shows only the time. TTL 30 minutes, urgency high: a reminder delivered
  later is of no use.

## calendar.getEventReminders

`GET /api/calendar/events/:eventId/reminders?recurrenceId=<id>`. Auth: session. New in V1 (no old route): asked
by the web on #49 ([noe] DEMANDE, event reminders, 2026-12-03, point 1). The event of `calendar.listEvents`
carries only `reminderMinutes` (the first relative reminder); the event form reads this route for all of them.

`:eventId` as in `calendar.updateEvent`: a malformed id, an unknown event or the event of another user is
404 `Event not found` (`Not found` for a malformed id; INV-24, the event is looked up by `user_id`). `recurrenceId`
(optional): when it names an override (RECURRENCE-ID) of the series, that override's reminders are read, else
the series'. Read from the local copy, no CalDAV request.

Response 200 `{ "reminders": [Reminder] }`, in the order of the VALARMs:

```json
{
  "reminders": [
    { "kind": "relative", "minutes": 15 },
    { "kind": "absolute", "at": "2026-03-04T07:00:00.000Z" }
  ]
}
```

- `Reminder` is `{ "kind": "relative", "minutes": 0..100000 }` (VALARM `TRIGGER:-PT<n>M`, before the start) or
  `{ "kind": "absolute", "at": UTC ISO }` (`TRIGGER;VALUE=DATE-TIME`).
- Only the VALARMs the web can edit are listed: `ACTION` `DISPLAY`, `AUDIO` or none, and a trigger that is
  absolute, or relative to the start, at or before it, a whole number of minutes and at most 100000 minutes
  away. Others (`EMAIL`, `PROCEDURE`, after the start, `RELATED=END`) are not listed and survive a write.
  An `ACKNOWLEDGED` alarm is listed (dismissing stays on the device).

Errors: 404. Source: none in the old backend (new route).

## calendar.setEventReminders

`PUT /api/calendar/events/:eventId/reminders`. Auth: session. New in V1 (no old route), #49 point 2. The web
calls it after `createEvent`/`updateEvent` only when the reminders do not fit in `reminderMinutes` (several,
or an absolute one), or when the event had several before.

Body: `reminders` (array of at most 5 `Reminder`, required; `[]` removes them all), `scope` (`this`, or `all` or
absent for the whole series; anything else, `following` included, is 400 `scope_unsupported` before anything is
written: after a `following` edit the occurrences are the new series', set with `all` on it), `recurrenceId`
(string or null, required for scope `this`).

- Replaces the editable VALARMs (as listed by `calendar.getEventReminders`) of the series, or with scope `this`
  of one occurrence: its override, made from the series as `calendar.updateEvent` would (same start and
  length, RECURRENCE-ID) when it has none yet. The other VALARMs are kept. A reminder asked twice is written
  once; one that was already there is kept as it was (its `ACKNOWLEDGED` and `UID` included); a new one is
  `ACTION:DISPLAY` with the event's title as `DESCRIPTION`. An absolute `at` is any instant `Date.parse`
  reads, written in UTC.
- `DTSTAMP` and `LAST-MODIFIED` move, `SEQUENCE` does not, and no mail is sent: a reminder is the user's own,
  not news for the attendees. An attendee may set reminders on their copy of an invitation.
- Written like `calendar.updateEvent`: `PUT` of the whole resource with `If-Match` the stored etag (a row stored
  without etag is re-read and used only if the server still holds the same text), exceptions re-sent if the
  server dropped them, then the local copy is refreshed from the server.

Response 200 `{ "ok": true }`.

Order of checks and errors: a malformed `:eventId` 404 `Not found`; a body that does not match (more than 5,
minutes out of 0..100000 or not an integer, unknown `kind`) 400 `Invalid reminder` (`recurrenceId` of the wrong
type: `Invalid occurrence`); 503 `caldav_read_only` (see [Calendar writes switched
off](#calendar-writes-switched-off-caldav_read_only)); 404 `Event not found` (unknown or another user's, INV-24);
403 `read_only`; 400 `Invalid occurrence` (recurrenceId shape), `Editing one occurrence needs its id` (scope
`this` without it), `Invalid reminder` (an `at` that does not parse); 404 `Occurrence not found` (an occurrence
the series does not have); 409 `conflict` (the server version moved; the account is synced first); 502.
Source: none in the old backend (new route); the write path is the one of `calendar.updateEvent`.

## calendar.listReminderDefaults

`GET /api/calendar/reminder-defaults`. Auth: session. New in V1 (no old route), #49 point 3. The web applies a
calendar's default reminders to the form of a new event in that calendar; the server does nothing else with
them (they are not added to events created elsewhere).

Response 200 `{ "defaults": [{ "calendarId": uuid, "reminders": [Reminder] }] }`: one entry per calendar of the
session user that has defaults (relative reminders only), in calendar order. Calendars without defaults, and
entries of calendars removed since, are left out.

Storage: `users.preferences.calendarReminderDefaults`, `{ "<calendarId>": [Reminder] }`, no table of its own.
`auth.getPreferences` returns the key too (the web ignores it); `auth.patchPreferences` cannot write it.
Source: none in the old backend (new route).

## calendar.setReminderDefaults

`PUT /api/calendar/calendars/:id/reminder-defaults`. Auth: session. New in V1 (no old route), #49 point 3.

Body: `reminders` (array of at most 5 `Reminder`, required). Relative only; duplicates are written once; `[]`
removes the calendar's defaults.

- Writes `users.preferences.calendarReminderDefaults[:id]` in one statement (`jsonb_set`), so other preferences
  and other calendars' defaults are untouched. Local only: no CalDAV request, allowed with `CALDAV_READ_ONLY`.
  Allowed on a read-only calendar (harmless: no event is created there).

Response 200 `{ "ok": true }`. Errors, in this order: a malformed `:id` 404 `Not found`; a body that does not
match 400 `Invalid reminder`; an absolute reminder 400 `Default reminders must be relative`; a calendar that is
not the user's (or is ignored) 404 `Calendar not found` (INV-24). Source: none in the old backend (new route).

### Event colour

An event may wear a colour of its own instead of its calendar's. The palette is fixed, `CALENDAR_COLORS` of the
contract (`#4b6bff #2fd17c #f2b033 #ef5b5b #a36bff #2cc4d6 #ff7ab8 #c9cdd3`, the presets of the calendar colour
picker too). An event of a calendar may take any palette colour except those of the user's other calendars (own,
subscribed and accepted shares, ignored ones aside), so it never looks like it belongs to another one; its own
calendar's colour is allowed. `calendar.listCalendars` gives that list per calendar as `eventColors`.

Writes (`createEvent`, `updateEvent`; checked against the target calendar after a move): `color` absent leaves
it, null removes it, a colour not in `eventColors` is 400 `color_unavailable`, nothing written. Stored as the
iCalendar `COLOR` property (RFC 7986), whose value is a CSS3 colour name: the name nearest to the palette colour
is written (`royalblue`, `mediumseagreen`, `goldenrod`, `tomato`, `mediumpurple`, `mediumturquoise`, `hotpink`,
`lightgray`), and that name reads back as the palette colour. A name another client wrote reads as its own hex
(`olive` as `#808000`); a hex value is read as is. Choosing again the colour a COLOR already stands for keeps it as
written. A series edit sets the colour on its exceptions too; scope `this` colours one occurrence. COLOR is
left out of the invitations mailed (like alarms, it is the sender's own) and a colour change alone mails nobody.
The cache keeps the raw iCalendar, so no column holds it.

## calendar.updateEvent

`PATCH /api/calendar/events/:eventId`. Auth: session. Partial update: only sent fields change.

Body: the fields of `calendar.createEvent` (all optional; `start` and `end` go together, via `allDay`), plus
`scope` (`this`, `following`, or `all` or absent; anything else is 400 `scope_unsupported`, nothing written),
`recurrenceId` (required for scopes `this` and `following`, with `start`/`end` for `this`), `calendarId` (move to
another calendar of the same account).

- Scope `this`: edits one occurrence by writing or updating a RECURRENCE-ID override. Without `recurrenceId` or
  `start`: 400 `Editing one occurrence needs its id and dates`. Cannot be combined with a move: 400.
- Scope `following`: the occurrence and the ones after it. The series is split there (RFC 5545 has no
  "this and future" edit that clients read): the old resource keeps its UID and ends before the occurrence
  (every RRULE gets an `UNTIL` at the start of the last occurrence kept, replacing `COUNT`; written as a date,
  a floating time or UTC as RFC 5545 3.3.10 asks; the EXDATEs, RDATEs and overrides from the occurrence on are
  dropped; SEQUENCE bumped), and a new resource with a new UID starts at the occurrence's original slot, keeps
  what is left of each `COUNT`, takes those EXDATEs, RDATEs and overrides, and gets the edit as scope `all`
  would (moving its start shifts it and them on its own wall clock). The new resource is created first
  (`If-None-Match: *`, in the target calendar for a move), then the old one is written with `If-Match`; if that
  fails (409 `conflict`...) the new one is deleted again. Response 200 adds `eventId`, the new series'. When the
  occurrence is the first one, the following ones are the whole series: it is edited as scope `all`, and no
  `eventId` is returned. Without `recurrenceId`: 400 `Editing the following occurrences needs the id of the
  first`; an occurrence the series does not have (or an excluded one): 404 `Occurrence not found`. An attendee's
  copy cannot be split: 403 `not_organizer_time`. Mails: `REQUEST` of the shortened series (kind `update`) to
  its attendees, and of the new series to its attendees (kind `update` for those already invited, `invite` for
  the added ones).
- Scope `all`: edits the series; moving the start shifts the series and keeps its exceptions and exclusions
  (re-sent if the server dropped them, `putKeepingMarkers`).
- Move: 404 `Calendar not found`; 403 read-only target; 400 `{ error: "An event cannot move to a calendar on
  another account", code: "other_account" }`, nothing written (an older server sends no code). `other_account` is the last of
  the refusals made before a write: the fields, the target calendar and the colour (against the `eventColors` of the
  target) are checked first, so an app that answers it by a delete and a creation there is not refused after the delete
  for one of them. A move is done with WebDAV `MOVE` (never in both or neither); a server that refuses MOVE gets a copy
  then a guarded delete.
- Attendees: only the organizer can change the list (403 `not_organizer`). An attendee editing their copy
  cannot change the time (403 `not_organizer_time`); other edits are kept locally on the copy.

Response 200 `{ "ok": true, ...mail result }` as in create. Mails: `CANCEL` to removed attendees, `REQUEST` to
all current ones if the invitation content changed (kind `invite` if there were none before, else `update`).
Errors: 404 `Event not found`; 403 `read_only`; 400 `Invalid occurrence` (recurrenceId shape) and the validation
messages of create; 409 `conflict`; 502; 503 `caldav_read_only` (checked first, see [Calendar writes switched off](#calendar-writes-switched-off-caldav_read_only)).

Conflict: the edit is made against the stored etag (`If-Match`); a row stored without etag is re-read and used
only if the server still holds identical text, else it is a conflict. On conflict the account is synced before
answering, so the front's refetch shows the server's version. Source: `routes/calendar.js` 460-619 (helpers),
649-713; `services/icalEvents.js` 809-1103.

## calendar.deleteEvent

`DELETE /api/calendar/events/:eventId?scope=all|this|following&recurrenceId=<id>`. Auth: session.

`scope` absent or `all` deletes the resource; any value other than `all`, `this` and `following` is 400
`scope_unsupported` and nothing is written. Scopes `this` and `following` need `recurrenceId` matching the shape
above, else 400 `Invalid occurrence`. `this` adds an EXDATE (or marks the override CANCELLED) and keeps the
series; if that leaves no occurrence the resource is deleted. `following` ends the series before the occurrence,
as the split of `calendar.updateEvent` does to the old series (UNTIL, later EXDATEs, RDATEs and overrides
dropped, SEQUENCE bumped), written with `If-Match`; when the occurrence is the first the resource is deleted. An
occurrence the series does not have: 404 `Occurrence not found`. The **body is optional JSON** (the front sends it on DELETE):
`timezone`, `lang`, `mailLabels` for the cancellation mail; an invalid `timezone` gives 400 `Invalid time zone`.

Response 200 `{ "ok": true, ...mail result }`. The organizer's attendees get a `CANCEL` (for scope `this`, only
that occurrence's cancel object; for scope `following` with occurrences left, a `REQUEST` of the shortened
series, kind `update`, which every client reads, rather than a `CANCEL` with `RANGE=THISANDFUTURE`). Errors: 404 `Event not found`; 403 `read_only`; 409 `conflict`; 502; 503
`caldav_read_only` (checked first, see [Calendar writes switched off](#calendar-writes-switched-off-caldav_read_only)).
The deletion is guarded by `If-Match`; a 404/410 from the server is treated as already deleted.
Source: `routes/calendar.js` 715-768.

## calendar.replyEvent

`POST /api/calendar/events/:eventId/reply`. Auth: session. Answers an invitation present in a calendar.

Body: `status` (`ACCEPTED`, `DECLINED`, `TENTATIVE`, else 400 `Invalid answer`), `timezone`, `lang`, `mailLabels`
(mail options). Not an invitation from someone else (no organizer, or the user is the organizer): 400
`This is not an invitation from someone else`. The user's address not among the attendees: 404 `You are not
invited to this event`.

Writes PARTSTAT (and removes RSVP) on every VEVENT that invites one of the user's addresses, PUTs it, stores it,
then mails a `REPLY` to the organizer (mode mail only). Response 200 `{ "ok": true, ...mail result }`.

One answer per meeting at a time: while another one is under way (this call, `calendar.replyInvitation` or
`calendar.addInvitation`, to the series or to an occurrence), 409 `{ error, code: "busy" }` and nothing is done. An app that
gave up waiting for a slow mail gets it when it tries again too soon; later it gets `unchanged`. The lock is in the memory
of the process: one that dies leaves none, and two processes do not share it.

The answer the event holds already, on every VEVENT that invites the user: 200 `{ "ok": true, "unchanged": true }`,
nothing written and no mail (as `calendar.replyInvitation`). Except when the organizer may not know it: an answer is
noted in `calendar_untold_replies` (migrations 0111 and 0113) before it is written and struck off once its mail left (or
once written, on a server that sends the answers itself), so one whose mail failed, or that the server never got to mail,
goes again when it is given again. Each note has the token of its answer, for the series or an occurrence: the end of an
answer strikes off its own note only. A mail that nobody took (the organizer's address refused, or set aside as no single
address) did not leave: `inviteError` is `The organizer address was refused`, and the note stays. Errors as
`calendar.updateEvent` (`read_only`, `conflict`, 404, 502, 503 `caldav_read_only`). Source: `routes/calendar.js` 770-787 and 752-768
(`answerEvent`).

## calendar.listInvitations

`GET /api/calendar/invitations`. Auth: session. Polled by the front; no query.

First reads up to 15 not-yet-read mail invitation objects (`mail_invites` rows with `ical IS NULL`, messages
newer than 120 days) from IMAP, for at most 4 s total (the rest on a later call); a fetch that failed is not
retried for 10 minutes, concurrent fetches of one message are shared. Then merges two sources into one entry
per meeting (key `uid + recurrenceId`): mail (iMIP REQUEST/CANCEL in the user's non-hidden folders; Trash,
Junk and Spam copies do not count) and the calendars' copies (PARTSTAT NEEDS-ACTION from a scheduling server).
Rules: higher SEQUENCE wins, then DTSTAMP; at equal revision CANCEL beats REQUEST; a cancelled meeting is
dropped when it is at least as new as the calendar's copy; own organized meetings, read-only copies, past
meetings and meetings with the user not invited are dropped.

<a id="sender-checks"></a>Sender checks (RFC 5546 3.2, RFC 6047 3): a mail speaks for the ORGANIZER of a meeting (`verified`) only when its
From is the ORGANIZER's address and the server that received it does not report a failure for it (`senderState` of
[mail-sender-verified.md](mail-sender-verified.md#three-states) is not `failed`; `unknown`: the From alone counts). A Sender header and a `SENT-BY` are written by whoever sends the mail: they never make it `verified`.

- Only a mail of the same ORGANIZER (the calendar copy's, else that of the invitation that arrived first) revises or
  cancels a meeting already known: a verified one, or, when no verified mail speaks of the meeting, one with the same From
  (case ignored) as the invitation that arrived first and no failure reported. That is an assistant writing from their own
  address, a shared calendar or a service; the entry stays `verified: false`. For a calendar copy, that invitation counts
  only when it arrived before the answer the user gave by mail: nothing else says who brought the copy.
- Beside the organizer's own mails, those of the assistant they name count too (the entry is then `verified: false`): the
  From is the `SENT-BY` of the ORGANIZER in the organizer's own newest invitation, and the receiving server vouches for it
  (`senderState` is `verified`, not `unknown`). The `SENT-BY` of the new mail, or of a calendar copy alone, names nobody.
  Writing from the organizer's domain is not enough: a colleague or a pupil who was invited too knows the UID.
- Any other mail changes nothing in the list, whatever its server says of it: its own card
  ([calendar.getMessageInvitation](#calendargetmessageinvitation)) shows it, and the person decides (`messageId` of
  [calendar.replyInvitation](#calendarreplyinvitation)). Mail in Junk never counts.
- A UID passes to another ORGANIZER in the list only once the first one withdrew the meeting, by a verified mail of the
  new one, and with no copy in the calendar. Until then the new one is answered from the card of their mail: anyone who
  knows the UID can write themselves as its organizer.
- A calendar copy is `verified` unless the mails of that same revision are all unverified (it was put there from one).
- Clients say `verified: false` in words.

In practice: an invitation, update or cancellation from Outlook, Google or Apple whose From is the organizer is
verified, also when an assistant sent it on their behalf (From the organizer, Sender the assistant). Unverified: an
invitation forwarded as it is, one an assistant sends from their own address (`SENT-BY`), one sent by a service or
for a shared calendar, and any mail that failed the check of the receiving server (a forged From, or a mailing list that
changed the mail).

Response 200:

```json
{ "invitations": [Invitation + { "conflicts": [{ "summary": "x", "start": "ISO", "end": "ISO" }] }],
  "answered": [Invitation] }
```

`invitations` are those still `NEEDS-ACTION`, soonest first; `conflicts` lists up to 3 of the user's own timed
events overlapping (declined and the meeting's own copy excluded), computed for the first 30 only, `[]` after.
`answered` are answers given in the last 7 days, newest first. Invitation fields:
`key`, `uid`, `recurrenceId`, `sequence`, `source` (`mail` | `calendar`), `status` (`NEEDS-ACTION` |
`ACCEPTED` | `DECLINED` | `TENTATIVE`), `answeredAt` (ISO or null), `summary`, `location`, `description`,
`allDay`, `start`, `end`, `timezone`, `isRecurring`, `organizer` (`{name,email}`), `invitedAs`, `messageId`
(uuid or null), `messageIds` (every visible copy), `accountId`, `accountEmail`, `accountName` (of the mail
account the message is in, null for calendar-only), `eventId`, `calendarId` (the calendar copy, null if none),
`readOnly`, `verified` (see the sender checks above). The raw objects (`ical`, `calendarIcal`) are removed
before sending.

Errors: 500 `{ "error": "Could not load invitations" }`. Source: `routes/calendar.js` 789-870 (`loadInvitations` 792, `conflictsOf` 811);
`services/calendarInbox.js`; `services/mailInvites.js`; `services/inviteParts.js`.

## calendar.getMessageInvitation

`GET /api/calendar/invitations/by-message/:id` (`:id` = a mail's row id). Auth: session. New in the rewrite
(asked by the new web client on #49, 2026-12-02 18:39): the invitation card of one mail.
`calendar.listInvitations` lists only open requests and says nothing of cancellations or updates.

`:id` must be a mail of the user that is not deleted, else 404 `Not found` (INV-24). The mailed objects still
to read are read first, as for `calendar.listInvitations` (4 s at most).

Response 200 `{ "invitation": MessageInvitation | null }`. `null` when the mail carries no `text/calendar`
part that reads as an iMIP `REQUEST`, `CANCEL` or `REPLY` with a UID.

`MessageInvitation` is an `Invitation` (see `calendar.listInvitations`) with `conflicts` and:

- `method`: the iMIP method of this mail.
- `updated`, `previousStart`: for a `REQUEST`, `updated` is true when an earlier revision of the same UID
  is known (another mail of the user with a lower SEQUENCE, else the calendar's copy with a lower one), and
  `previousStart` is the start of that revision; otherwise `false` and `null`.
- `agendaHas`: for a `REQUEST` that has a calendar copy (`eventId`) of a lower SEQUENCE than this mail, what that
  copy still holds `{ start, end, location }` (the copy follows only when the person answers again; adding
  leaves an existing copy alone); otherwise `null`. Absent from an older server.
- `replier`: for a `REPLY` (the user organizes), the attendee who answered `{ name, email, status }`:
  the one who sent the mail, else (unverified) the first attendee not
  the user; otherwise `null`. A REPLY is only shown: nothing writes its PARTSTAT anywhere.
- `verified`: a `REQUEST` or `CANCEL` from its ORGANIZER ([sender checks](#sender-checks)) and not reusing the
  UID of a calendar copy run by another organizer; a `REPLY` from the attendee it answers for, by the same
  checks. When false the card is read from the mail alone, and is not taken for the meeting the list shows unless
  the list holds this very mail. `eventId` and `previousStart` still say which event of the same organizer it
  would change.

An open `REQUEST` is the entry `calendar.listInvitations` shows (same answer, calendar copy and
`messageIds`), with its conflicts. Otherwise (a `CANCEL`, a `REPLY`, a request whose meeting is over or
already answered) the fields are read from the mail itself: the next occurrence, else the first one (a
cancelled object is read as if it were not, so the card shows what was cancelled), `status` from the user's
recorded answer at this SEQUENCE or higher, else the attendee line, `eventId`/`calendarId` from a calendar
copy with the same UID, `conflicts` empty. It writes nothing and reaches no server.

Errors: 401, 404, and 500 `Could not load the invitation` when reading fails.

## calendar.addInvitation

`POST /api/calendar/invitations/add`. Auth: session. New in the rewrite (#49, 2026-12-02 18:39): "Add to
calendar" without answering.

Body: `uid` (1..1000), `recurrenceId` (optional, max 40, null for the series), `messageId` (optional, as in
`calendar.replyInvitation`; not a UUID: 400 `Invalid request`), `calendarId` (optional, a writable calendar of the user). `CALDAV_READ_ONLY`: 503 `caldav_read_only` first. Shares the one-at-a-time
lock of `calendar.replyInvitation` (409 `busy`).

The invitation must be open (as `calendar.replyInvitation` finds it), else 404 `{ code: "gone" }`. One that
is already in a calendar is not written again: its `eventId` and `calendarId` are returned. Otherwise the
calendar is the one asked for, else the one `calendar.replyInvitation` would pick; none is 404
`{ code: "no_calendar" }`. The mailed object is PUT there as a new event (`If-None-Match: *`, no
`METHOD`, PARTSTAT untouched, `Schedule-Reply: F`): nothing is mailed to the organizer, no answer is
recorded, and the invitation stays open. Server errors as for event writes (403 `read_only`, 409 `conflict`,
502).

Response 200 `{ "ok": true, "eventId", "calendarId" }`.

## calendar.replyInvitation

`POST /api/calendar/invitations/reply`. Auth: session. Answers an entry of `calendar.listInvitations`, whether it
came from a mail or from a calendar.

Body: `uid` (string, 1..1000), `recurrenceId` (string max 40 or null, default null), `status`
(`ACCEPTED`|`DECLINED`|`TENTATIVE`), `calendarId` (uuid, optional: where to put a mail-only invitation),
`messageId` (uuid, optional: the mail whose card the answer is given from; not a UUID: 400 `Invalid request`), `timezone`, `lang`, `mailLabels`. Errors 400: `Invalid invitation`, `Invalid occurrence`, `Invalid answer`,
`Invalid calendar`, `Invalid time zone`.

Behaviour:

- One answer per meeting at a time (in-memory lock per user and uid, shared with `calendar.replyEvent` and
  `calendar.addInvitation`; the series and its occurrences are one): a second concurrent call
  gets 409 `{ error, code: "busy" }`.
- The invitation is looked up again server-side; absent: 404 `{ error: "This invitation is no longer open",
  code: "gone" }`. Already holding this very answer: 200 `{ "ok": true, "unchanged": true }` and nothing sent,
  except an answer of the calendar's copy that is still noted as untold (`calendar.replyEvent`): it goes again.
- `messageId` matters for a mail that would change a known meeting while nothing vouches for its sender: named, that
  mail is what is answered, and an accepted one is written over the calendar copy of the same organizer. The answer always
  goes to the organizer the card shows: the card and the answer come from one function (`invitationOf`). A forwarded copy
  of the same revision, at the same time, is the known meeting. It is `gone`
  when the known meeting has as high a SEQUENCE, was cancelled by its organizer, or has another organizer, and when
  the mail is not one of the user's (another user's id answers as an unknown one). Without it
  (older apps) the answer is to the known meeting, never to such a mail.
- Source `calendar`: same as `calendar.replyEvent` (the calendar copy is answered, REPLY mailed in mail mode),
  for the occurrence if `recurrenceId` is given.
- Source `mail`: the REPLY is mailed **first** (the organizer waits for it), from the invited address (when the
  sender listed several of the user's: the one the mail was delivered to, an alias first, else one of its To or Cc, else the
  account's) if it is
  one of the user's accounts or aliases, else from the account the invitation arrived in; no such sender: 400
  `{ code: "no_sender" }`. Then the answer is recorded (`calendar_invite_replies`, per sequence, so a later
  revision asks again), then the event is written into a calendar: over the existing copy brought up to the
  mailed revision, else a new event in `calendarId`, else the first writable calendar (preferring the account
  whose login or calendar addresses match the invited address, then visible, then oldest). A DECLINED invitation
  with no copy is not added. Calendar failure leaves the mailed answer standing; a copy left with another
  answer is noted as untold, so that giving that one from the calendar mails it.

Response 200 `{ "ok": true, "invitesSent"?: number, "eventId"?: uuid, "calendarId"?: uuid,
"noCalendar"?: true, "calendarError"?: string, "unchanged"?: true, "inviteError"?: string }`.
Other errors: 503 `{ error, code: "caldav_read_only" }` for source `calendar` while calendar writes are switched off
(checked before the answer is mailed or stored, see [Calendar writes switched off](#calendar-writes-switched-off-caldav_read_only)); for source `mail` the answer is still mailed and
recorded, and the refused calendar write is reported as `calendarError`; 503 `{ error, code: "smtp_disabled" }` for source `mail` while sending is switched off
(`SMTP_DISABLED`, see [mail-send](mail-send.md#sending-switched-off-smtp_disabled)), before anything is mailed or recorded; 502 `{ error }` (organizer address refused, answer could not be sent); 500 `{ "error": "Could not
answer the invitation" }`; for calendar source also the write errors (`conflict`, `read_only`).

Front: `afterAnswer` moves the entry into `answered` locally, so the response body is not read beyond errors.
Source: `routes/calendar.js` 872-980 (`writeInvite` 882, `answerMail` 914); `services/calendarInvites.js`; `services/icalEvents.js` 1106-1236.

## Sharing

New in the rewrite (asked on issue #49). CalDAV has no sharing standard, so shares and public links are kept
in Postgres (`calendar_shares`, `calendar_public_links`, migration `0016_calendar_shares`); nothing is written
to the CalDAV server. A shared calendar is **read-only** for the person it is shared with: the events are the
owner's rows, read as they were last synced. A share with `permission: 'write'` is refused with
`400 { code: 'write_unavailable' }` rather than accepted and silently read-only. Events the owner marked
`CLASS:PRIVATE` or `CLASS:CONFIDENTIAL`, or with any class other than `PUBLIC` (one that is not known is private,
RFC 5545 3.8.1.3), are left out of shared calendars and of the public feed. The test is on the
whole stored resource: when the series or any of its exceptions (`RECURRENCE-ID` overrides) carries such a class,
every event of the resource is left out, exceptions without a class of their own included.

A share names an address (normalized: `normalizeAddress` of `accounts/addressVerification.ts`). Its recipient
(`calendar_share_recipients`, migration `0019_calendar_share_recipients`) is the one other user of the instance
who **verified** that address (specs/api/accounts.md#address-verification): a typed `email_address`, an alias,
or an address a CalDAV server lists grants nothing.

- When the share is made, it is bound if exactly one other user proves the address; otherwise it waits.
- A waiting share is bound when one other user, and only one, proves the address (checked when an address is
  verified and when the user lists the shares made to them, best effort: a failure there never fails the list,
  and the calendar reads never run it); it is `pending` for that user. A share stored before addresses were
  normalized, with a non-ASCII domain as typed, is rewritten in the normalized form at that check.
- A bound user sees the share (list, answer, leave, its events) only while they prove its address: a proof
  that expired or an account address changed since hides it. A binding to a user who does not prove the
  address (the `0019` backfill bound shares to holders of typed addresses; `0063` removes those bindings, and a share left unbound is pending again) gives way to the one other user who
  proves it, and the share is `pending` again; an address several users prove binds nobody new.
- **An address that changes hands** (`apps/api/src/calendar/shareHolders.ts`). Two people who read one mailbox and both prove
  its address keep what they have: a proof takes nothing from anybody by itself, and nothing moves without one. When
  somebody proves an address, whoever else has calendars shared with it is checked, after the answer, by one sign-in to
  the server of each of their accounts on that address:
  - the server refuses the password: their proof ends (a corrected password proves it again), and the share goes to the
    one other user who proves the address, `pending`, by the rule above;
  - it opens the mailbox, on the server the address was just proved on: nothing changes;
  - anything else changes nothing either, and the owner of the calendar is asked: no answer, a refusal for now
    (`[UNAVAILABLE]`, too many logins), a mailbox on another server, or an account that signs in without a password (OAuth,
    JMAP) with no session open.
    Whoever removed their account on the address has no proof any more, and is not checked.
- The owner of a calendar is told in their [notifications](notifications.md) (`calendar_share`) when its share goes from
  one person to another, or when they are asked. They answer in the share dialog: a share says `newHolder` when somebody
  the owner may know of proved its address after the person who has it, and `calendar.updateShare` with `toNewHolder` gives it
  to them, `pending`.
- To an owner who is external in an organisation of the team chat ([chat.md#external-people](chat.md#external-people)),
  a user they share no conversation or voice room with (a direct message counts once the other opened it or wrote in
  it) there is no user: `calendar.shareTargets` leaves them out, a share to their address is not
  bound, and one bound before reads as `email`, without a name, `pending`.
- `calendar.shareTargets` offers verified addresses only; `own_address` means an address the owner proved; the
  owner is shown to the recipient by an address the owner proved, else by user name (`ownerEmail`, told apart by
  `ownerEmailVerified`), always beside the display name, which is free text.
  `kind` is `user`
  when the share is bound to a user, `email` otherwise. A share starts `pending`; the recipient accepts it
  (`calendar.answerShare`) and it becomes `active`, which adds the calendar to `calendar.listCalendars`
  (`readOnly: true`, `accountId` = the share id, `accountName` = the owner) and its events to
  `calendar.listEvents`. Removing the share, or the calendar, takes it away at once.

## calendar.listShares

`GET /api/calendar/calendars/:id/shares`. The owner's shares and public link. 404 for a calendar that is not
the user's.

## calendar.addShare

`POST /api/calendar/calendars/:id/shares` `{ email, permission }`. 400 `invalid_email`, `own_address`,
`write_unavailable`; 409 `already_shared`; 404. Counted in the limit of
[calendar.shareTargets](#calendarsharetargets), since the answer names the account behind the address: 429 with
`Retry-After`.

## calendar.updateShare

`PATCH .../shares/:shareId` `{ permission, toNewHolder? }`. Only `read` is accepted today (400 `write_unavailable`).
`toNewHolder: true` gives the share to the last person who proved its address after the one who has it (`newHolder` of the
share), `pending` for them; when there is nobody, nothing changes.

## calendar.removeShare

`DELETE .../shares/:shareId`.

## calendar.createPublicLink

`PUT /api/calendar/calendars/:id/public-link` creates, or returns the existing, read-only ICS link. The token is
32 random bytes (base64url) and is the only credential. It is never stored in clear: the feed looks it up by its
SHA-256 (`token_hash`, hex, unique index, compared in constant time), and `calendar.listShares` still shows the
owner the same link later (the share dialog copies it) from `token_enc`, the token encrypted with the instance key
(AES-GCM, `enc:v1:`). The contract is unchanged. A link whose copy cannot be decrypted (the key changed) shows as
no link and a new `PUT` replaces it. Links made before migration 0064 are sealed at start (`sealPublicLinkTokens`).
The legacy backend has no public links. After a rollback to a new-backend image older than 0064, a sealed link
(`token` NULL) stops working: the feed answers 404, the list shows an empty URL and `PUT` does nothing until the
link is deleted. Delete and create the links again after such a rollback.

## calendar.revokePublicLink

`DELETE /api/calendar/calendars/:id/public-link` deletes the link: the old address answers 404 at once, and a
new `PUT` makes a different token.

## calendar.publicFeed

`GET /api/calendar/public/:token` (the link ends in `.ics`, accepted with or without). No session. `text/calendar`,
one VCALENDAR with the calendar's events and their time zones. 404 for an unknown or revoked token.

- Headers: `ETag` (quoted SHA-256 of a feed format version, the calendar's name, the number of events and an
  MD5 of their ids, `updated_at` and CalDAV etags; every event write bumps `updated_at`), `Cache-Control:
  private, no-cache`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`.
- `If-None-Match` naming the current `ETag` (or `*`; weak and strong forms compare alike): `304`, no body, same
  headers. It is decided before any event body is loaded or merged.
- Rate limits, in memory, per minute: 60 misses per client address (IPv6 by /64; every request counts first,
  and a request whose token is known hands its hit back, so Google or Outlook polling many feeds from a few
  addresses are not throttled while guessing tokens stays bounded), then 30 per known token (keyed on its
  hash). Past either: `429 { error }` with `Retry-After` in seconds.
- Building the feed yields to the event loop every 200 resources, so a large calendar does not stall the API.

## calendar.listSharedWithMe

`GET /api/calendar/shared-with-me`: the shares bound to the user, pending and active.

## calendar.answerShare

`POST /api/calendar/shared-with-me/:id` `{ accept }`. Accepting activates the share; refusing deletes it. 404 for
a share not bound to the user.

## calendar.leaveShare

`DELETE /api/calendar/shared-with-me/:id`: stop following. 404 as above.

## calendar.shareTargets

`GET /api/calendar/share-targets?q=` (2 characters or more, else 400): the accounts of the instance whose mail
address is `q` (case-insensitive), never the asker, at most 8. Anything but a whole address answers
`{ users: [] }`: a fragment or a name would list the instance's people to anyone signed in. Rate limited to 30 lookups per minute and user, counted
before the length check: `429 { error }` with `Retry-After`.

## calendar.recurrenceSupport

`GET /api/calendar/recurrence-support`, session required. What the server writes of the recurrence the web can
edit: `{ rules: true, following: true, exceptions: true }`. `following`: `calendar.updateEvent` and
`calendar.deleteEvent` take `scope: 'following'` ("this event and the ones after it"). A 404 reads as nothing.

## calendar.getEventRecurrence

`GET /api/calendar/events/:eventId/recurrence`. **200** `{ rule, exceptions }`. `rule` is the RRULE of the series
as the web edits it (`freq`, `interval`, `byDay: [{ n, day }]` with `n` the rank in the month 1 to 4 or -1,
`byMonthDay`, `count`, `until` as `YYYY-MM-DD`), or `null` when there is none or it cannot be written back
without changing it (several rules, RDATE, BYSETPOS, BYMONTH...: the event opens as custom and is not
rewritten). `exceptions` lists the EXDATEs (`cancelled`) and the overrides (`moved` when the occurrence starts
elsewhere than its RECURRENCE-ID, else `edited`) with the original slot in `start` and `end`, and `newStart` for a
moved one. **404** `Event not found`.

## calendar.setEventRecurrence

`PUT /api/calendar/events/:eventId/recurrence` `{ rule, scope?, recurrenceId? }`. Replaces the RRULE of the
series (`rule: null` removes it) and writes the event to the CalDAV server with an `If-Match` on its version,
like `calendar.updateEvent`. SEQUENCE and DTSTAMP are bumped. Checked before anything is written (**400**
`Invalid recurrence`): freq, interval 1 to 1000, count 1 to 10000 or `until` but not both, a rank only on a
monthly or yearly rule and only 1 to 4 or -1, days of the month 1 to 31 on a monthly rule and not together with
weekdays.

- **400** `scope_unsupported` for `scope` `this` or `following`: only the whole series is written.
- **409** `has_attendees` for an event with guests: this route sends no mail, and a guest must hear that the
  dates changed, so the recurrence of such an event is changed from `calendar.updateEvent`.
- **409** `{ "error": "rule_not_editable", "code": "rule_not_editable" }` when the series' current recurrence is
  one `calendar.getEventRecurrence` answers `rule: null` for although the event repeats (several RRULEs, RDATE,
  EXRULE, BYSETPOS, BYMONTH...): writing the wire rule, or `null`, would silently drop part of it. Nothing is
  written. The other fields of such an event are still edited by `calendar.updateEvent` as long as it carries no
  `recurrence`.
- **403** `read_only`, **404** `Event not found`, **502** and **503** (`CALDAV_READ_ONLY`) as for `updateEvent`.

## What others wrote

An invitation or an imported file is an object someone else wrote (`apps/api/src/calendar/received.ts`, `mailer.ts`):

- **Recipients.** An ORGANIZER or ATTENDEE that is not exactly one address (a list, a name with an address) is never
  mailed: it counts as refused. An invitation whose ORGANIZER is such a text has `organizer.email` null and is not open
  (`404 gone`). One mail goes to 200 guests at most.
- **Guests of an imported file.** Each gets `X-PLIMAIL-IMPORTED=1` on its ATTENDEE and is never mailed by Plimail: no
  update, no cancellation, even when the file names the user as organizer. Guests the user adds afterwards are.
  `Occurrence.guestsImported` (optional) says so, and the delete dialog of the web too.
- **Several organizers.** An object whose VEVENTs name different ORGANIZERs is mailed to no guest (`inviteError`).
- **Alarms.** Those of an invitation are dropped; the ones the user set on their copy stay. An import keeps at most 5 on
  each VEVENT, `DISPLAY` and `AUDIO` only.
- **File name.** A UID that is no plain file name (`[A-Za-z0-9@._-]`, 150 characters) is replaced by its hash in the
  URL of the object, as in an import.
- **Junk.** An invitation in the Junk folder (by its role, its name or the account's settings) lists, changes and
  withdraws nothing; it is answered only from its own card. One in Trash still counts as a
  revision the user has seen.

## calendar.importIcs

`POST /api/calendar/calendars/:id/import`. Auth: session. New in the rewrite (asked by the web on #49,
2026-12-03 05:36). The web reads the file itself (`FileReader`, or a mail attachment) and sends its text.

Body: `ics` (string, at most 5 000 000 characters), `dryRun` (boolean). The request body may be up to 12 MB
(JSON escaping of a 5 MB file); beyond that, or an `ics` longer than 5 000 000 characters, 413
`{ "error": "The file may be at most 5 MB" }`. Order of checks: 401, `CALDAV_READ_ONLY` 503
`{ error, code: "caldav_read_only" }` (real import only; a dry run writes nothing and is answered), 404
`Calendar not found` for a calendar that is not the user's or is ignored, 403
`{ error: "This calendar is read-only", code: "read_only" }`, then the file.

Reading the file (`packages/calendar/src/icsImport.ts`), line by line before any iCalendar parser sees it:

- the first non-blank line must be `BEGIN:VCALENDAR`, else 400 `{ error, code: "not_vcalendar" }`;
- BEGIN/END must balance, nothing may sit outside a VCALENDAR, and components nest at most 4 deep
  (VCALENDAR > VEVENT > VALARM is 3), else 400 `{ error, code: "malformed" }`;
- at most 100 000 components and 10 000 events (UIDs), else 413.
  Several VCALENDAR objects in one file are read in turn. Only VEVENTs are imported (VTODO, VJOURNAL, VFREEBUSY
  are left out); VTIMEZONEs are kept by TZID. The VEVENTs are grouped by UID: a series and its exceptions
  (`RECURRENCE-ID`) make one event and one CalDAV object, with the VTIMEZONEs its `TZID=` parameters name. A VEVENT
  without a UID gets `<sha256 of its text, 32 hex>@plimail-import`, so the same file imported twice still finds it.
  `METHOD` and the other VCALENDAR properties are dropped (CalDAV objects carry none). Each object is then read
  as the calendar will read it, under the same step budget as the sync: no readable DTSTART is a failure
  `Unreadable start (DTSTART)`, a rule that cannot reach its first occurrence within the budget (pathological
  RRULE) is `Recurrence rule too costly to read`, an object over 1 000 000 characters is `Event too large`. A huge
  `COUNT` alone is accepted: display expansion is bounded anyway.

Duplicates: an event whose UID is already in the calendar's local copy (`calendar_events.uid`) is skipped
(`duplicate: true`).

`dryRun: true` writes nothing. `dryRun: false` PUTs each new event, four at a time, to
`<calendar>/<uid>.ics` (or a SHA-256 of the UID when it is not a safe path segment) with `If-None-Match: *`,
like `calendar.createEvent`, and stores what the server holds (the sent text when the server returns an ETag,
else re-read). A `412` (an object of that name is already on the server, not yet synced) counts as skipped. No
mail is ever sent, then or later ([what others wrote](#what-others-wrote)): ORGANIZER and ATTENDEE are kept, and on a server that schedules itself (RFC 6638) they get
`SCHEDULE-AGENT=CLIENT` so the server does not invite anyone either; `Schedule-Reply: F` is sent too. An event
the server refuses goes to `failed` with the server's reason and the others go on; after 5 refusals in a row
with nothing created, the rest are reported `Not attempted` and the import stops. When nothing was created
and every write failed, the answer is the error itself: a server `403` is 403 `read_only`, a client-side
`caldav_read_only` is 503, anything else (refusal, unreachable) is 502 `{ error }`.

Response 200: `{ dryRun, total, created, skipped, failed: { summary, reason }[], items }`. `total` = events of
the file (`created + skipped + failed.length`); `items` = the first 50 readable events in file order
`{ uid, summary, start, allDay, recurring, duplicate }`, `start` an ISO instant in UTC or `YYYY-MM-DD` for an
all-day event, `summary` without control characters, at most 200 characters (`""` when the event has none).
For a dry run `created` is what the real import would create.

Source: new route; the splitting follows `calendar.publicFeed` (one VTIMEZONE per TZID).

## calendar.exportIcs

`GET /api/calendar/calendars/:id/export`. Auth: session (the web downloads it by a plain link, same origin).
404 `Calendar not found` for a calendar that is not the user's or is ignored.

A subscribed calendar is exported from the events of its last good fetch.

Response 200 `text/calendar; charset=utf-8`, `Content-Disposition: attachment; filename="<name>.ics";
filename*=UTF-8''<name>.ics` (the display name, else the name; control and path characters removed, at most 100
characters, non-ASCII as `_` in `filename`), `Cache-Control: no-store`. The body is one VCALENDAR
(`PRODID:-//Plimail//Calendar//EN`, `X-WR-CALNAME`, no `METHOD`) with every VTIMEZONE once and every VEVENT of
the calendar's local copy as the server sent it: series with their exceptions and `EXDATE`, `VALARM`,
attendees. Unlike `calendar.publicFeed`, private (any `CLASS` other than `PUBLIC`) events are kept: this is
the owner's own copy. Importing the export into the same calendar skips every event (same UIDs).

## calendar.subscribeIcs

`POST /api/calendar/subscriptions`. Auth: session. New in the rewrite (the web's "S'abonner à une URL"
dialog). A read-only calendar fed by a remote iCalendar document (a public holiday calendar, a sports schedule,
the private "secret address" of another calendar service). Nothing is ever written back to it.

Body: `url` (string, at most 2048 characters), `name` (optional, at most 200 characters; CR/LF turned into
spaces, trimmed; it becomes the calendar's `displayName`), `color` (optional `#RRGGBB`, else 400 `Invalid
color`; default `#6366f1`, stored in lower case).

The address: `webcal://` and `webcals://` are read as `https://`; any other scheme than https is 400
`{ code: "https_only" }`; a user name or password in it is 400 `{ code: "credentials" }` (never stored, never
sent); an address that does not parse is 400 `{ code: "invalid_url" }`; the fragment is dropped. The same
address subscribed to again answers the existing calendar, unchanged (keyed on its SHA-256 per user). At most 50
subscriptions per user, else 400 `{ code: "too_many" }`. One fetch at a time per user; others wait.

The fetch goes through the outbound guard of the mail image proxy (`apps/api/src/mail/outbound.ts`): https
only on every hop, the host checked as written (reserved names, IP literals in any spelling), then resolved,
every address public, and the socket opened to the checked address (no second lookup); at most 5 redirects, each
checked the same way; no cookie, no referrer, no credential; 15 s for the answer to start, 60 s in all; at most
5 000 000 bytes (a larger `Content-Length` is refused before reading). The admin's `allowPrivateHosts` does not
apply: a feed is never fetched from a private or reserved address. The body is decoded with the `charset` of
`Content-Type` (UTF-8 by default, RFC 5545).

Answers: a private or reserved address, on the first hop or after a redirect, is 400 `{ code: "blocked" }`; a
body over the cap is 400 `{ code: "too_large" }`; an answer other than 200 is 502 `The server answered HTTP
<status>`; a timeout, too many redirects or an unreachable server is 502. Nothing is stored after any of them.

Reading: the document is split like `calendar.importIcs` (`splitImport`: first line `BEGIN:VCALENDAR` else 400
`{ code: "not_vcalendar" }`, balanced components else 400 `{ code: "malformed" }`, one event per UID with its
exceptions and the VTIMEZONEs it names). More than 5 000 events is 400 `{ code: "too_many_events" }`. An event
that cannot be read is left out (logged as a count). The feed's `X-WR-CALNAME` is the calendar's `serverName`,
else the host.

Response 200: the calendar, as `calendar.listCalendars` lists it (`readOnly: true`, `subscription` set).

### Storage

`calendar_subscriptions` (migration `0067_calendar_subscriptions`): the URL encrypted under `ENCRYPTION_KEY`
(`url_enc`, it may carry a private token), its SHA-256 (`url_hash`), the host, the names, color, `visible`,
`ignored`, the last `ETag` and `Last-Modified`, `last_refresh_at`, `last_error`, `failures`,
`next_refresh_at`. `calendar_subscription_events`: one row per UID of the last good fetch (`ical`,
`range_start`, `range_end` as for `calendar_events`). Both go with the user (and the events with the
subscription). A backup carries the subscriptions (without secrets: left out), not their events: a restored
subscription is fetched again at once. The logs name the subscription id and the host, never the URL.

### Refresh

Each API process looks every 5 minutes for subscriptions that are due and not ignored, claims them one by one
(`FOR UPDATE SKIP LOCKED`, then a 10-minute lease written into `next_refresh_at`, so two processes never fetch
the same one) and fetches 5 at once, never two of the same user, 30 s each at most, with `If-None-Match` / `If-Modified-Since` when the last
answer gave a validator:

- `304`: nothing changes; it counts as a success.
- `200`: the stored events become those of the feed in one transaction: new UIDs added, changed ones rewritten,
  missing ones deleted, unchanged ones untouched. The feed's name follows `X-WR-CALNAME`.
- A success sets `last_refresh_at`, clears `last_error` and `failures`, and makes it due again in 1 hour.
- Any failure (the answers above, an unreadable document, too many events) keeps the events of the last good
  fetch, records the reason in `last_error` (what the API shows; never the URL), and makes it due again after
  1 hour × 2^(failures in a row − 1), at most 24 hours. It is logged (`warn`) with the host and the count of
  failures in a row.
- A fetch in flight when the process stops is aborted and recorded nowhere; the lease brings it back.

### Read-only

A subscribed calendar is, to every write route, a read-only calendar: `calendar.createEvent`,
`calendar.importIcs` and an `updateEvent` that moves an event into it are 403 `{ code: "read_only" }`, and so
are `calendar.updateEvent`, `calendar.deleteEvent`, `calendar.replyEvent`, `calendar.setEventReminders` and
`calendar.setEventRecurrence` on one of its events (after the `CALDAV_READ_ONLY` 503, as for any calendar).
`calendar.getEventReminders` and `calendar.getEventRecurrence` read its events like the others. Not shared,
not searched (`calendar.searchEvents`) and without reminders (`calendar.dueReminders`): a subscription shows the
feed, it does not alert.
