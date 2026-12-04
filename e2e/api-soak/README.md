# api-soak

A long run of the new backend (`apps/api` with the real IMAP engine) against the soak lab: a preview of
the G3 gate (`docs/PLAN.md`: memory stable, IDLE running, same UIDs) with the API, the WebSocket hub and
the engine together, before the shadow run on real accounts.

`lab/soak` (`pnpm lab:soak`) soaks the engine alone; this one goes through the API like the frontend does.
Do not run both on the same soak mailboxes at the same time.

## What it does

1. Creates a throwaway database in the lab Postgres (`api_soak_<run>`, schema `packages/core/test/schema.sql`)
   and drops it at the end (`--keep-db` keeps it).
2. Appends a corpus to `soak01`..`soak10` (`--seed-messages` per account, 1 in 5 in `Archive`).
3. Starts the API (`node --inspect=127.0.0.1:<port> apps/api/src/main.ts`) with
   `ALLOW_PRIVATE_IMAP_HOSTS=true` and the shadow safeguards `SMTP_DISABLED`, `CALDAV_READ_ONLY`, `CARDDAV_READ_ONLY`,
   `PUSH_DISABLED`, `OAUTH_REFRESH_DISABLED`, but **without** `IMAP_READ_ONLY`: the soak writes to the lab
   mailboxes on purpose. A random `HEALTH_TOKEN` unlocks the per-account health.
4. Registers two users (`--users`), spreads the accounts between them, each account behind its own
   Toxiproxy proxy, and keeps one WebSocket open per user (reopened after a close, counted).
5. Until `--minutes` is over:
   - another client (straight to Dovecot) appends new mail, flags, moves to `Archive` and expunges,
     every `--inject-ms` on average;
   - each user lists, opens and reads messages, marks read/unread, stars, moves and deletes through the API,
     every `--action-ms` on average;
   - every minute: RSS of the API process, its heap after a forced GC (through the inspector), its IMAP
     sockets per account (from `/proc`), `GET /api/health` (`idling`, `mode`, `lastError`, `problem` per
     account), open WebSockets;
   - every `--fault-every-minutes`: a Toxiproxy fault (cut 60 s, latency 2.5 s, hang, cut 180 s, cut of
     every account), then the time until the accounts are healthy again;
   - every `--uid-check-minutes`: UIDs, `\Seen` and `\Flagged` of every folder in Postgres
     (`is_deleted = false`, read-only session) against Dovecot, like `scripts/shadow-compare.ts`. A difference
     is read again 60 s later: what is still there is persistent, the rest was mail in flight.
   - with `--search-ms`: each user searches (`/api/search`) that often on average: two-letter words, stop words,
     negations, accents, a phrase and operators, every result in `searches.jsonl` (with whether the search
     indexes were being built);
   - with `--restart-at-minutes`: `--held-sends` sends with a 30 s undo window (needs `--smtp`), then a SIGTERM
     under load. The exit code and time, every held send in Mailpit and its Sent row, then the search indexes
     are dropped and the API starts again with the same secrets, so their background build runs over the
     synced table under a burst of searches; the boot time, the old session and the time until every account
     is healthy again.
   - with `--bulk-every-minutes`: a bulk round by the first user on one of its accounts: bulk read, unread, star,
     unstar of its INBOX (up to 500 ids), a bulk move to `Archive` and back. Each step is followed by
     `--bulk-settle-seconds` (15) so the engine's follow-up and the table statistics land, then the step's write
     cost goes to `events.jsonl` (`bulk-step`): tuples written to `messages` and `folders`
     (`pg_stat_user_tables`), change feed rows written (from its sequence `plimail_sync_seq`, exact) and WAL
     bytes (cluster wide, so other databases on the lab Postgres add noise). The other client leaves that account
     alone during the round.
   - every minute: the change feed table `sync_changes` (rows, dead tuples, size, vacuums) in `samples.jsonl`.
6. A quiet phase of 90 s, a last comparison, a summary, and the clean-up.

Exit code 0 when the verdict passes: heap slope after warm-up under `--max-heap-mb-per-hour`, no persistent
UID or flag difference, every account idling at the end, every fault recovered within 5 minutes, the API
alive, and with a restart: exit code 0 without a SIGKILL, no held send lost, the API back and healthy, the
session kept. With a restart the memory slopes span two processes: read them per segment in `samples.jsonl`. 1 otherwise, 2 when it could not run.

## Run

```bash
pnpm lab:up                                   # the lab Postgres (5433), only that is used from it
# The soak Dovecot and its Toxiproxy (IMAP 1153, API 8484, proxies 11601..11610), under a project of
# your own; the Postgres service of that file is not started but needs its variable set.
PLIMAIL_SCHEMA_SQL=$PWD/packages/core/test/schema.sql COMPOSE_PROJECT_NAME=api-soak \
  docker compose -f lab/soak/compose.yml up -d --wait dovecot toxiproxy
pnpm --filter @plimail/e2e-api-soak api-soak --minutes=90
COMPOSE_PROJECT_NAME=api-soak docker compose -f lab/soak/compose.yml down -v
```

Without Toxiproxy, `--no-faults` points the accounts straight at Dovecot.

| Flag                           | Default                                             |
| ------------------------------ | --------------------------------------------------- |
| `--minutes`                    | 90                                                  |
| `--accounts`, `--users`        | 10, 2                                               |
| `--seed-messages`              | 100 per account                                     |
| `--api-entry`                  | `apps/api/src/main.ts` of this checkout             |
| `--api-port`, `--inspect-port` | free ports picked at start                          |
| `--pg-admin-url`               | `postgres://plimail:plimail@127.0.0.1:5433/plimail` |
| `--imap-port`, `--toxiproxy`   | 1153, `http://127.0.0.1:8484`                       |
| `--inject-ms`, `--action-ms`   | 6000, 12000                                         |
| `--fault-every-minutes`        | 15 (the first at 12 min at the latest)              |
| `--uid-check-minutes`          | 10                                                  |
| `--warmup-minutes`             | 10 (left out of the memory slope)                   |
| `--max-heap-mb-per-hour`       | 10                                                  |
| `--seed`                       | random; the same seed replays the same choices      |
| `--search-ms`                  | 0 (no search load)                                  |
| `--smtp`                       | off (`SMTP_DISABLED`); on: the lab Mailpit, 1025    |
| `--mailpit`                    | `http://127.0.0.1:8025` (the lab Mailpit)           |
| `--restart-at-minutes`         | 0 (no restart)                                      |
| `--held-sends`                 | 4                                                   |
| `--bulk-every-minutes`         | 0 (no bulk rounds)                                  |
| `--bulk-settle-seconds`        | 15                                                  |
| `--out`                        | `$TMPDIR/plimail-api-soak/<date>`                   |

`--api-entry` runs another checkout's API, for example a temporary worktree with an unmerged branch.

## Output

In `--out`: `samples.jsonl` (one line a minute), `searches.jsonl` (with `--search-ms`), `events.jsonl` (`event`: faults, UID checks, errors, WebSocket
closes), `api.log` (the API's own log), `summary.txt` and `summary.json`. The summary gives RSS and heap at
the start, after warm-up and at the end with their slope in MB/h, the IMAP sockets, the event loop lag of
the API per sample window (a `monitorEventLoopDelay` histogram started through the inspector, 10 ms
resolution already taken off), the connections to the soak database from `pg_stat_activity`, per account the samples
idling outside faults and the health problems seen, each fault with its recovery time, each UID check, the
other client's operations, every API call by status with p50/p95, the WebSocket frames per type, and the
API's error and warning lines grouped by message.
