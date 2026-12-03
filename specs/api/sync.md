# Sync API

What a user can see of the synchronisation of their own mail accounts. New in the rewrite: the old backend
had no such route (the old frontend only showed `sync_error` from `accounts.list`). Asked by the new web
client (#49, 2026-12-02 18:22) to show an account that no longer syncs. Contract:
`packages/contract/src/api/sync.ts`.

## sync.status

`GET /api/sync-status`. Session required (401 `{ "error": "Not authenticated" }` without one, like every
session route). No query, no body.

`200 { "accounts": AccountStatus[] }`, one entry per mail account of the session user, enabled or not, in
the order of `accounts.list` (`sort_order`, then creation). Only the user's own accounts are read (INV-24).

`AccountStatus`:

| Field                 | Type                                                         | Meaning                                                                                                                          |
| --------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `accountId`           | uuid                                                         | the account                                                                                                                      |
| `state`               | `idle` `syncing` `polling` `reconnecting` `failed` `stopped` | the engine's verdict (below)                                                                                                     |
| `mode`                | `idle` `poll` or null                                        | as `MailEngine.health`; null when not connected                                                                                  |
| `connected`, `idling` | boolean                                                      | as `MailEngine.health`                                                                                                           |
| `pollIntervalSec`     | integer or null                                              | for a polled account (`mode: "poll"`), the user's `syncInterval` as the engine applies it (15 to 120 s, else 60); null otherwise |
| `lastSyncAt`          | ISO or null                                                  | the engine's last successful sync, else `email_accounts.last_sync`                                                               |
| `cooldownUntil`       | ISO or null                                                  | end of the reconnect backoff, when the account waits after a failure                                                             |
| `recentErrors`        | `{ at, code, error }[]`                                      | the `account_error` events this process saw for the account, most recent first, 10 at most                                       |
| `folders`             | `{ path, lastSyncAt, lastMembershipCheckAt, synced }[]`      | every folder row of the account, by path                                                                                         |

`state`: the real engine reports it (`idle` = IDLE running, `syncing` = connected and catching up or about
to enter IDLE, `polling` = polled without IDLE, `reconnecting` = waiting for the next attempt after a
failure, `failed` = reconnects keep failing or an invariant is broken, `stopped` = not running). When an
engine gives none, it is read from the other fields: `reconnecting` while `cooldownUntil` is in the future,
`failed` when not connected with an error, `stopped` when not connected without one, `polling` for
`mode: "poll"`, `idle` when idling, `syncing` otherwise. A disabled account is always `stopped`, `mode: null`,
not connected, without asking the engine.

`recentErrors` is held in memory: it starts empty when the process starts, and the account's current error
stays readable as `sync_error` in `accounts.list`. An error equal to the latest one (same `code` and text)
moves that entry's `at` instead of adding a line. `code` is an `AccountErrorCode`, as in `account_error`.

Folders: `lastSyncAt` is the time of the folder's last sync checkpoint (`folders.updated_at`),
`lastMembershipCheckAt` the last re-check of its UIDs against the server (`folders.status_synced_at`), null
before the first one. `synced` is `true` for every folder until the choice of synced folders exists
(`accounts.setSyncedFolders`); it then follows that choice, as in `mail.listFolders`.

No new WebSocket event: the web reads the route again on `account_connected`, `account_error`,
`folders_synced` and `sync_complete`, and every 30 s while the page is open. The route reads the database
once per call plus `MailEngine.health` per enabled account; it writes nothing and reaches no server.

Errors: 401; any other failure is the generic 500.

Source: none in the old backend (new route); `MailEngine.health` in `packages/contract/src/mailEngine.ts`,
engine states in `packages/imap/src/conn/manager.ts` (`health`, `assess`).

## sync.now

`POST /api/sync/now`, body `{ "kind": "mail" | "calendar" | "contacts", "accountId"?: uuid }`. Session required.
The button "Synchroniser maintenant" of the web. Always `202 { "ok": true }` once the account is the user's
(404 `{ "error": "Account not found" }` for an id that is not theirs, 400 for a bad body): the web may call it as
often as the user clicks, the server decides what happens.

- At most one run per account and kind at a time: a call while one is under way joins it.
- After a run, the account is left alone for a cooldown (mail 60 s, calendar and contacts 30 s): a call inside it
  does nothing.
- Mail never opens a connection of its own: it wakes the account's sync cycle (one INBOX tick on the connection
  it holds, or the poll tick of a poll-only account, inside the host's budget). An account that is not connected
  is left to its reconnect ladder.
- Without `accountId`, every enabled account of the user of that kind.
- Tasks have no local copy and no route: the web refetches them.
