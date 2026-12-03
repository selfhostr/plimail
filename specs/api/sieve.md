# Server filters and out-of-office API (Sieve)

Settings > Server filters (`ServerFiltersSection.jsx`) and Settings > Out of office (`VacationSection.jsx`) edit
the Sieve scripts (RFC 5228) the user's mail server runs on delivery, over ManageSieve (RFC 5804). Plimail writes
its rules and its out-of-office reply (RFC 5230 vacation) into one script, named `plimail`. To make it run, it
activates it, or adds an include of it to the user's active script and changes nothing else there; any other
script is replaced, or made inactive, only when the request says the user confirmed it. Every script is checked by the
server (CHECKSCRIPT) before it is stored. Mounted at `/api/sieve`. Every route needs a session
(`401 { "error": "Not authenticated" }` otherwise). Errors are `{ "error": string }`, most with a `code`.

Contract: `packages/contract/src/api/sieve.ts` (`sieveRoutes`). The protocol client, Plimail's script and its
placement are `packages/sieve` (laupernoe's `noe/sieve-complete`, which replaces PR #127; `README.md` there); the routes are `apps/api/src/routes/sieve.ts`, the
session per account `apps/api/src/sieve/accountSieve.ts`.

Old paths below are in the old backend (`backend/src/...`); "front" paths are in `frontend/src/...`.

## Connection

- **Which account.** `:accountId` must be a UUID of one of the user's accounts with protocol `imap`; otherwise
  `404 { "error": "Not found" }`, before any connection. The front lists only accounts that are not POP3, not
  OAuth and not disabled (`sieveAccounts`, front `components/ServerFiltersSection.jsx` l. 31-33).
- **Which server.** The account's IMAP host, port 4190, STARTTLS. There is no discovery beyond that (no SRV
  record, no other port), as in the old backend. The account's password goes only to one of its own mail hosts
  (IMAP or SMTP host, compared without case or trailing dot); an account with no IMAP host answers
  `400 sieve_host_refused`.
- **Which login.** `auth_user`, else the email address, and the stored IMAP password decrypted on the server.
  An OAuth account has no password for ManageSieve: `sieve.status` answers `{ supported: false, reason: "oauth" }`,
  the other routes `400 sieve_oauth_unsupported`. No stored password, or one that cannot be decrypted:
  `400 sieve_no_password`. Nothing is sent in these cases.
- **Policy (system settings, the same as for IMAP accounts).** A host that resolves to a private, loopback or
  reserved address is refused unless `allow_private_hosts` (`400 sieve_host_refused`, no connection); the client
  connects to the address that was checked. The password leaves only over TLS: a server without STARTTLS is
  used in plain text only with `allow_insecure_tls` (otherwise `reason: "no_starttls"`), and the account's
  `imap_skip_tls_verify` skips the certificate check only with `allow_insecure_tls` too. SASL PLAIN only.
- **One session at a time per account**, so two saves cannot interleave their read and write of the script: in
  the process, and across API replicas through a Postgres advisory lock held for the whole session (the
  out-of-office reply and its upkeep take the same lock).
- **Login failures.** After the server refuses the login, the same stored password is not tried again for
  10 minutes (the route answers `502 sieve_auth_failed` at once): a wrong password sent again and again gets an
  address banned by the server's fail2ban. A new password (account update) is tried at once.
- **Order of the first checks**, on every route, as the old backend's router: `503 sieve_read_only` (write routes
  only), then `404 Not found` for an `:accountId` that is not a UUID, then the name (`Invalid script name`), then
  the body, then the account lookup and the rate limit. A body that is malformed in some other way answers its
  400 only after those.
- **Rate limit.** 20 sessions a minute per user, every route counted (each is a login on the mail server):
  `429 { "error": "Too many requests to the mail server; try again in a minute", "code": "rate_limited" }`.
  Checked after the account is found, before connecting.
- Every command has a 15 s deadline; a session that misses it is destroyed.
- **Body flags.** `activate`, `replaceActive` and `overwrite` are booleans in the front's requests. Any other
  value is read as the old router read it: absent takes the route's default, anything else counts by its
  truthiness (`null`, `0`, `""` are false; `1`, `"yes"` are true). It is never a 400 (`backend/src/routes/sieve.js` l. 163,
  178-180, 193, 208-210, 222-224, 231, 240).

