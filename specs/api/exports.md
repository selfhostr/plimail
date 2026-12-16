# Exports API

"Tout exporter" (Settings > Data): the user's own data as one archive, prepared in the background and
downloaded as a file. Every route needs a session (`401 { "error": "Not authenticated" }` otherwise).
Errors are `{ "error": string }`, with a `code` where the client may act on it.

Contract: `packages/contract/src/api/exports.ts`. Code: `apps/api/src/routes/exports.ts` (jobs) and
`apps/api/src/exports/build.ts` (content). The per-folder `.mbox` export, `calendar.exportIcs` and
`addressBooks.exportContacts` are other routes and are not changed.

## What an archive holds

A gzip-compressed tar, the container of the admin backup (`backup/archive.ts`), with these files:

| Scope      | Files                                                                                                                                                                                                                                                             |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings` | `settings/profile.json` (username, display name, preferences), `settings/accounts.json` (mail accounts: addresses, hosts, ports, sender name, signature copy, unified-inbox and mute flags, folder mappings), `settings/aliases.json`, `settings/signatures.json` |
| `rules`    | `rules/rules.json` (Plimail inbox rules), `rules/blocked-senders.json`                                                                                                                                                                                            |
| `contacts` | `contacts/contacts.vcf` (the app's contacts, vCard 3.0, automatically collected addresses left out), `contacts/book-NN-<name>.vcf` for each synchronized CardDAV book                                                                                             |
| `calendar` | `calendars/NN-<name>.ics`, one per calendar that is not ignored, as `calendar.exportIcs` writes it                                                                                                                                                                |

Always present: `manifest.json` (`format: "plimail-export"`, `version`, `createdAt`, `scopes`, counts) and
`readme.txt`.

**Mail is not exported.** Messages stay on the user's IMAP server; the archive is not a mail backup. There is
no `mail` scope: it is refused like any unknown scope (`400`), and the web says so in one sentence (mails stay
with the provider; use the per-folder `.mbox` export or an IMAP client). Tasks are not exported either: they
are read live from the user's CalDAV server and stay there (`GET /api/tasks/lists/:id/export` is not part of
this work). A server-side Sieve script is not stored by Plimail either; the Plimail rules are.

**No secret is exported.** Mail account passwords (IMAP and SMTP), OAuth access and refresh tokens, CalDAV and
CardDAV passwords, PGP private keys, TOTP secrets, password and PIN hashes, API tokens and sessions are never
read: every exported column is named in `exports/build.ts`, so a column added to a table later is not
exported until a person decides it should be. Preference keys that look like a credential (`secret`, `token`,
`password`, `private`, `api key`...) are left out too. After a restore the user signs in to their accounts
again. `routes/exports.test.ts` plants a value in each secret column and searches the archive for it.

Only the signed-in user's rows are read.

## Jobs

A job lives in the memory of the API process: it does not survive a restart (the client then reads `404` and
starts again). At most **one archive per user** is kept: starting a new one drops the previous one.

- Lifetime: a finished archive can be downloaded, any number of times, for **24 hours**, then it is deleted
  (on the next request and by a timer). A failed job is forgotten after an hour.
- Size: at most 128 MB of data before compression and 64 MB compressed; beyond that the job ends `failed`
  with `error` "Your data is too large for one archive."
- One job at a time per user. At most 2 builds at once on the server.
- Rate limit: 5 archives per user per hour.
- Memory: the container is read-only and writes nothing to disk, so archives stay in RAM under one budget
  for the whole process, **256 MB**: the finished archives plus 64 MB reserved for each build under way. A
  start that would pass it first drops archives of other users that were already downloaded at least once,
  oldest first (they then read `404`); if that is not enough it is refused with `429` (a user's own previous
  archive does not count, since the new one replaces it). A start refused for room does not count against
  the hourly limit.
- Shutdown: builds under way are aborted (they stop at their next step) and awaited for at most 3 s before
  the database pool closes; the jobs are lost with the process.

## exports.start

`POST /api/exports`. Body `{ scopes: ("settings" | "contacts" | "calendar" | "rules")[] }`, at least one.

- `200 ExportJob` `{ id, status: "queued" | "running" | "ready" | "failed", progress: 0-100, size: bytes | null, error: string | null }`.
  The job starts at once; poll `exports.get`.
- `400` an unknown scope (`mail` and `tasks` included), an empty list, or a body that is not that shape.
- `409 { code: "export_running" }` the user already has an archive being built.
- `429` with `Retry-After`: the hourly limit (`"Too many exports. Try again later."`), the server is already
  building two archives (`"The server is busy with other exports. Try again in a moment."`, 30 s), the memory
  budget is full (`"The server holds too many export archives right now. Try again later."`: 30 s while
  another build runs, else until the oldest archive expires, at least 60 s), or the server is stopping
  (`"The server is restarting. Try again in a moment."`, 30 s). A build aborted by a shutdown ends `failed`
  with that last message.

## exports.get

`GET /api/exports/:id`. `200 ExportJob`; `404` for an unknown, expired or another user's job (the same answer
for all three).

## exports.download

`GET /api/exports/:id/download`. `200` the archive: `Content-Type: application/gzip`,
`Content-Disposition: attachment; filename="plimail-export-YYYY-MM-DD.tar.gz"`, `Cache-Control: no-store`.
`404` as `exports.get`; `409 { code: "export_not_ready" }` while the job is `queued`, `running` or `failed`.
