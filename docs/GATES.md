# Validation gates, surface side

One sheet per gate of `docs/PLAN.md` (G0 to G4): the criterion, the commands that check it in this repository
today, what they need, how to read the result, where things stand and what is left. It covers the surface
(`apps/api`, `packages/contract`, `packages/smtp`, `packages/calendar`, `e2e/`). The engine side (sync, IDLE,
labo of `packages/imap`) is laupernoe's; the shadow run and the cutover scripts are hers too (`deploy/shadow`,
`deploy/cutover`), and this sheet only lists the surface points of G3 and G4.

Figures are those known when the sheet was written (see the date in the last section). PR numbers are
`selfhostr/plimail` pull requests; "open" means not on `main` yet, so the command may not exist on a fresh
checkout until it merges.

Common prerequisites of the `e2e/` runs:

- `pnpm install --frozen-lockfile`, Docker, `pnpm lab:up` (Dovecot 1143, Mailpit 1025/8025, Toxiproxy,
  Postgres 5433). The shared lab is also used by others: never stop it without saying so on #49.
- Lab mailboxes are split by use so runs do not disturb each other: `u1` to `u3` belong to `lab:seed` and the
  engine's tests, `u4` and `u5` to the contract tests, `u6` (old backend) and `u7` (new backend) to the HAR
  journey, the render differential and the cutover check. If the shared Dovecot lacks `u6`/`u7`, run a private
  one (see `e2e/README.md`, HAR section).
- The old backend is the published image `ghcr.io/laupernoe/plimail:latest` (`e2e/legacy`); nothing is built.
- Never talk to a real mail server and never send real mail. The lab has no TLS.
- Stop what you start: `docker compose ... down -v`. The disk is tight; do not build images for nothing.

## G0, contract

**Criterion.** The contract tests pass 100 % against the **old** backend.

**Command.**

```bash
pnpm lab:up
docker compose -f e2e/legacy/docker-compose.yml up -d --wait      # needs e2e/legacy/.env (copy .env.example)
pnpm test:contract                                                # CONTRACT_TARGET=legacy, the default
CONTRACT_REPORT=report.json pnpm test:contract                    # also a JSON report
docker compose -f e2e/legacy/docker-compose.yml down -v
```

The same suite runs against the new backend with `CONTRACT_TARGET=new` (it also runs the `legacySkip` cases,
the V1.1-empty routes) and `CONTRACT_BASE_URL` pointing at `apps/api`; see `e2e/README.md` for the exact
environment (`DATABASE_URL`, `SESSION_SECRET`, `ENCRYPTION_KEY`, `CONTRACT_MAIL_HOST=127.0.0.1`,
`CONTRACT_SEED`). `CONTRACT_DOMAINS=auth,admin,...` restricts the run to some domains.

**Prerequisites.** Lab, old backend and Radicale (both in `e2e/legacy`), mailbox `u5` (main account) and `u4`
(second account, read only). A fresh backend: the first `POST /api/auth/register` becomes admin.

**Reading the result.** A summary table per domain, with one of `pass`, `fail`, `skip` (the fixture says why)
or `todo` (a route without a fixture). The run also checks that every route without a session answers 401 and
that every WebSocket frame matches `WsServerEvent`.

**Green means:** 0 `fail` and 0 `todo`. `skip` is allowed only with a stated reason (outside traffic such as
Gravatar and autodiscover; V1.1-empty routes, which are `legacySkip`).