Differences from the old backend, on purpose: plain-text ManageSieve is possible when the administrator allows
insecure TLS (the old one always required STARTTLS; the lab's Dovecot has none); a save that finds the user's script active
includes Plimail's script in it when the server has `include`, instead of asking (see "Plimail's script").

Source: `backend/src/services/sieveAccount.js` l. 1-73, `backend/src/services/mailPasswordHosts.js` l. 1-11,
`backend/src/services/manageSieve.js` l. 1-20, 327-375, `backend/src/routes/sieve.js` l. 19-52;
front `components/ServerFiltersSection.jsx` l. 31-51.

## Plimail's script

Plimail generates the whole `plimail` script from the rules and the reply (`generateScript`), and reads it back by
parsing it (`readScript`): `managed` when generating again gives the same text, `edited` when it does not (a hand
edit; `filters` is still set when it reads as rules), `legacy` for the old backend's format (one `# plimail-meta:`
line), `absent` when there is none. An `edited` script is replaced by a rules or reply save only with
`overwrite: true` (`409 plimail_edited` otherwise); a `legacy` one is read (its rules in the screen's form) and
replaced on the next save.

Where it runs (`planPlacement`), on a rules or reply save with `activate` (the default) and no `replaceActive`:

- no active script: `plimail` is activated;
- `plimail` is active, or the active script already has `include :personal "plimail";`: nothing more;
- the user's script is active and the server has the `include` extension (RFC 6609): `require "include";` and
  `include :personal "plimail";` are added after its leading `require`s, the rest of it kept byte for byte (that
  script is checked and stored again);
- otherwise `409 { code: "other_active", active }`, before anything is written.

`replaceActive: true` stores `plimail` and makes it the active script (the user confirmed); `activate: false` only
stores it.

- A rule, in the form of the Server filters screen (`FilterRule`): `{ field: "from" | "subject" | "recipient",
  contains, action: "move" | "markRead" | "delete" | "redirect", folder?, address? }`, converted to and from the
  package's richer rules (`fromFilterRules`, `toFilterRules`). At most 100. `contains` is one line of at most 200 characters; `move` needs
  `folder`, `redirect` a valid `address`. `delete` files into the account's Trash folder (never discards).
- The reply: `{ enabled, subject, body, start, end, days, addresses }`. `subject` at most 200 characters (the route enforces it, the shared model allows more), `body`
  at most 4000 and required when `enabled`; `start`/`end` `YYYY-MM-DD` or null, `end` not before `start`; `days`
  1 to 30 (default 7); at most 20 `addresses`. A reply that is off keeps its text.
- Extensions: `move` and `delete` need `fileinto`, `markRead` `imap4flags`, an enabled reply `vacation`, plus
  `date` and `relational` with dates. A missing one: `400 { code: "extension_missing" }`, nothing stored.
  `delete` with no Trash folder: `400 { code: "no_trash" }`.

Source: `backend/src/services/sieveScript.js` l. 1-140; `packages/sieve/README.md` and `src/install.ts`.

## Errors

| Status | `code`                                                                                         | When                                                                                                                                       |
| ------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 400    | none                                                                                           | `Invalid script name` (empty, over 128 characters, control characters), `Script content is required`, `Script is too large` (over 256 KiB) |
| 400    | `invalid_rule` (with `index`), `invalid_vacation`, `unknown_folder`                            | the body of the rules or reply editor                                                                                                      |
| 400    | `extension_missing`, `no_trash`, `invalid`                                                     | the script cannot be generated                                                                                                             |
| 400    | `sieve_oauth_unsupported`, `sieve_no_password`, `sieve_host_refused`, `sieve_invalid_argument` | the account or the request cannot be sent                                                                                                  |
| 404    | none                                                                                           | `Not found` (account), `No such script` (`sieve.setActive`)                                                                                |
| 409    | `other_active` (with `active`), `not_plimail` (with `name`), `plimail_edited`                  | needs the user's confirmation; nothing was written                                                                                         |
| 422    | `sieve_rejected` (with `serverCode`, e.g. `NONEXISTENT`)                                       | the server answered NO; `error` is its text (for a script, the error it found)                                                             |
| 429    | `rate_limited`                                                                                 | see "Connection"                                                                                                                           |
| 502    | `sieve_auth_failed`, `sieve_unavailable`, `sieve_failed`                                       | login refused; server unreachable, timeout, no STARTTLS, TLS failure, no SASL PLAIN, connection closed or not ManageSieve; anything else   |
| 503    | `sieve_read_only`                                                                              | script writes switched off (below)                                                                                                         |

The front (`errorText`, front `components/ServerFiltersSection.jsx` l. 44-51) has its own text for
`sieve_rejected` (with the message), `sieve_auth_failed`, `extension_missing`, `no_trash`, `invalid_rule`,
`unknown_folder` and `rate_limited`, a generic one for the rest; it turns `other_active`, `plimail_edited` and
`not_plimail` into a confirmation and sends the request again with the matching flag. `api.js` copies `code` and
`active` from the error body onto the error (front `utils/api.js` l. 62-72).

Source: `backend/src/routes/sieve.js` l. 27-38, 151.

## Script writes switched off

With `SIEVE_READ_ONLY` or `IMAP_READ_ONLY` set (the shadow run on real accounts sets `IMAP_READ_ONLY=1`,
`deploy/shadow/compose.yml`), no command that changes a server is sent: `sieve.saveRules`, `sieve.saveFilters`, `sieve.saveVacation`,
`sieve.saveScript` and `sieve.setActive` answer `503 { "error": "Server filters cannot be changed on this
server (SIEVE_READ_ONLY).", "code": "sieve_read_only" }` before anything else (no account lookup, no
connection), and the session the routes get refuses PUTSCRIPT and SETACTIVE as a second lock. `sieve.status`,
`sieve.getScript` and `sieve.check` still log in and read (CHECKSCRIPT stores nothing). Both variables fail
closed: any value but empty, `0` or `false` turns writes off (the mail engine reads
`IMAP_READ_ONLY` the same way). Read at every request. While on, the API logs at boot
`SIEVE_READ_ONLY: no Sieve script is written to any ManageSieve server` (`SIEVE_READ_ONLY_BOOT_LINE`,
`apps/api/src/sieve/readOnly.ts`). `sieve.status` says so with `writable: false`, and the filters screen shows
them read only.

Source: new (the old backend had no shadow run); same pattern as `CALDAV_READ_ONLY` (`specs/api/calendar.md`).

## Forwarding to a new address

Mail sent on to an address outside the user's mailboxes is how a stolen session becomes a lasting leak. So a
save that adds a NEW external forward target needs a fresh re-authentication, on every path that can add one:
`sieve.saveFilters`, `sieve.saveRules` (`redirect` rules), `sieve.saveScript` (the targets are read from the raw
text: the arguments of `redirect` and the `mailto:` of `notify`, never words inside strings or comments) and the
inbox rules (`rules.create`, `rules.update`, `forward` actions; specs/api/rules.md).

- New: a target of the new script (or rules) that the script being replaced did not have (for inbox rules: no
  rule of the user had), compared without case and without a `+tag`. The addresses of the user's mail accounts
  and their aliases, and the account's login, are never external.
- The check is `requireReauth` (as for the recovery email): `currentPassword` in the body, or a sign-in or
  password check of the last 10 minutes. Otherwise `403 { code: "reauth_required" }`; a wrong password `403
  wrong_password`; too many attempts `429 rate_limited`. Nothing is written then. A correct password counts as a
  re-authentication for 10 minutes.
- Each new target, once saved, writes an `auth_events` row `mail_forward_added` (user, IP, success) and logs its
  domain (never the whole address) with the path it came from. `auth_events` has no detail column; adding one is
  a migration left for later.

Source: new.

## sieve.status

`GET /api/sieve/:accountId`. Session.

`200`, one of:

- `{ "supported": true, "implementation": string | null, "extensions": string[], "scripts": [{ "name",
  "active" }], "active": string | null, "otherActive": string | null, "placement", "canInclude", "plimail": {
  "exists", "managed", "rules": Rule[], "vacation": Reply | null, "content": string | null } }`. `extensions` are
  lower-cased. `active` is the active script. `otherActive` is the active script when it is not `plimail` and
  does not include it, else null. `placement` (new): `active`, `included` or `inactive`; `canInclude` (new):
  false when a save would answer `other_active`. `plimail.exists`: the server has a script named `plimail`;
  `content` is its text (null when there is none); `managed`: it is `managed` or `legacy` and its rules fit the
  screen's form (otherwise the screen opens the raw editor); `rules` are those rules (`[]` when they do not fit),
  `vacation` the reply, also for a script edited by hand when it still reads as rules. New (additive):
  `writable` (false while script writes are switched off); `plimail.filters`, every filter of the script in
  order as `sieve.saveFilters` takes them (`[]` with no script, the old backend's rules converted, null for a
  script edited by hand, which the screen shows read only); `plimail.revision`, a short hash of those filters
  (absent when `filters` is null).
- `{ "supported": false, "reason": string }`: the server cannot be used for Sieve. `reason` is `oauth`,
  `unreachable`, `timeout`, `no_starttls`, `tls_failed`, `no_plain`, `closed` or `protocol`. Logged at info.

Errors: `400` (no password, host refused), `404`, `422` (a command refused), `429`, `502 sieve_auth_failed` or
`sieve_failed`.

Effects: one session: LISTSCRIPTS, GETSCRIPT `plimail` when it exists, GETSCRIPT of the active script (to see
whether it includes `plimail`). The Trash folder is read from the database (to recognize `delete` rules).
Nothing is written.

Known gap: the Out of office screen shows its reply as running only when `active` is `plimail`, so a reply that
runs through an include reads as "not active" there (the frontend is unchanged).

Front: both screens load it when they open and after every save (`ServerFiltersSection.jsx` l. 236-252,
`VacationSection.jsx` l. 63-77). With `supported: false` they show "unsupported" and `reasonText(reason)` (own
texts for `oauth`, `no_starttls`, `tls_failed`, `no_plain`, "unreachable" for the rest). A non-200 answer shows
`errorText` as `loadError`. Server filters reads `implementation`, `otherActive`, `scripts`, `plimail.rules`,
`plimail.exists`, `plimail.managed` (exists and not managed opens the raw editor) and `plimail.content`; Out of
office reads `extensions` (`vacation`; `date` and `relational` for the dates), `active` (the reply runs only
when `active` is `plimail`) and `plimail.vacation`.

Source: `backend/src/routes/sieve.js` l. 63-92.

## sieve.getScript

`GET /api/sieve/:accountId/scripts/:name`. Session.

`200 { "name": string, "content": string }`. `:name` is URL-decoded; an invalid name answers `400 Invalid script
name` before the account is looked up. A script the server does not have: `422 sieve_rejected` with
`serverCode: "NONEXISTENT"` (the front only asks for names the status listed).

Effects: one GETSCRIPT. Nothing is written.

Front: the raw editor, when another script is picked (`ServerFiltersSection.jsx` l. 133-145).

Source: `backend/src/routes/sieve.js` l. 94-104.

## sieve.check

`POST /api/sieve/:accountId/check`. Session. Body `{ "content": string }` (line ends sent as CRLF).

`200 { "warnings": string | null }`: the server accepts the script. An invalid one: `422 sieve_rejected`, `error`
being the server's message. No content: `400 Script content is required`; over 256 KiB: `400 Script is too
large`.

Effects: one CHECKSCRIPT; nothing is stored. Allowed while script writes are switched off.

Front: "Check" in the raw editor (`ServerFiltersSection.jsx` l. 147-158).

Source: `backend/src/routes/sieve.js` l. 57-61, 106-116.

## sieve.saveRules

`PUT /api/sieve/:accountId/rules`. Session. Body `{ "rules": Rule[], "activate"?: boolean = true,
"replaceActive"?: boolean = false, "overwrite"?: boolean = false }`.

Order: `503 sieve_read_only` when writes are off; the rules are checked (`400 invalid_rule` with the message and
the rule's `index`; `rules` not a list: `Rules must be a list`); the account (`404`, `429`); every `move` folder
must be a folder of the account in the database (`400 { "error": "No folder named \"X\"", "code":
"unknown_folder" }`); `delete` rules resolve the Trash folder (the account's `trash` mapping when usable, else
`\Trash` or a top-level Trash-like name). Then in one session: LISTSCRIPTS; GETSCRIPT `plimail` when it exists;
`409 plimail_edited` for a script edited by hand without `overwrite`; the script is generated with these rules
and the reply already stored (`400 extension_missing` / `no_trash`); then it is placed as in "Plimail's script"
(`409 other_active`), with CHECKSCRIPT (`422` when refused) before each PUTSCRIPT, and SETACTIVE when needed.

`200 { "ok": true, "warnings": string | null, "active": string | null, "placement"?: "active" | "included" }`:
`active` is the script that now runs Plimail's (`plimail`, or the user's script that includes it); with
`activate: false`, the script that was active, and no `placement`. `warnings` is the server's CHECKSCRIPT warning
on the paths that store only `plimail`, else null.

Front: "Save rules" (`ServerFiltersSection.jsx` l. 266-283), then reloads the status. The "other active"
confirmation offers `replaceActive: true` or `activate: false` ("save without activating").

Source: `backend/src/routes/sieve.js` l. 118-189.

## sieve.saveFilters

`PUT /api/sieve/:accountId/filters`. Session. New (the old backend has no such route). Body `{ "filters":
Filter[], "revision"?: string, "activate"?: boolean = true, "replaceActive"?: boolean = false }`. The whole list
is sent each time: creating, editing, reordering, turning a filter on or off and removing one are all a save of
the new list.

A `Filter` is `{ "name": string, "logic": "all" | "any", "conditions": Condition[] (1 to 20), "actions":
Action[] (1 to 10), "stop": boolean, "enabled"?: false }`, at most 100 of them:

- Condition: `{ "field", "operator", "value", "headerName"? }`. `from`, `to`, `recipient` (To or Cc), `subject`
  and `header` (with `headerName`) take `contains`, `not_contains`, `equals`, `starts_with`, `ends_with`;
  `equals` and the two `:matches` forms compare the address alone on `from`, `to`, `recipient`. `size` takes
  `over` or `under` and a value of 1 to 9 digits with an optional `K`, `M` or `G` (`500K`), written in upper
  case. One-line values of at most 500 characters.
- Action: `{ "type": "fileinto", "folder" }` (a folder of the account in the database), `{ "type": "addflag",
  "flag" }` (`\Seen` marks read, `\Flagged` flags; a keyword atom is kept), `{ "type": "discard" }`, `{ "type":
  "redirect", "address", "copy" }` (`copy: true` keeps the message in the mailbox too, Sieve `:copy`).
- A filter that files and flags writes its flags on each filed copy only (`fileinto :flags [...]`, RFC 5232): a
  global `addflag` would also flag what later filters file and the message kept in INBOX. Its `addflag` actions
  are then listed first when read back. A filter that flags without filing uses `addflag` (the kept message).
- `stop`: no later filter runs on a message this one matched. `enabled: false` keeps the filter in the script
  behind `if allof (false, ...)`, so it never matches and its text survives.

Order: `503 sieve_read_only` when writes are off; `404` for an `:accountId` that is not a UUID; the filters are
checked (`400 { error, code: "invalid_rule", index? }`; `filters` not a list: `Filters must be a list`); the
account (`404` for another user's, a POP3 one or an unknown id; `429`); then the redirect safety, before any
connection: a `redirect` to the account's own address, login or one of its aliases, with or without a `+tag`
(`400 redirect_loop`, with `index`), more than 4 redirects in one filter (`400 too_many_redirects`; Dovecot runs
at most 4 per message by default); every `fileinto` folder of a filter that is on must be a folder of the
account (`400 unknown_folder`, with `index`; a filter that is off may keep a folder that is gone). Then in one session:
LISTSCRIPTS, GETSCRIPT `plimail`; a script edited by hand answers `409 plimail_edited` and is never rewritten from
here (there is no `overwrite`: the raw editor of `sieve.saveScript` is the only way to replace it); a `revision`
that is not the one of the filters stored now answers `409 { code: "stale" }` (another tab or device saved in
between; the out-of-office reply is not part of it, so saving the reply does not make the filters stale); a new
external forward target answers `403 reauth_required` (see "Forwarding to a new address"). The
script is generated with these filters and the reply already stored, which stays as the Répondeur page wrote it
(`400 extension_missing` when the server lacks `fileinto`, `imap4flags` or `copy` for them), then placed as in
"Plimail's script" (`409 other_active` unless `replaceActive` or `activate: false`), with CHECKSCRIPT (`422`)
before each PUTSCRIPT.

`200` as `sieve.saveRules`.

Front: Réglages > Règles et filtres > Filtres du serveur, "Enregistrer les filtres", with the revision the
editor started from, then reloads the status. On `stale` it reloads the filters from the server, drops the
changes made here and says so. On `reauth_required` it asks for the password and sends the save again with
`currentPassword`.

Source: new; the rule model is `packages/sieve` (`validateFilters`, `generateScript`, `readScript`).

## sieve.saveVacation

`PUT /api/sieve/:accountId/vacation`. Session. Body `{ "vacation": Reply, "activate"?: boolean = true,
"replaceActive"?: boolean = false, "overwrite"?: boolean = false }`. After a successful save, the out-of-office
reply settings of the account follow it (specs/api/autoreply.md, "A vacation already on the server").

Like `sieve.saveRules`, with the reply checked first (`400 { error, code: "invalid_vacation" }`, also for a
`vacation` that is not an object). A falsy `start` or `end` of any type (`null`, `""`, `0`, `false`) is no date,
as in the old `validateVacation` (`backend/src/services/sieveScript.js` l. 87-88). A `vacation` sent as a list is refused
(`Invalid out-of-office reply`); the old backend took it for an object and stored an empty reply that was off,
wiping the text: intended and the rules already stored kept. Turning the reply off keeps its text in the
script, inside `if false { ... }`. `200` as `sieve.saveRules`.

Front: "Save" on Out of office (`VacationSection.jsx` l. 30-40, 88-103): empty dates as null, the addresses split
on spaces, commas and semicolons, `days` as a number.

Source: `backend/src/routes/sieve.js` l. 191-213.

## sieve.saveScript

`PUT /api/sieve/:accountId/scripts/:name`. Session. Body `{ "content": string, "activate"?: boolean = false,
"overwrite"?: boolean = false, "replaceActive"?: boolean = false }`.

The raw editor. `503` when writes are off; name and content checked as in `sieve.getScript` and `sieve.check`;
the account. Then: a script that exists and is not `plimail` is replaced only with `overwrite` (`409 { code:
"not_plimail", name }`); with `activate`, another active script needs `replaceActive` (`409 other_active`);
CHECKSCRIPT; PUTSCRIPT of the content as sent (CRLF line ends); SETACTIVE when asked. `200` as
`sieve.saveRules` without `placement`. Saving `plimail` by hand is allowed: it then reads as edited.

Front: the raw editor's "Save" (`ServerFiltersSection.jsx` l. 160-175).

Source: `backend/src/routes/sieve.js` l. 118-154, 215-226.

## sieve.setActive

`POST /api/sieve/:accountId/active`. Session. Body `{ "name": string | null, "replaceActive"?: boolean = false }`.
`name: null` (or absent) deactivates every script.

`503` when writes are off; an invalid name `400 Invalid script name`; the account. Then: a name the server does
not list: `404 { "error": "No such script" }`; another script than `plimail` active, not the one named, and no
`replaceActive`: `409 { code: "other_active", active }` (Plimail's own script can always be replaced or turned
off); SETACTIVE when the active script changes. `200 { "ok": true, "active": string | null }`.

Front: "Activate" next to each script, "Deactivate" next to Plimail's when active (`ServerFiltersSection.jsx`
l. 285-298, 355-361).

Source: `backend/src/routes/sieve.js` l. 228-249.