**State.** Green: **222 pass, 0 fail, 0 todo, 103 skip** on the old backend, two runs in a row (#57, closes #6).
The unit tests of the harness run in CI (`check`). Against the new backend the contract run is the first step
of G2 (below); on the fake engine CI runs it for the non-mail domains (#113, open, its CI is green: 436
passed, 4 skipped).

**Left.** Merge #113. The mail domains are prepared in #147 (open, draft, depends on #113 and #80): with the real
engine merged locally it gave 595 passed, 4 skipped, 1 failed (`calendar.replyInvitation [mail invitation]`,
the invitation hook not wired in `main.ts` yet). Its job stays red until #80 is on `main`. Then `CONTRACT_SKIP`
is dropped and the job runs with the lab and `CONTRACT_SEED=1`.

## G1, package

**Criterion.** Unit tests and lab tests of the package are green, at every merge.

**Commands.**

```bash
pnpm check                                              # biome + typecheck + tests of affected packages
pnpm biome ci .
pnpm turbo run typecheck typecheck:test test            # what the CI job `check` runs
pnpm turbo run test --filter=@plimail/api               # one package
# with the lab (what the CI job `lab` runs):
pnpm lab:up && pnpm lab:testdb
export PLIMAIL_TEST_DATABASE_URL=postgres://plimail:plimail@localhost:5433/plimail_test
pnpm turbo run test --concurrency=1                     # unit tests plus every *.pg.test.ts
pnpm test:lab && pnpm --filter @plimail/imap test:lab && pnpm --filter @plimail/smtp test:lab
pnpm --filter @plimail/api test:db                      # defaults to the lab Postgres on 5433
pnpm test:scripts                                       # scripts/ (shadow-compare)
```

Surface performance, run by hand when a query changes (not a gate by itself, but a regression shows up here):

```bash
pnpm --filter @plimail/api perf                         # p50/p95 of every read query on 50 000 messages
pnpm --filter @plimail/api load                         # WebSocket hub, reads, login burst, pool (about 6 min)
pnpm --filter @plimail/api load --scenario ws           # ws | reads | login | pool
```

**Prerequisites.** Without `PLIMAIL_TEST_DATABASE_URL` the database tests run on an in-process PGlite (that is
what `check` does). With it they use a throwaway database per test on the lab Postgres (the user needs
`CREATEDB`). `mail-send.pg.test.ts` also needs Mailpit. `perf` and `load` need the lab Postgres only; they
create and drop their own database.

**Reading the result.** CI jobs (`.github/workflows`): `check` (`ci.yml`: biome, typecheck, tests on PGlite),
`lab` (`lab.yml`: the same tests on the lab Postgres, then the lab tests of core, imap, smtp, and `test:db`),
and `contract` (`contract.yml`, #113, open; the mail domains in #147, draft). `perf` prints a table (rows, p50, p95); `load` prints one table
per scenario (read it: it does not enforce thresholds). Compare two runs made back to back, never numbers of
different days or machines.

**Green means:** both CI jobs green on the PR. For `load` (judged by a person): 0 lost WebSocket frames, 0
errors, memory flat across cycles, no listener or handle leak.

**State.** `check` and `lab` run on every PR. Load test (#128, merged), 200 users on the 6 vCPU VM shared with
the generator: WebSocket 2 000 events/s then a 10 000 event burst, 0 lost, delivery p99 7 to 16 ms steady and
85 to 110 ms in the burst, heap 40 to 42 MB after GC; mixed reads 50 and 100 req/s, 0 errors, p50 8 ms, p99 77
to 90 ms; 50 simultaneous logins no longer block reads (read p95 13 s to 117 ms after moving bcrypt to worker
threads); pool of 10 never errors up to 100 concurrent clients, queueing instead (p50 1.3 s at 100). Read
queries (#103, merged; #112, open, needs #110): search in a body 4.5 s to 16-20 ms, threaded lists 364 to 55 ms
and then to about 30 ms with `is_deleted = false` (#112).

**Left.** #112 waits for #110. No automatic regression threshold on `perf` or `load` yet (numbers are read by
a person). Route-by-route conformance to the specs is on `main` (#131, merged).

## G2, integration

**Criterion.** Old/new differential with no unexplained difference, and a green Playwright journey.

**Commands.** All three need a fresh old backend and fresh new backends on the real engine. The long forms,
with every variable, are in `e2e/README.md`.

```bash
pnpm lab:up
COMPOSE_PROJECT_NAME=g2 LEGACY_HTTP_PORT=13000 docker compose -f e2e/legacy/docker-compose.yml up -d --wait

# 1. journey + HAR comparison + contract differential, reports in e2e/diff/out/ (har.md, contract.md, g2.md)
NEW_BASE_URL=http://localhost:13101 NEW_CONTRACT_BASE_URL=http://localhost:13102 \
  LAB_BACKEND_IMAP_HOST=127.0.0.1 LAB_BACKEND_SMTP_HOST=127.0.0.1 \
  LAB_CALDAV_URL=http://localhost:15232/u7/lab/ LAB_CALDAV_HOST_URL=http://localhost:15232/u7/lab/ \
  G2_ALIASES=u7=u6,1143=21143,127.0.0.1=host.docker.internal,localhost:15232=radicale:5232 \
  CONTRACT_NEW_SEED=1 CONTRACT_NEW_MAIL_HOST=127.0.0.1 CONTRACT_NEW_CALDAV_URL=http://localhost:15232/ \
  pnpm diff:g2
# the steps one by one: G2_STEPS=replay,har,contract (har alone compares an existing new.har.json)

# 2. render differential: the same corpus read by both backends, report in e2e/diff/out/render/render.md
RENDER_NEW_URL=http://localhost:13101 pnpm diff:render

# 3. the HAR journey alone (recording or replay) and the screen tour
pnpm --filter @plimail/e2e-har exec playwright install chromium            # once
pnpm --filter @plimail/e2e-har record                                      # old backend, writes legacy.har.json
BASE_URL=http://localhost:13101 RECORDING_NAME=new pnpm --filter @plimail/e2e-har record
pnpm --filter @plimail/e2e-har smoke                                       # 71 screens, see #121

docker compose -f e2e/legacy/docker-compose.yml down -v
```

`G2_ALIASES` depends on how `legacy.har.json` was recorded: with a private Dovecot on 21143 the recording
holds that port, so `1143=21143` is needed; check the recording's `imap_port` and `README.md`.

**Prerequisites.**

- The lab, the old backend and Radicale, Chromium (`playwright install-deps chromium` on a bare VM).
- Each new backend on a **fresh database** (`createTestDb()`, or an empty Postgres: `apps/api` applies the
  base schema `packages/core/test/schema.sql` to an empty database, then its migrations, and seeds
  `system_settings` at start). The journey registers its own first user and the contract run registers `contract-admin`, so they
  need two separate databases.
- `ALLOW_PRIVATE_IMAP_HOSTS=true` on the new backend (the lab is private, plain, on port 1143).
- The real engine (#80, open, changes requested); on the fake engine the HAR and render runs are meaningless (nothing syncs).
- Mailboxes: `u6` (recording the old backend), `u7` (replay and render on the new backend), `u4`/`u5`
  (contract). The journey empties the folders it uses: use a lab you can throw away.
- For the smoke tour: its own compose file `e2e/har/smoke.compose.yml` and `PLIMAIL_STATIC_DIR` pointing at the
  old image's `/app/public` (recipe in the README section added by #121, merged).

**Reading the result.**

- `pnpm diff:g2` exits 0 only when the journey is green and every difference is explained; the reports list
  the unexplained differences first, then the explained ones by reason, then the allowlist rules that matched
  nothing (remove them once the gate is green).
- A difference has a kind: `missing-key`, `extra-key`, `null-vs-absent`, `type`, `length`, `value`,
  `missing-call`, `extra-call`, `missing-item`, `extra-item`, `order`, or a lone status.
- An explained difference is a commented rule in `e2e/diff/explained.ts` (V1.1-empty routes, UIDs, a 400 where
  the old backend answered 500...). Adding a rule needs a reason a reviewer accepts. Never add one to hide an
  engine bug.
- `pnpm diff:render` exits 0 when everything is explained, 1 when something is not (or a message was not
  listed), 2 when it could not run.
- The smoke tour fails a screen on an `/api` answer of 500 or more, an uncaught exception, a visible error
  screen or toast; it only warns on a 4xx or a `console.error`. Expected error answers are listed in
  `EXPECTED`.

**Green means:** `diff:g2` exit 0 (journey green, 0 unexplained in the HAR comparison and in the contract
differential), `diff:render` exit 0, the smoke tour with 0 failed screens. The new backend's own contract run
(`CONTRACT_TARGET=new`) has no failure.

**State.** Runs 1 (#94), 2 (#120) and 3 (#152), on the real engine with the open engine branches of laupernoe
merged locally (run 3: #80, #119, #122, #124, #125, #126, #132, #135, #141 and `noe/move-guard`; none of it is
in the PRs):

| Measure (unexplained)              | Run 1 (#94) | Run 2 (#120) | Run 3 (#152) |
| ---------------------------------- | ----------- | ------------ | ------------ |
| HAR journey                        | green, 198  | green, 108   | green, 44    |
| Contract differential (574 cases)  | 108         | 104          | 86           |
| Render (44 messages, 44/44 paired) | 31          | 41           | 32           |

Run 3 measured the engine fixes; #152 only holds the tooling side (four commented allowlist rules: the
`new_messages` preview, folder counts the old backend has not observed yet, `accounts.reconnect [wait]`,
`exists_hint`; a test checks that no field the frontend reads is hidden by them). So G2 is **not green yet**:
every difference left is on the engine side or comes from the wiring of #80 (WebSocket events of a new account,
snippets filled by the indexer after the first reads, folder counters written at the end of a first sync,
auto-contacts, mail invitations whose hook is not wired in `main.ts`, three MIME and attachment items of the
render), listed on #49. Screen tour (#121, merged): 71 screens green on the real engine; it found one 500 on
our side (folder rename), fixed in the same PR; #155 made its subject selectors exact. Contract on the new
backend on the fake engine: 436 passed, 4 skipped, 0 failed (#113, open).

**Left.**

- A fourth run once the engine PRs (#80, #98, the batches of laupernoe) are on `main`. #115 (inbox rules and
  invitations hooks) is merged but not wired in `main.ts` of #80 yet: #149 (draft) prepares that wiring.
- Bring the unexplained count to 0, by fixing the engine or, for a wanted difference, by an allowlist rule.
- Merge #113 (contract in CI), then #147 (mail domains in CI) after #80.
- Record `legacy.har.json` again if the old image changes.

## G3, shadow

**Criterion.** One night on real accounts, read only: same UIDs, IDLE active, memory stable.

This gate is run by laupernoe from `deploy/shadow` (`compose.yml`, `env.example`; the guarded one-command
launcher `start.sh`, `compare.sh`, `stop.sh`, `test.sh` and `USAGE.txt` are in #107, open, changes requested). Read them there;
this sheet does not duplicate them. The database comparison is `scripts/shadow-compare.ts` (UID sets and
flags of two databases, exit 0 same, 1 diff, 2 failure; `pnpm test:scripts`). The G2 stacks cannot run it:
each backend creates its own accounts.

**Command (from `deploy/shadow/env.example`, until `start.sh` merges).**

```bash
docker build -t plimail-ts:shadow .          # repo root, an image that has the real engine
cd deploy/shadow && cp env.example .env      # ENCRYPTION_KEY and SESSION_SECRET: the production values
docker compose up -d db                      # then pg_dump | pg_restore of a COPY, smtp_host set to NULL
docker compose up -d api compare             # api on 127.0.0.1:8098, compare.log every 15 min
docker compose run --rm compare-once         # one comparison now: exit 0 same, 1 diff, 2 failure
docker compose down -v                       # when done: the copy holds real mail headers
```

**Surface points to check before and during the night.**

- `SMTP_DISABLED=1`: nothing is sent. It refuses every send, opens no SMTP connection, and also blocks the
  one-click unsubscribe POST (the route answers the `url`/`mailto` fallback). Fails closed: any value but
  empty, `0` or `false` turns it on. Belt and braces: `smtp_host = NULL` in the copied database.
- `CALDAV_READ_ONLY=1`: no CalDAV write verb leaves (PUT, DELETE, MOVE, MKCALENDAR, PROPPATCH, POST). Writes
  answer 503 `caldav_read_only`. Fails closed, same parsing as `SMTP_DISABLED`. `IMAP_READ_ONLY=1` is the
  engine's; on `main` it parses `1` and `true` only (`docs/CONFIG.md`), and #107 makes it fail closed too.
- `CARDDAV_READ_ONLY=1` (#196, draft): no write verb leaves for a remote CardDAV address book (PUT, DELETE,
  MKCOL, PROPPATCH, POST). Writes answer 503 `carddav_read_only`. Fails closed, same parsing as
  `SMTP_DISABLED`. Its own switch: `CALDAV_READ_ONLY` does not cover it, nor the reverse.
- `PUSH_DISABLED=1` (#148, open): no Web Push to a real browser. On when the variable is set (fails closed, like
  `SMTP_DISABLED`) or when `IMAP_READ_ONLY` is `1`/`true`. The wiring in `main.ts` waits for #80.
- `OAUTH_REFRESH_DISABLED=1` (#145, open): the token provider never contacts Google or Microsoft and writes
  neither tokens nor `sync_error` into the copy (`IMAP_READ_ONLY` does not cover a refresh). Same parsing as
  `SMTP_DISABLED`. An OAuth account then stops syncing after its token's hour: expected for one night.
- `SIEVE_READ_ONLY=1` (#156, draft, needs `packages/sieve` of laupernoe): script writes over ManageSieve answer
  503 `sieve_read_only`; `IMAP_READ_ONLY` turns it on too. Not on `main`, and the ManageSieve routes are
  V1.1-empty there, so nothing writes a script until it merges.
- Boot lines: each surface variable that is on logs one warn line at start, from `logShadowGuards` in
  `apps/api/src/bootGuards.ts`. On `main` it holds `SMTP_DISABLED_BOOT_LINE` (`packages/smtp/src/guard.ts`) and
  `CALDAV_READ_ONLY_BOOT_LINE` (`packages/calendar/src/readOnly.ts`); #148 and #145 add theirs there, #156 its
  own, #196 `CARDDAV_READ_ONLY_BOOT_LINE` (`apps/api/src/addressBooks/readOnly.ts`). The engine logs its own for IMAP. The launcher must find the lines of every guard in the log of the
  running container, and the image must be one that contains the unsubscribe fix: the CalDAV line shipped
  with it in #123, so an image without the line is refused. After a start, grep them by hand:
  `docker compose logs api | grep -E 'SMTP_DISABLED|CALDAV_READ_ONLY|CARDDAV_READ_ONLY|IMAP_READ_ONLY|PUSH_DISABLED|OAUTH_REFRESH_DISABLED|SIEVE_READ_ONLY'`.
- `HEALTH_TOKEN`: anonymous `GET /api/health` returns only `{ "status": "ok" | "degraded" }`, still HTTP 200
  (#101). The per-account detail (connected, idling, mode, last sync, last error) is for an unlocked admin
  session or `Authorization: Bearer <HEALTH_TOKEN>`, compared in constant time; unset, the token is disabled.
  Once #154 (open) merges, a token shorter than 32 characters makes the process refuse to start, and failed
  Bearer attempts are limited to 10 per minute per client address.
  G3 asks "IDLE active": set a token in the shadow `.env` and have the monitor read the detail with it, or
  read the engine's logs; without it the public route cannot prove IDLE. The shadow compose does not set it
  today.
- The sessions table is new (`sessions`); the copy is a throwaway so nothing depends on it.
- The new backend runs a night alongside the old one syncing the same mailboxes: short diffs right after new
  mail are normal (the two sync a few seconds apart). A folder that differs twice in a row is a real gap.

**Green means (surface).** No send, no CalDAV write and no IMAP write during the night (the three guards
logged and refusals counted, Dovecot's flags and expunges unchanged); `compare.log` ends on "OK: no
difference" with no persistent folder; the process memory is flat; no `health check: degraded` after start-up;
no 5xx in the API log for the browsing the reviewer does (log in, list, open, search, calendar, contacts).

**State.** Tooling proven on the lab by laupernoe (#107, open, changes requested: 3 h, 21 runs, memory 56 to 70 MiB, 0 degraded,
0 IMAP writes; every guard removed or set to 0 is refused and torn down). The guards on our side are on `main`
(#76 SMTP_DISABLED, #77 CALDAV_READ_ONLY, #123 unsubscribe POST and boot line). No night on real accounts yet:
it needs the real engine on `main` (#80, open, changes requested; #149 is a draft that prepares its three
blocking points) and the PRs above. The security work of the surface is in #99, #100, #101, #102 and #123
(merged) and #151 and #154 (open), see "Before G3".

**Left.** The checklist "Before G3" below. Sync gaps found go to issue #24.

## G4, prod

**Criterion.** Health checks and the journey are green on the production data; the rollback has been tested.

Run by both developers from `deploy/cutover` (`cutover.sh`, `rollback.sh`, `lib.sh`, `test.sh`, `USAGE.txt`),
on the production host, never from the dev VM. Read `USAGE.txt` there. What it does: refuses on a dirty git
tree, a missing image pin or a stopped postgres; `pg_dump -Fc` into `backups/`; saves the override; pins the
new image; `up -d plimail`; waits `HEALTH_TIMEOUT` (120 s) for health, else rolls back by itself. Always run
`--dry-run` first. `rollback.sh` restores the saved override only: **the data is not restored**, the dump is for
a manual `pg_restore`.

**What we can check from the surface side before the day.**

```bash
pnpm --filter @plimail/e2e-cutover cutover-check          # forward and reverse on one database
CUTOVER_NEW_API_DIR=/path/to/checkout/apps/api pnpm --filter @plimail/e2e-cutover cutover-check
bash deploy/cutover/test.sh                               # both scripts on a throwaway stack (docker)
```

`cutover-check` (`e2e/cutover`, #111, merged) runs a private stack (the old image, PostgreSQL on 35433, a
private Dovecot on 31143 with `u7`, Radicale) and a fresh `ENCRYPTION_KEY` per run. The old backend writes
through its API (users, settings, encrypted passwords, signatures, rules, contacts, CalDAV, drafts, a send
scheduled in 3 days, TOTP and a trusted device); it stops; the new backend starts on the same database with
the same key and must read all of it; then the new one writes and the old one starts again and must read that.
Results per check: `pass`, `fail` or `expected`, in `e2e/cutover/out/report.md`; exit 1 on any failure. It
needs Mailpit from the lab (never emptied) and Docker; it does not need the shared Dovecot. Green means 0
`fail`; the one `expected` is the old backend's sessions (they lived in Redis and are not reused).

After the cutover, by hand (`USAGE.txt`): log in, open a mailbox, send and receive a test mail, watch the
logs for an hour. The journey for G4 is the HAR/smoke tour pointed at the production URL with a test account;
do not run `record` against production, it empties folders.

**Surface points.**

- Migration #110 against `HEALTH_TIMEOUT`. #110 (open, changes requested) adds two migrations that run at each start of the new
  backend, with no applied-versions table: both are guarded and are no-ops once applied. `0003` makes
  `messages.is_deleted` NOT NULL (an UPDATE of the NULL rows, then a `LOCK TABLE ... SHARE ROW EXCLUSIVE` for
  one scan of the table: measured 10 s for 50 000 rows with 5 000 NULL). `0004` builds a unique index on
  `lower(users.recovery_email)`, after clearing the duplicates the old backend allowed (the oldest account keeps
  the address; cleared ones go to `recovery_email_displaced`). Migrations run at start, before the server listens (`apps/api/src/main.ts`), so `/api/health` does not answer meanwhile and
  the whole duration counts against `HEALTH_TIMEOUT`. Time it on a restored copy of the production dump with
  the production row count (`messages` can be far above 50 000), and raise `HEALTH_TIMEOUT` for the cutover if
  it is close to 120 s. Otherwise `cutover.sh` rolls back while the migration is half done (`0004` is one
  transaction; `0003` is not, but is idempotent). Count the duplicate recovery emails beforehand: those users
  lose the address and their pending reset links.
- Password reset: since #151 (open) the reset link goes out through the **system email** only; there is no
  fallback to an admin's or a user's own account, and without a working system email nothing is sent (the
  route still answers 200). The old backend used the first SMTP account. So the system email
  (`system_settings`) must be configured and tested before G4, or nobody can reset a password on V1.
- Sessions: the old backend's sessions lived in Redis and are not read. Everybody has to sign in again at the
  cutover (the second factor and the trusted-device cookie still work, as `cutover-check` proves). Tell the
  users. Accounts that can only sign in through SSO cannot sign in on V1.
- `SESSION_SECRET` may change (it only drops sessions); `ENCRYPTION_KEY` must be the production one.
- Health: `/api/health` is HTTP 200 with `degraded` rather than 503 when an account has a problem, so
  `cutover.sh` (which only reads the status code) calls the stack healthy even with accounts down. Look at the
  detail with `HEALTH_TOKEN` (set it in the production environment) or an admin session right after.
- The shadow guards are off in production: `SMTP_DISABLED`, `CALDAV_READ_ONLY`, `IMAP_READ_ONLY` and, once
  they merge, `PUSH_DISABLED` (#148), `OAUTH_REFRESH_DISABLED` (#145), `SIEVE_READ_ONLY` (#156) and
  `CARDDAV_READ_ONLY` (#196) must be
  unset or `0`. A leftover `1` from the shadow `.env` silently stops sending, pushing or token refresh (the
  Gmail and Microsoft accounts would stop after an hour). Check the boot log has none of these lines.
- `HEALTH_TOKEN` must be set in production and be at least 32 characters (#154, open): a shorter one stops the
  backend from starting, which `cutover.sh` reads as an unhealthy stack and rolls back.
- Rollback, what would break. The code path is `rollback.sh` (old image, same database); `cutover-check` step 4
  proves the old backend reads what the new one wrote. What stays different after a rollback: the data written
  by the new backend remains (no restore); the `sessions` table and the `mail_invites` markers stay (harmless to
  the old backend); the migrations of #110 stay (the old backend then gets a unique-index error when someone
  saves an already used recovery email, and has no NULL `is_deleted` rows any more); users are signed out
  again (Redis sessions are the old ones, the cookies of the new backend are not valid there); mail sent
  between the cutover and the rollback is not undone, scheduled sends created by the new backend are sent by
  the old one. A restore from the dump loses everything written since the cutover and is a decision, not a
  script.

**Green means.** `cutover-check` 0 fail, `test.sh` green, a dry run read by both developers, the migration timed
on a copy, health green after the real cutover, a login, a send and a receive by hand, a rollback rehearsed
(`rollback.sh --dry-run`, then `test.sh`, which runs the real script on a throwaway stack), logs quiet for an
hour.

**State.** Both directions green on the real engine: **forward 34 passed, 0 failed, 1 expected; reverse 17
passed, 0 failed** (#111, merged). On the fake engine everything but the live IMAP login check also passes.
Cutover scripts: #72 (merged).

**Left.** The checklist "Before G4" below.

## Before G3

Owner: rox (Theroxat) or noe (laupernoe). State as of the date at the end of this sheet; check each PR before
ticking.

- [ ] noe: fix the blocking review points of #80 (real engine in `apps/api`, open, changes requested) and merge
      it; #149 (draft, rox) prepares the merge of `main`, the rule and invitation hooks and the lab test policy.
- [ ] noe: fix and merge #107 (guarded shadow launcher, open, changes requested).
- [ ] noe: fix and merge #110 (`is_deleted` NOT NULL, unique recovery email, open, changes requested); rox then
      merges #112 (partial indexes).
- [ ] noe: fix the ReDoS in the rules engine (regex conditions); the surface only caps a rule at 20 conditions
      and a pattern at 200 characters (#154), which does not fix the engine.
- [ ] rox: merge #154 (second audit, surface: caps, ZIP, bcrypt queue, `HEALTH_TOKEN` of 32 characters or more)
      and #151 (reset mail through the system email only). Merged already: #99, #100, #101, #102, #123.
- [ ] rox: merge #148 (`PUSH_DISABLED`) and #145 (`OAUTH_REFRESH_DISABLED`), then wire them in `main.ts` after
      #80, so that the boot lines exist before the launcher checks them.
- [ ] rox: land the Sieve routes (#156, draft) with `SIEVE_READ_ONLY`, after `packages/sieve` of noe, or decide
      that the shadow runs without them (they are V1.1-empty on `main`).
- [ ] rox: land the address book routes (#196, draft) with `CARDDAV_READ_ONLY=1` in `deploy/shadow/.env`, and
      the launcher checking its boot line like the others.
- [ ] rox: merge #113 (contract job), then #147 (mail domains, draft) after #80.
- [ ] rox: run G2 a fourth time on `main` with #80, bring the unexplained counts to 0 (HAR 44, contract 86 of
      574, render 32 at run 3) and keep the explained rules honest.
- [ ] noe: set `HEALTH_TOKEN` (32 characters or more) in `deploy/shadow/.env` so the monitor reads IDLE state.
- [ ] noe: choose the night and who reads `compare.log` and the API log the next morning.

## Before G4

- [ ] rox: configure and test the system email (reset mails go through it only since #151); send one reset by
      hand on the production configuration.
- [ ] noe: #110 merged and the migrations timed on a restored, production-sized copy of the dump; raise
      `HEALTH_TIMEOUT` if it comes close to 120 s; count the duplicate recovery emails beforehand.
- [ ] rox: the OAuth accounts of the old image keep working after the cutover (#145, open; needs the
      `TokenProvider` of noe on `main`); check with `OAUTH_REFRESH_DISABLED` unset.
- [ ] rox: G2 green (0 unexplained).
- [ ] noe: G3 green (one night, read only), logs read.
- [ ] rox: `HEALTH_TOKEN` of 32 characters or more in the production environment; none of the shadow guards
      (`SMTP_DISABLED`, `CALDAV_READ_ONLY`, `CARDDAV_READ_ONLY`, `IMAP_READ_ONLY`, `PUSH_DISABLED`,
      `OAUTH_REFRESH_DISABLED`, `SIEVE_READ_ONLY`) left over from the shadow `.env`.
- [ ] rox: `cutover-check` 0 fail and `deploy/cutover/test.sh` green on the final image.
- [ ] rox and noe: read the `--dry-run` of `cutover.sh` and `rollback.sh` together; rehearse the rollback.
- [ ] rox: fix a date and write the announcement for the re-login (the Redis sessions are not reused; SSO-only
      accounts cannot sign in on V1).

## Status at a glance

| Gate | Command (short)                                    | Last known result                                            | Blocking                |
| ---- | -------------------------------------------------- | ------------------------------------------------------------ | ----------------------- |
| G0   | `pnpm test:contract`                               | 222 pass, 0 fail (#57)                                       | none, done              |
| G1   | `pnpm check`, CI `check` and `lab`, `perf`, `load` | green per PR; load 0 lost, 0 errors (#128)                   | per PR; #112 after #110 |
| G2   | `pnpm diff:g2`, `pnpm diff:render`, `smoke`        | run 3: HAR 44, contract 86/574, render 32; 71 screens (#152) | engine gaps, #80, run 4 |
| G3   | `deploy/shadow` (laupernoe)                        | lab proof only (#107)                                        | "Before G3", a night    |
| G4   | `cutover-check`, `deploy/cutover`                  | forward 34 + reverse 17 green (#111)                         | "Before G4", G2, G3     |

Written on 2026-12-01 (open and merged states checked on GitHub that day). Update the "State" and "Left" paragraphs with the date of each run when a gate moves.
