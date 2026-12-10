# Validation gates, surface side

One sheet per gate of `docs/PLAN.md` (G0 to G4): the criterion, the commands that check it in this repository
today, what they need, how to read the result, where things stand and what is left. It covers the surface
(`apps/api`, `packages/contract`, `packages/smtp`, `packages/calendar`, `e2e/`). The engine side (sync, IDLE,
labo of `packages/imap`) is laupernoe's; the shadow run and the cutover scripts are hers too (`deploy/shadow`,
`deploy/cutover`). G0 to G2 are check sheets; G3 and G4 are operational runbooks (prerequisites, pass
criteria, how to measure, rollback) that reference the deployment files without repeating them.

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
of G2 (below). CI job `contract` (`contract.yml`) runs it on every PR: the non-mail domains since #113
(merged 2026-12-02), and the mail domains against the real engine since #147 (merged 2026-12-02, after #149
wired the engine), with the lab, `CONTRACT_SEED=1` and an empty `CONTRACT_SKIP`.

**Left.** Nothing for G0 itself. Keep the `contract` job green.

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
and `contract` (`contract.yml`, #113 and #147, merged). `perf` prints a table (rows, p50, p95); `load` prints one table
per scenario (read it: it does not enforce thresholds). Compare two runs made back to back, never numbers of
different days or machines.

**Green means:** both CI jobs green on the PR. For `load` (judged by a person): 0 lost WebSocket frames, 0
errors, memory flat across cycles, no listener or handle leak.

**State.** `check` and `lab` run on every PR. Load test (#128, merged), 200 users on the 6 vCPU VM shared with
the generator: WebSocket 2 000 events/s then a 10 000 event burst, 0 lost, delivery p99 7 to 16 ms steady and
85 to 110 ms in the burst, heap 40 to 42 MB after GC; mixed reads 50 and 100 req/s, 0 errors, p50 8 ms, p99 77
to 90 ms; 50 simultaneous logins no longer block reads (read p95 13 s to 117 ms after moving bcrypt to worker
threads); pool of 10 never errors up to 100 concurrent clients, queueing instead (p50 1.3 s at 100). Read
queries (#103, merged): search in a body 4.5 s to 16-20 ms, threaded lists 364 to 55 ms, then to about 30 ms
with `is_deleted = false` (#254, merged, supersedes #112, on top of #208, which superseded #110). Read indexes
of 0012 (#289, merged): threaded list page 157 to 49 ms on a 65 000 message INBOX, Message-ID fallback 80 to
1 ms.

**Left.** No automatic regression threshold on `perf` or `load` yet (numbers are read by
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
- `ALLOW_PRIVATE_IMAP_HOSTS=true` and `ALLOW_NONSTANDARD_PORTS=true` on the new backend (the lab is private,
  plain, on port 1143).
- The real engine, wired in `main.ts` by #149 (merged, replaces #80); `apps/api` with the fake engine makes the
  HAR and render runs meaningless (nothing syncs).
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

| Measure (unexplained)              | Run 1 (#94) | Run 2 (#120) | Run 3 (#152) | Run 8, main + #149 | Run 8, + #272 + #274 |
| ---------------------------------- | ----------- | ------------ | ------------ | ------------------ | -------------------- |
| HAR journey                        | green, 198  | green, 108   | green, 44    | green, 0           | green, 0             |
| Contract differential              | 108         | 104          | 86           | 10                 | 0 (4 runs: 0 each)   |
| Render (44 messages, 44/44 paired) | 31          | 41           | 32           | 7                  | 0                    |

**Run 8 (2026-12-02)**, on origin/main 40690bb4 with #149 (the real engine wiring, merged since) merged locally. Of the
17 differences, 5 were a bug (the engine's header block is bytes: `mail.getHeaders`, `mail.getBcc` 500, the read
receipt routes 409), fixed by #272 (merged); the other 12 are wanted and explained by #274 (the new routes
`mail.renderBody` and `mail.messageByMessageId`, the local image references of #233, an invitation of the shared
box u5 not yet synced by the old backend). **0 unexplained needs #149, #272 and #274 together**: all three are
merged now (2026-12-02), but no run has been made on `main` alone yet. #150 (PGP filled on the body) landed
after run 8: the next run confirms it. The text below describes run 3.

Run 3 measured the engine fixes; #152 only holds the tooling side (four commented allowlist rules: the
`new_messages` preview, folder counts the old backend has not observed yet, `accounts.reconnect [wait]`,
`exists_hint`; a test checks that no field the frontend reads is hidden by them). So G2 is **not green yet**:
every difference left is on the engine side or comes from the wiring of #80 (WebSocket events of a new account,
snippets filled by the indexer after the first reads, folder counters written at the end of a first sync,
auto-contacts, mail invitations whose hook is not wired in `main.ts`, three MIME and attachment items of the
render), listed on #49. Screen tour (#121, merged): 71 screens green on the real engine; it found one 500 on
our side (folder rename), fixed in the same PR; #155 made its subject selectors exact. Contract on the new
backend: 436 passed, 4 skipped, 0 failed on the fake engine (#113); the mail domains on the real engine run in
CI since #147.

**Run 10 (2026-12-02)**, on origin/main 1c438bf1 alone (#149 and the ~25 API PRs since run 9 merged). First
pass: HAR 41, contract 39, render 3 unexplained, none a bug. HAR: the INBOX count one lower on the new side right
after the journey's read, move or delete (#273 counts again within a second, the old monitor at its next STATUS),
one or two more badge calls, STATUS counters, Sent counted after the send. Contract: cases added by the coverage
work (#295, #332) on new routes (`sync.status`, `accounts.test`, calendar create and delete, the invitation card
and add) and on checks the new backend makes on purpose (new preference keys, the recovery address password,
CardDAV non-vCard body, ManageSieve script refusal, SVG served as octet-stream), the reply to an invitation the
new side has already added, and the first sync stamp of the empty u4 account (about a second later). Render: the
subject cut to 500 characters (INV-14, #329). Explained by narrow rules (a new `pair` condition for "one lower" and
"cut to 500"); second pass: HAR 0 (300 explained), contract 0 (546), render 0; a fresh third pass: HAR 0 after one more call of the login page after the logout (explained once per route, as in run 9), contract 0.

**Run 11 (2026-12-03)**, on origin/main 9da189fa alone (the engine search #358, #260, #164, #374 to #377 and the
others since run 10). The contract run now also searches with a two-letter word, a stop word, a negated word,
`subject:`, `-subject:`, `from:`, a quoted `from:` and a query with no condition, each scoped to the run's
messages. First pass: HAR 6, contract 29, render 0 unexplained, none a bug. HAR and contract: the new `synced`
key of a folder (#260). Contract: new routes the coverage work reaches (TOTP recovery codes #283, event and
default reminders #374 #375, synced folders #260), answered by the old 404 page, and one more search hit for
`re` (the invitation's "You are invited": a free word is a substring of the folded text, the old route matched
body words by full text; specs/api/mail-read.md, Known differences). Every other search case gives the same
messages on both backends. Second pass with the narrow rules: HAR 0 (306 explained), contract 0 (725), render 0
(374).

**Run 12 (2026-12-03)**, on origin/main 4e69482d (#244 AI, #310 notifications, #275 notification folders,
#380 and #381 limits, #382 log masking, #386 since run 11). New cases: `notifications.list` over the cap,
`notifications.markRead` with ids that are not the user's, and one case per minute budget
(`mail.unsubscribe`, `accounts.reconnect`): a fresh invited user spends exactly the budget (20 calls, none may
be a 429), then the case expects the 429. First pass: HAR 1, contract 28 unexplained, none a bug: the new
`notificationFolders` key of an account (#275), the new AI, notification and notification-folder routes (old
404, also without a session), and the two 429s past the budget (old 404 for the unknown id). Second pass: HAR
0 (312 explained), contract 0 (754), render 0 (374).

**Run 13 (2026-12-03)**, on origin/main cdcc1d8e (#405 to #408 search index builder, #406 windows-1252 reading
of iso-8859-1 and us-ascii text parts, #409 calendar sharing, #410 attachments uploaded once, since run 12).
Three new render fixtures for #406: windows-1252 bytes (0x80-0x9F) labelled `iso-8859-1` (quoted-printable and
8bit) and labelled `us-ascii`. The `iso-8859-1` ones read the same on both sides (`J’ai reçu`). The `us-ascii`
one is the only render difference: the new backend reads it as windows-1252, as browsers do, in the list
preview and the reader alike, where the old one showed U+FFFD (explained, #406 and INV-13). First pass: HAR 0,
contract 37 unexplained, none a bug: the new calendar sharing and public feed routes (#409) and attachment
upload routes (#410), old 404 (or 401 without a session for the public feed). Second pass: HAR 0 (310
explained), contract 0 (785), render 0 (399, 47 messages).

**Run 14 (2026-12-03)**, on origin/main a0abe292 (#412 and #434 series recurrence, #413 admin user creation
and session revocation, #422 bounds, #427 attachment ranges and thumbnails, #433 upload quota, since run 13).
First pass: HAR 11, contract 27 unexplained. One bug: `mail.unsnooze` answered 500 (and sent no
`snooze_wakeup`). The `Snoozed` folder was created by the snooze itself and its first background sync found
the moved row under an unknown UIDVALIDITY, voided it and fetched it again under a new id. Fixed in this PR:
a just created snooze folder is synced once while empty, before the first move. The other contract cases are
wanted: the new routes (old 404, status 0 where a case needs an id the old side never made), the 206 and 416
of a `Range` on an attachment (the old one sent the whole file), and the message of `rules.reorder` naming
its new bound. HAR: the old frontend asks for the reply draft hints again on a list refresh; on the new side
the refresh came before the first ask, so one call fewer and the next ones paired one step off (same id
lists otherwise, no draft on either side). One render run had 13 list snippets still null (the snippet
indexer had not run yet, timing); the next one was clean. Second and third passes: HAR 0 (316, then 323
explained), contract 0 (808), render 0 (399, 47 messages).

**Run 15 (2026-12-04)**, on origin/main 55416f9f (39 PRs since run 14, #425 to #478: device tokens and their
rotation, push installs, the change feed `sync.changes` and its triggers, QR sign-in, shares bound to verified
addresses (#443), ICS hardening, notification preferences, the AI chat, forwarding as rfc822, idempotent sends).
First pass: HAR 1, contract 19 unexplained, none a bug: the new routes `sync.changes`, `auth.deviceRefresh`,
`auth.revokeDevice`, `accounts.sendVerification` and `accounts.confirmVerification` (old 404 or its HTML page,
also without a session where the new one answers 401; status 0 where a case needs a device token the old side
never issued), and the new `verified` key of an account (#443), absent on the old side. Explained by narrow
rules with unit tests. Second and third passes (fresh): HAR 0 (311, then 313 explained), contract 0 (844),
render 0 (399, 47 messages) at the first run. The change feed triggers were active on every new backend: no
parity difference comes from them.

**Left.**

- Record `legacy.har.json` again if the old image changes.

## G3, shadow run (runbook)

**Criterion.** One night on real accounts, read only: same UIDs, IDLE active, memory stable.

The shadow stack is laupernoe's (`deploy/shadow`, #107, landed by #351: `start.sh`, `compare.sh`, `stop.sh`, `test.sh`,
`compose.yml`, `env.example`). The steps are in `deploy/shadow/USAGE.txt` and are not repeated here: `./start.sh`
takes a fresh read-only `pg_dump` of the old database into the shadow's own Postgres, starts the API and the
15 minute compare loop, and refuses (tearing everything down) unless the guards, ports, networks and roles check
out; `./compare.sh` runs one comparison now; `./stop.sh` stops everything and deletes the copy. The database
comparison is `scripts/shadow-compare.ts` (exit 0 same, 1 diff, 2 failure).

#107 stalled with conflicts on `main`. **#351** (`rox/shadow-tooling`, open, under review on 2026-12-02)
supersedes it: it keeps #107's commits as they are, resolves the conflicts (`packages/imap/src/engine/index.ts`,
`docs/CONFIG.md`) and adds on top: the node RSS in the `compare.log` api lines instead of `tini`'s, the
`--check-config=shadow` step inside `start.sh`, `SIEVE_READ_ONLY` and `CARDDAV_READ_ONLY` boot lines made
mandatory, and `USAGE.txt` without #80 and #123. Until #351 merges, the shadow image (`plimail-ts:shadow`) is
built from that branch; batch-2 reached `main` through #205, and #149 and #171 are merged.

```bash
git worktree add ../g3 origin/main && cd ../g3
git merge origin/rox/shadow-tooling   # #351, while it is open
docker build -t plimail-ts:shadow .
```

### Prerequisites (tick all before the night)

- [x] Engine batch on `main` (#163, then #167 through #205).
- [x] #149 (real engine wired in `apps/api`, replaces #80). Without it the API runs the fake engine and nothing
      is measured.
- [x] #171 (engine applies the admin TLS and private-host policy). Without it STARTTLS stays opportunistic and
      `imap_skip_tls_verify` skips certificate checks whatever the admin decided: not acceptable on real accounts.
- [x] #172 (bounded regex rules), #173 (core migrations), #187 (search indexes, see G4; landed by the search takeover #358).
- [ ] #351 (guarded launcher, supersedes #107) merged. There is no manual path: start the run with `./start.sh` only.
- [ ] `.env` from `env.example`: `ENCRYPTION_KEY` is the production one (or `KEYS_FROM_CONTAINER` names the old
      backend's container), `COMPARE_DB_PASSWORD` is the one of the read-only `shadow_ro` role created as
      `USAGE.txt` shows. **No production `SESSION_SECRET`**: `start.sh` generates a fresh one per run, with
      `HEALTH_TOKEN` and the copy's database password. It also sets `smtp_host` to NULL in the copy and leaves
      OAuth accounts off.
- [ ] Run `./start.sh` from a fresh shell: a variable already exported in the shell wins over `.env` (an
      `OLD_DATABASE_URL` left from another tool makes the role check fail with "cannot connect").
- [ ] Someone is named to read `compare.log` and the API log the next morning.

### Configuration check

`start.sh` on `main` does not run `--check-config` yet; with #351 its step 4 runs `--check-config=shadow` in the
running API and aborts on failure. Without #351, run it by hand right after the start, inside the running API, so it
sees exactly the environment that was checked. `--check-config=shadow` fails unless all seven guards below are
on; it must print `config ok` and exit 0 (an image older than this mode only knows plain `--check-config`,
which warns about each guard instead):

```bash
docker exec plimail-shadow-api-1 node dist/server.mjs --check-config=shadow
```

Do not use `docker compose run ... api` from `deploy/shadow` with #107's compose file: compose refuses without
the values `start.sh` generates, and once they are given it creates the project's network and an empty
`shadow-db` volume, which then has to be removed (`./stop.sh`) before `./start.sh`.
`apps/api/src/shadowCompose.test.ts` fails if `deploy/shadow/compose.yml` loses one of the seven guards.

### Guards: all on, and their boot lines

Seven guards, all set to `1` by `deploy/shadow/compose.yml`. Every one fails closed (any value but empty, `0`
or `false` turns it on; the engine reads `IMAP_READ_ONLY` that way since batch-2). `start.sh` checks them twice:
in the created containers before any dump is taken, then in `/proc/1/environ` of the running API together with
the boot line of each (for `SIEVE_READ_ONLY` and `CARDDAV_READ_ONLY` only when the image has their code, which
every image built from `main` now has). A missing switch or line makes it refuse. To read them yourself
(`docker compose logs` does not work from `deploy/shadow`: compose wants the generated values first):

```bash
docker logs plimail-shadow-api-1 2>&1 | grep -E 'IMAP_READ_ONLY|SMTP_DISABLED|CALDAV_READ_ONLY|PUSH_DISABLED|OAUTH_REFRESH_DISABLED|SIEVE_READ_ONLY|CARDDAV_READ_ONLY'
```

| Variable                 | Boot line                                                                                        | Where                                    | On `main`  |
| ------------------------ | ------------------------------------------------------------------------------------------------ | ---------------------------------------- | ---------- |
| `IMAP_READ_ONLY`         | `IMAP_READ_ONLY: the mail engine will not change any mailbox`                                    | engine (`createMailEngine`)              | yes (#149) |
| `SMTP_DISABLED`          | `SMTP_DISABLED: every send is refused and no SMTP server is contacted`                           | `shadowGuardLines`, `packages/smtp`      | yes        |
| `CALDAV_READ_ONLY`       | `CALDAV_READ_ONLY: no calendar write is sent to any CalDAV server`                               | `shadowGuardLines`, `packages/calendar`  | yes        |
| `PUSH_DISABLED`          | `PUSH_DISABLED: no Web Push notification is sent to any browser`                                 | `shadowGuardLines`, `apps/api/src/push`  | yes        |
| `OAUTH_REFRESH_DISABLED` | `OAUTH_REFRESH_DISABLED: no OAuth token is refreshed and Google or Microsoft is never contacted` | `shadowGuardLines`, `apps/api/src/oauth` | yes        |
| `SIEVE_READ_ONLY`        | `SIEVE_READ_ONLY: no Sieve script is written to any ManageSieve server`                          | `shadowGuardLines` (#156)                | yes        |
| `CARDDAV_READ_ONLY`      | `CARDDAV_READ_ONLY: no address book write is sent to any CardDAV server`                         | `shadowGuardLines` (#196)                | yes        |

- `SMTP_DISABLED` also blocks the one-click unsubscribe POST and puts scheduled sending on hold (boot line
  `scheduled sending is on hold: SMTP_DISABLED`). `PUSH_DISABLED` is also on when `IMAP_READ_ONLY` is on.
  `OAUTH_REFRESH_DISABLED` means an OAuth account stops syncing after its token's hour: expected for one night.
- A guard whose line is missing means the night does not start.

### Pass criteria

| Measure        | Pass                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------- |
| Memory         | RSS of the API's node process flat after a 10 minute warm-up (heap after GC: only the soak measures it) |
| IDLE           | every account in IDLE (`GET /api/health` detail; `idle_not_running=0` in the `compare.log` api lines)   |
| UIDs and flags | 0 persistent difference between the old database and the copy (`./compare.sh`, `compare.log`)           |
| Duration       | one night (`docs/PLAN.md`: "une nuit"), 8 h or more                                                     |
| Writes         | no send, no CalDAV, CardDAV or Sieve write, no IMAP write from the shadow                               |
| Errors         | no `degraded` after start-up; no error line in the API log; no 5xx on the reviewer's browsing           |

A folder that differs in one loop run is normal right after new mail (two backends sync seconds apart). A folder
that differs in two loop runs in a row (15 minutes apart, `./compare.sh` prints it as PERSISTENT) is a real gap:
report it on issue #24, after one check. A `missing_in_new` difference can be the old backend lagging, not the new
one: the old backend does not watch `Archive` (and other folders it only polls), so it keeps an expunged message
for a while. Before reporting, look at the folder on the mail server itself (a read-only `UID SEARCH ALL` or
`STATUS`): if the server agrees with the shadow, it is legacy lag, not a finding.

### How to measure

- `GET /api/health` with `Authorization: Bearer <HEALTH_TOKEN>` (or an unlocked admin session) gives per account
  `connected`, `idling`, `mode`, last sync and last error. Without the token the public route answers only
  `{ "status": "ok" | "degraded" }` with HTTP 200 and cannot prove IDLE. Failed Bearer attempts are limited to
  10 per minute per client address. `start.sh` generates the token and does not print it:
  `docker exec plimail-shadow-api-1 printenv HEALTH_TOKEN`.
- Memory: the `rss_kb` of the `compare.log` api lines is the one of `/proc/1`, which is `tini` (about 550 kB,
  always flat), not node: do not read it until #351 fixes it (it reads the `node dist/server.mjs` process). Sample node itself every minute instead:
  `docker exec plimail-shadow-api-1 sh -c 'for p in /proc/[0-9]*; do grep -q server.mjs $p/cmdline && ! grep -q tini $p/cmdline && grep VmRSS $p/status; done'`
  (`docker stats` gives the container's memory, which also moves with the page cache). The heap after a forced
  GC needs the inspector, as the soak does.
- UIDs: `./compare.sh` (one run now, plus the loop's history), or the 15 minute `compare.log`. Not
  `docker compose run --rm compare-once`: compose refuses without the generated values.
- Writes: on real accounts the provider's logs are out of reach, so the proof is the guards above, the API log
  (no refused write is expected when nobody browses) and the rehearsal below, where Dovecot logged every write.
- `e2e/api-soak` (#161, #188 merged) is the reference tooling: it samples RSS, heap after GC, IMAP sockets
  and health every minute, injects Toxiproxy faults, compares UIDs and flags with Dovecot every 10 minutes and
  gives a verdict (exit 0 pass). Its README has the flags and the output files. It runs against the lab, never
  against real accounts, and it is the model for what to read from the shadow run.

### Lab rehearsal (2026-12-02, 2 h, `main` + #149 + #107; written up by #315)

PASS on every criterion that a lab can measure. This is not G3: the night on real accounts is still to run.

- **Setup.** The image was built as above. The lab was private: Dovecot, Mailpit and Radicale (tmpfs). The old
  backend (`e2e/legacy`) synced u1 to u7 and soak01 to soak10: 17 accounts, 4250 messages and one Radicale
  calendar. Then `./start.sh` ran with `SOURCE_CONTAINER` and `KEYS_FROM_CONTAINER` on that old stack. Both
  backends ran side by side for 2 h. Every minute, `doveadm` (never IMAP) delivered one message, every 2
  minutes it set `\Seen \Flagged` on one message, and every 10 minutes it expunged one message from `Archive`:
  121 deliveries, 60 flag changes and 12 expunges.
- **Configuration.** `start.sh` passed all of its checks, and all seven boot lines were logged.
  `--check-config` inside the running API printed `config ok`.
- **Writes: none.** Dovecot ran with `mail_log` (save, copy, expunge, flag and mailbox events) and logged the
  IMAP ID of each session (`log_debug = event=imap_id_received`). The shadow's 963 sessions (imapflow 2.x) were
  told apart from the old backend's 4042 (imapflow 1.7.8). Neither backend made any write event; every
  disconnect showed `deleted=0 expunged=0 trashed=0`. Radicale received only GET and PROPFIND. Mailpit got 0
  messages and ManageSieve 0 connections. The API logged no refused write.
- **IDLE.** 119 of 120 health samples showed `ok` with 17 of 17 accounts connected and idling. The one
  exception was the first sample, 25 s after the start.
- **UIDs and flags.** There were 9 loop runs, plus one `./compare.sh` in a quiet period. The final runs, the
  quiet one included, reported "OK: no difference", and no folder differed in two runs in a row. The 5 runs with
  a difference each showed one `Archive` folder with `missing_in_new=1` right after an expunge. In each case
  Dovecot and the shadow agreed, and the old backend picked up the expunge late (it does not watch `Archive`).
  So a diff can be the old side's lag. Before reporting one on #24, check the folder on the server
  (`doveadm mailbox status` in a lab, a read-only IMAP `STATUS` on a real account).
- **Memory.** Node's RSS was 126.8 MB at the start and stayed between 127.9 and 138.6 MB after the warm-up
  (135.5 MB at the end, slope 0.12 MB/h). There were 0 restarts. The `rss_kb` of `compare.log` read 548 kB
  all along (`tini`, see above).
- **Errors.** No error or warning line in the API log after start-up, and no `degraded` after the first
  minute.
- **Runbook problems found.** Each one is fixed above, by #315 (merged) or by #351: the image recipe, the compose
  file on `main` without five of the seven guards (fixed by #315), no `--check-config` step, `docker compose`
  commands that fail from `deploy/shadow`, the health token that is never printed, `rss_kb` measuring `tini`,
  and the meaning of "two runs in a row". Restarting a tmpfs lab container empties its mailboxes: recreate
  the old backend too, or its database keeps the old messages.

**Next.** Merge #351, the prerequisites above, then the night (who and when is a human decision).

## G4, cutover (runbook)

**Criterion.** Health checks and the journey are green on the production data; the rollback has been tested.

Run by both developers on the production host from `deploy/cutover` (`cutover.sh`, `rollback.sh`, `lib.sh`,
`test.sh`, `USAGE.txt`, and the rehearsal of #146), never from the dev VM. The deployment steps, `--dry-run` and
`HEALTH_TIMEOUT` are laupernoe's and are in `USAGE.txt`; this sheet only adds the application side.

### Check-list before the switch

- [ ] **System email.** `APP_URL` set (the process exits at start without it with `NODE_ENV=production`),
      `ENCRYPTION_KEY` is the production one (`SESSION_SECRET` may change, it only drops sessions),
      `SMTP_DISABLED` absent. In the admin settings, "Email système" is filled and its test button succeeds. Since
      #151 reset mails go through it only and without it nothing is sent (the route still answers 200): nobody
      could reset a password. Send one reset by hand.
- [ ] **Disk for search.** Since the search takeover (#358, merged 2026-12-03) the GIN search index `idx_messages_search_trgm` (built in the background
      after the start, see Migrations below) takes about 1.5 times the text of the mails: about 300 MB per 100 000
      messages of 2 KB, up to about 1.5 GB with 10 KB bodies. Check free space on the PostgreSQL volume first.
      Postgres then needs the `unaccent` and `pg_trgm` extensions, created `WITH SCHEMA public` by `0015` (trusted:
      the database owner is enough). A role that may not create them no longer stops the start: the log says
      `search extensions or indexes missing` with the SQL to run as an administrator, then restart (search works
      meanwhile, slower, and minds accents without `unaccent`). One already installed in another schema, such as
      `extensions`, is left there and used. Check before the switch, on the production database, as the
      Plimail role: `SELECT extname FROM pg_extension WHERE extname IN ('unaccent', 'pg_trgm');`. After a major
      PostgreSQL upgrade the indexes are dropped and built again at the next start (each carries the major
      version it was built on).
- [ ] **Shadow guards removed.** Automatic: the cutover preflight below checks it. None of `SMTP_DISABLED`,
      `CALDAV_READ_ONLY`, `IMAP_READ_ONLY`, `PUSH_DISABLED`, `OAUTH_REFRESH_DISABLED`, `SIEVE_READ_ONLY`,
      `CARDDAV_READ_ONLY` may be left from the shadow `.env`: `--check-config=cutover` fails on any of them that is
      on, naming it. A leftover `1` silently stops sending, pushing or token refresh (Gmail and Microsoft accounts
      stop after an hour). After the switch, none of their boot lines may be in the log.
- [ ] **`HEALTH_TOKEN`** set. Automatic: the cutover preflight below checks it. `--check-config=cutover` fails
      when it is unset, and every check refuses one under 32 characters (`openssl rand -hex 32`), which would
      also stop the backend from starting. `/api/health` answers 200 with `degraded` when an account is down, so read the
      detail with the token right after the switch.
- [ ] **Configuration preflight.** The new image accepts the production environment for the switch:
      `docker compose run --rm --no-deps -T plimail node dist/server.mjs --check-config=cutover` (or
      `-e PLIMAIL_CHECK_CONFIG=cutover`, with `network_mode: none`) exits 0 and prints `config ok`. It runs every
      start-up check (secrets, database variables, `APP_URL`, `TRUST_PROXY_HOPS`, `HEALTH_TOKEN`) without opening
      the database, and in this mode also fails on a shadow guard left on or a missing `HEALTH_TOKEN`
      ([CONFIG.md](CONFIG.md#checking-a-configuration-without-starting)); exit 1 lists the problems, never the
      values. Plain `--check-config` prints those two as `warning:` lines only. `cutover.sh` and `cutover-check` call it, then the schema check below; `cutover.sh` no
      longer greps the boot log for `database migrations failed` (the base schema check fails first since #165,
      and that grep missed `HEALTH_TOKEN`).
- [ ] **Old backend schema level.** The production database must have every migration of
      `apps/api/src/oldMigrations.ts` in `schema_migrations`: an older one is refused at start (exit 1, the
      missing migrations named; upgrade the old backend and start it once first), unknown extra ones only warn.
      Automatic: after the configuration preflight, `cutover.sh` runs
      `docker compose run --rm --no-deps -T -e 'PGOPTIONS=-c default_transaction_read_only=on' plimail node dist/server.mjs --check-config=schema`
      with the new image on the compose network: it opens the production database in a read-only session (a
      write fails in Postgres), applies nothing, and must exit 0 with `schema ok` last; otherwise the script stops
      before the dump and the switch, nothing changed, and prints the refusal (the missing migrations named).
      An unreachable database fails after 10 s. Its `warning:` lines (unknown extra migrations) are printed and
      do not stop it. `cutover-check` runs the same check against the old backend's database before the switch.
      At start, a refusal is logged as `database schema refused: ...` (not `base schema not applied`).
- [ ] **Sequences after any data copy.** The switch itself copies no data, but every database that was loaded
      from another one (a restored copy, a rehearsal, a staging instance such as maildev, a `pg_restore
      --data-only`, `COPY` or `INSERT ... SELECT`) must have its sequences moved past the rows they number
      right after the load, before the backend starts on it. Otherwise inserts on owned ids collide, and
      `folder_status_revision` stays below `folders.server_count_revision`: new STATUS samples are then dropped
      and folder counts freeze (seen on maildev, #49). The step, generic over every sequence of `public` (owned,
      `nextval` defaults, and the free-standing `folder_status_revision`), only ever moves a sequence forward and
      is idempotent:
      `docker compose exec -T postgres psql -U mailflow -d mailflow -v ON_ERROR_STOP=1 -1 < apps/api/scripts/resync-sequences.sql`.
      Automatic check: `--check-config=schema` (run by `cutover.sh` and `cutover-check`) refuses a database with
      a sequence behind its column, naming it and the column, so the switch stops before the dump with nothing
      changed; run the script, then `cutover.sh` again. A full `pg_dump`/`pg_restore` (as `deploy/shadow`
      does) carries the sequence values and passes as is. The data step below runs the same script again,
      inside its own transaction, at every cutover.
- [ ] **Data step** (`deploy/cutover/migrate-data.sh`, `apps/api/scripts/migrate-legacy-data.sql`). Run by
      `cutover.sh` after the dump, with the old backend stopped and before the new image starts, in one
      `REPEATABLE READ` transaction:
  1. volumes before: rows of every table of `public`, per `user_id`, `account_id`, `calendar_id` and
     `address_book_id`, messages per folder (`account_id:folder`), the next value of every sequence;
  2. the preferences MailFlow kept in another shape than the new backend reads are converted, the original of
     each changed value kept in `cutover_preferences_backup` (`user_id`, `key`, `original`, `converted`).
     `hiddenFolders` `{ "<accountId>": ["<path>"] }` becomes `["<accountId>:<path>"]` (the shape Noé's readers on
     `noe/maildev` accept, and the one PATCH writes); `autoLockMinutes`, `folderSyncInterval`, `sidebarWidth` and
     `markReadDelay` become whole numbers as text (`5` becomes `"5"`); `pageSize`, `syncInterval` and `fontSize`
     text; `imageWhitelist` both lists present, trimmed, lower-cased, a domain without its leading `@` or `.`,
     once each; `aiActions` bounded as the old PATCH bounds it (the AI screens are gone, the list stays for a
     rollback); the booleans read as `::boolean` did (`"true"`, `0`); `theme` outside the three themes becomes
     `system`; an enum value outside its list (`replyDefault`, `markReadBehavior`, `remoteImages`, `weekStart`,
     `readReceiptReply`, `afterRemove`, `conversationMode`, `timeFormat`) is removed, as is a value of the wrong
     type for a key the contract types (the reader then uses its default, as it would anyway); `listSort` keeps
     its valid entries with their defaults filled; `hoverActionSet` its known actions in the canonical order;
     JSON `null` is removed. Unknown keys and `shortcuts`, `swipeActions`, `expandedAccounts`, `folderOrder` are
     left as they are. The full list is `pg_temp.plimail_pref` in the SQL;
  3. `resync-sequences.sql` (above);
  4. volumes after, compared: any row count that moved, a preference changed outside the converted keys, a
     converted value that a second run would change again, or a sequence still behind its rows raises, the
     transaction is rolled back (nothing converted; a sequence the resync moved stays moved, which is harmless),
     `cutover.sh` starts the old backend again on its image and stops. The volumes before and after go to
     `backups/migrate-data-<stamp>.tsv` (mode 600; it names users and folders, keep it with the dump).
     Idempotent: a second run converts nothing. `migrate-data.sh --dry-run` runs the same reads and checks, then
     rolls back; it locks no row and writes nothing (no `FOR UPDATE`, no `UPDATE`, no backup table, no sequence
     moved), so it can run on production while the old backend writes: it neither waits for those writes nor
     fails on them. Preferences that are not a JSON object (a scalar or a list) are counted in a `WARNING` and
     left as they are. `migrate-data.sh --counts` writes the volumes only. Proven by
     `apps/api/src/legacyDataMigration.test.ts` (PGlite, MailFlow schema), `deploy/cutover/test.sh` (a dry run
     beside a concurrent write included) and `cutover-check` (step 2a, the real old image).
     What the volume check proves: before and after are read in the step's own transaction (one snapshot), so it
     shows that the step itself added, removed or moved no row and lowered no sequence; it does not compare with
     anything outside. `--counts` after the start of the new image (compare with the step's report) differs by
     design: the new image's migrations add tables (`sessions`, `user_session_epochs`, `recovery_email_*`,
     `pending_flag_pushes`, `carddav_*`, `user_notifications`, `calendar_shares`, 0019
     `calendar_share_recipients` with its backfill rows, 0050 `email_account_verifications`, 0056
     `sync_changes` and the others listed under Migrations) and `system_settings` defaults (0002); messages and
     folders move with the sync, `sync_changes` with every write to them (0056 triggers), and `auth_events`
     with each sign-in. A table of the old backend that lost rows right after the start is the
     only thing to look at.
  - [ ] **On a copy of production first** (the night before, never on the production volume): restore the
        latest dump into a throwaway PostgreSQL (`pg_restore` of the full dump: the sequences come with it), then
        `MIGRATE_PSQL='docker exec -i <container> psql -U mailflow -d mailflow' deploy/cutover/migrate-data.sh --dry-run`,
        the same without `--dry-run`, and once more (it must say `0 user(s), 0 value(s)` and `0 sequence(s)
        moved`). Read the `preferences to convert` and `preferences converted` lines (the count per key) and keep the reports. Start the new
        image on that copy, sign in as a test user restored there if one exists, and check Réglages and the
        hidden folders. Time that start: it runs the new migrations, among them the plain `CREATE INDEX` on
        `messages` of 0012 (the only one on `main` on 2026-12-04), in the start-up transaction before the server
        listens, so on the production-sized copy it shows how much of `HEALTH_TIMEOUT` (120 s) they take; above
        about 60 s, raise `HEALTH_TIMEOUT` or create the indexes beforehand with `CREATE INDEX CONCURRENTLY`
        (see Migrations below), or the automatic rollback fires. Any `FAILED` line: do not cut over, post it
        on #49.
  - [ ] On production, the day before: `deploy/cutover/migrate-data.sh --dry-run` (read the same counts).
- [ ] **Graceful stop.** `stop_grace_period: 30s` on the `plimail` service. On SIGTERM the backend delivers held
      ("undo send") messages and forces the exit at `FORCE_EXIT_MS` (28 s, `packages/smtp/src/shutdown.ts`).
- [ ] **Migrations.** On `main` (2026-12-04, `apps/api/src/migrations.ts` and `packages/core/src/migrations.ts`),
      run in name order: `0001_sessions` (#64), `0002_default_system_settings` (#96, inserts missing defaults),
      `0003_messages_is_deleted_not_null` and `0004_users_recovery_email_unique` (#208, the only two that change
      data, see below), `0005_recovery_email_changes` (#153), `0005_user_session_epochs` (#227),
      `0006_pending_flag_pushes` (#173, core), `0008_carddav_address_books` (#196),
      `0009_folder_sync_exclusions` (#260, core), `0010_account_notification_folders` (#275),
      `0011_totp_recovery_codes` (#283), `0012_messages_read_indexes` (#289), `0013_user_notifications` (#310),
      `0014_user_ai_settings` (#244), `0015_search_functions` (#358, core), `0016_calendar_shares` (#409),
      `0017_mail_attachment_uploads` (#410), `0019_calendar_share_recipients` (#443, the verified recipient of
      each share, backfilled once, flag table `calendar_share_recipients_backfill`), `0023_user_totp_steps`
      (#479, the last TOTP step used), `0050_account_address_verifications` (`email_account_verifications` and
      `address_verification_sends`), `0053_device_tokens` (native app tokens), `0054_push_installs` (native
      app push, `push_devices`, specs/api/push.md), `0056_sync_changes` (`sync_changes`,
      `sync_change_horizons` and the triggers), `0059_sync_truncate` and `0061_sync_more_kinds` (#477, triggers
      only, on `calendars`, `calendar_events`, `caldav_accounts`, `carddav_*`, `contacts` and
      `email_account_verifications`) (the change feed of the mobile clients, see below),
      `0060_device_token_rotation` (`device_token_history`), `0062_send_idempotency` (#482, `send_idempotency`,
      the idempotency keys of sends, a new table only), `0063_calendar_share_unproven_recipients` (audit 5 item 21:
      deletes the 0019 bindings to users who never proved the share's address, shares back to pending) and
      `0064_calendar_public_link_token_hash` (item 29: `token_hash` and `token_enc` added to
      `calendar_public_links`, `token` made nullable, hashes backfilled; the tokens are sealed at start). There is no 0007 on `main` (the number was held for
      the search functions, which landed as 0015), and no 0018 or 0020 yet. The old backend ignores the new
      tables after a rollback. All are idempotent (no migrations table) and run in one transaction at start,
      before the server listens, so their time
      counts against `HEALTH_TIMEOUT`.
      `0015_search_functions` (the search takeover #358: laupernoe's search batch from #204 with the API part
      of #187) creates `unaccent` and `pg_trgm` `WITH SCHEMA public`
      when the role may (else it warns, see Disk for search) and the `IMMUTABLE` functions `public.plimail_fold`,
      `public.plimail_search_text` and `public.plimail_search_recipients`; it builds no index, so it is quick.
      The search indexes (`idx_messages_search_trgm`, GIN about 1.5 times the text, `idx_messages_search_order`,
      and the small GIN `idx_messages_search_subject` and `idx_messages_search_from`, about 45 MB together per
      250 000 messages) are then built in the background, `CREATE INDEX CONCURRENTLY`, one process at a time
      (advisory lock), without blocking writes: the server is healthy before they exist and search is correct but
      slow until then. The log says `search indexes built` (with the time, `ANALYZE messages` included; 64 s for
      the whole build on 250 000 messages in the lab) or `search indexes not built` (the next start tries again;
      an index left INVALID is dropped and rebuilt; a stale one is rebuilt beside it, then renamed). A restart
      during the build does not wait for it: the build's connection is checked every 2 s
      (`client_connection_check_interval`) and PostgreSQL cancels an orphan build, which would otherwise hold
      its lock on `messages` and make the next start's 0012 wait or deadlock. Time the build on a restored,
      production-sized copy. The old
      search indexes (`idx_messages_search_vector`, the three `*_trgm`) stay as long as a return to the old
      backend is possible. 0003 and 0004 (#208, which superseded #110; decision on #49) are the ones that change
      data, and 0012 the one that indexes `messages`:
  - [ ] **0056 adds triggers to existing tables.** `0056_sync_changes` (specs/api/sync.md#syncchanges) creates
        `sync_changes`, `sync_change_horizons`, the sequence `plimail_sync_seq`, the functions
        `public.plimail_sync_*` and AFTER triggers `plimail_sync_*` on `messages`, `folders`, `email_accounts`
        (INSERT and DELETE at statement level with transition tables, UPDATE at row level with a WHEN clause on
        the columns the client sees), `account_aliases`, `account_notification_folders`,
        `folder_sync_exclusions` and `users` (row level). No column changes, no data is rewritten, nothing is
        backfilled (a client starts with a reset), so it is quick. It needs PostgreSQL 14+ (`CREATE OR REPLACE
        TRIGGER`, `xid8`) and a role that owns those tables (like 0012). From then on every write to them, the
        old backend's too after a rollback, also writes `sync_changes`: one `INSERT ... ON CONFLICT` per
        INSERT or DELETE statement, and one per row an UPDATE changes visibly (an UPDATE of the body cache,
        `read_changed_at` or `synced_at` only evaluates the WHEN clause). Measured on PostgreSQL 16 with 50 000
        messages (#429 follow-up): a bulk `read_changed_at` update spent 136 to 158 ms in the statement trigger
        and 0 in the row trigger, a 10 000 row body-cache update 32 ms and 0; marking 50 000 messages read costs
        1.06 to 1.16 s in the row trigger against 0.51 to 0.62 s in the statement one (half a second more on a
        statement of about 20 s): the frequent writes the client does not see became free, the rare bulk visible
        change costs a little more. After a
        rollback nobody prunes the table; to remove the feature by hand, drop every trigger of ours
        (`SELECT format('DROP TRIGGER %I ON %I;', tgname, tgrelid::regclass) FROM pg_trigger WHERE tgname LIKE
        'plimail_sync_%'`, run its output), then every function `public.plimail_sync_*`,
        `DROP TABLE sync_changes, sync_change_horizons; DROP SEQUENCE plimail_sync_seq;`. The next start of the
        new backend creates them again. Time a bulk write (the first sync of a large account) on the shadow
        copy with and without the triggers.
        **Measured on the lab (2026-12-04, main 55416f9f, G2 run 15).** 5 000-row statements on a copy of the
        soak database (2 285 messages, search indexes built), triggers on then off (`ALTER TABLE ... DISABLE
        TRIGGER plimail_sync_*`), median of 3 rounds:

        | 5 000 rows                      | time on / off (ms) | WAL on / off (MB) | feed rows written |
        | ------------------------------- | ------------------ | ----------------- | ----------------- |
        | insert (a first sync)           | 1 491 / 1 512      | 41.7 / 38.6       | 5 000             |
        | flag (`is_read`)                | 1 078 / 1 032      | 41.1 / 38.2       | 5 000             |
        | star (`is_starred`)             | 1 172 / 1 056      | 40.7 / 37.7       | 5 000             |
        | move (delete and insert)        | 920 / 800          | 45.5 / 39.5       | 10 000            |
        | purge of a folder (delete)      | 91 / 45            | 3.2 / 0.3         | 5 000             |

        So about +8 % WAL and 0 to 10 % time on inserts and flag updates (the search indexes dominate), +15 % on
        a move, and a purge that is cheap without the feed costs 46 ms and 2.9 MB more (one tombstone per row).
        Through the API in the 30 min soak (10 accounts, bulk rounds of 170 to 200 ids every 5 min), a bulk
        star writes 1.04 feed rows per id, a bulk read or unread 2.07 and a bulk move 4.1: the extra rows are
        upserts of the folder row (its counts), rewritten about once per moved or read message by the engine's
        follow-up, not new rows. `sync_changes` went from 2 070 to 4 211 rows (one row per entity, so it grows
        with new mail and tombstones until the 30 day prune), 0.9 to 2.5 MB, at most 1 667 dead tuples, kept
        down by 13 autovacuums. Verdict PASS: heap after GC +1.95 MB/h, RSS +9.1 MB/h over 20 min after warm-up
        (268.7 to 272.4 MB), 0 persistent UID gap, every account idling, p95 list 17 ms, body 30 ms, search 25 to
        59 ms by class.
  - [ ] **0061 adds the calendars, events, address books and contacts to the feed.** `0061_sync_more_kinds`
        adds functions `public.plimail_sync_*` and AFTER triggers `plimail_sync_*` (same rule as 0056) on
        `calendars`, `calendar_events`, `caldav_accounts` and `carddav_accounts` (the name only), `carddav_books`,
        `carddav_cards`, `contacts` and `email_account_verifications` (an address proof made, dropped or moved
        changes `verified` of its account), plus AFTER TRUNCATE triggers on them. Nothing is altered or
        backfilled. Same removal as 0056.
  - [ ] **0059 resets every client on a TRUNCATE.** `0059_sync_truncate` adds `public.plimail_sync_reset_all()`,
        `public.plimail_sync_truncated()` and AFTER TRUNCATE statement triggers `plimail_sync_<table>_truncate` on
        the seven tracked tables: a TRUNCATE (the old backend's backup restore, `TRUNCATE ... CASCADE` then
        `INSERT`) moves the horizon of every user to that transaction, so every cursor issued before gets
        `reset: true` instead of keeping entities the restore removed. A restore that drops and recreates the
        tables (`pg_restore --clean`, a `psql` dump with `DROP TABLE`) fires no trigger: after one, run
        `SELECT public.plimail_sync_reset_all();` before the backend serves again (the next start recreates the
        triggers on the recreated tables). A logical restore into a new cluster (pg_dump, major upgrade) brings feed positions above the
        new counter: the next start deletes them and resets every client once (log: `sync feed positions from
        another database cluster removed`). After a point-in-time recovery, run `plimail_sync_reset_all()` by hand. Removal by hand: `DROP TRIGGER plimail_sync_<table>_truncate ON <table>`
        for the seven tables, then `DROP FUNCTION public.plimail_sync_truncated, public.plimail_sync_reset_all;`.
  - [ ] **0012 builds two indexes at boot.** `idx_messages_thread_page` and `idx_messages_account_message_id_lower`
        are plain `CREATE INDEX` (CONCURRENTLY is not allowed in the transaction): a SHARE lock on `messages`
        while they build (writes wait, reads go on). Measured on the lab: 0.35 s and 0.53 s for 251 594 rows
        with the table in memory, 25 MB and 16 MB on disk; count a few seconds per million rows plus reading the
        table from disk. Time them on a restored, production-sized copy of the dump; if 0003 and 0012 together
        come close to `HEALTH_TIMEOUT` (120 s), raise it, or create both indexes by hand beforehand with
        `CREATE INDEX CONCURRENTLY` and the same names and definitions (0012 is then a no-op).
  - [ ] **Lock waits at boot are bounded.** A trigger the same statement created (its comment
        `plimail:<sha256 of the statement>:<sha256 of its pg_get_triggerdef>`; without one, a
        `pg_get_triggerdef` identical to the statement) and an index that already exists are skipped without a
        lock on their table, so a
        start on an up-to-date database takes no lock on the old backend's tables. Whatever still runs (the
        first start: 0003, 0004, 0012, 0056, 0059) waits at most 3 s per lock (`lock_timeout`; writes to that
        table queue behind the wait); the whole transaction is then rolled back and tried again after 5, 5, 10,
        10, 15, 15 and 15 s, at most 99 s in all, inside `HEALTH_TIMEOUT`. The fatal line `database migrations
        failed: migration <name> waited more than 3 s for a lock on <table>, 8 times; held by pid <n> (idle in
        transaction for <s> s, ...)` names the sessions holding a lock, and the process exits with code 75
        (`docker inspect -f '{{.State.ExitCode}}'`). With `restart: unless-stopped` the container starts again
        and repeats this as long as the session stays: act on the named pid, check it is the stuck one (a reader
        idle in its transaction is listed too), then `SELECT pg_terminate_backend(<n>);`. A second replica
        still waits for the first one's migrations (advisory lock, no timeout).
  - [ ] Right before the cutover, find the sessions left idle in a transaction and end them (or the client
        that opened them): `SELECT pid, application_name, now() - xact_start FROM pg_stat_activity WHERE state
        LIKE 'idle in transaction%';`, then `SELECT pg_terminate_backend(<pid>);`.
  - [ ] An index skipped by name may be INVALID (a manual `CREATE INDEX CONCURRENTLY` that failed, see 0012):
        `SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;` must return no row of ours; drop and
        rebuild one that does.
  - [ ] Count, read-only, on the shadow copy and again on production the day before:
        `SELECT count(*) FILTER (WHERE is_deleted IS NULL), count(*) FROM messages;` and
        `SELECT lower(recovery_email), array_agg(username ORDER BY created_at NULLS LAST, id) FROM users
        WHERE recovery_email IS NOT NULL GROUP BY 1 HAVING count(*) > 1;` (the first username keeps the address).
  - [ ] `is_deleted` backfill. 0003 costs about 0.19 ms per NULL row (36.8 s for 200 000), so 120 s is reached
        near 600 000 NULL rows, and a rollback fired meanwhile starts the old backend while the UPDATE still runs
        server side. With more than about 100 000 NULL rows, run `apps/api/scripts/backfill-is-deleted.sql`
        with psql before the cutover (batches of 10 000, one commit each, safe while the old backend runs; it
        prints the counts before and after). The second count must be 0; 0003 then only sets NOT NULL.
  - [ ] Displaced recovery addresses. Each account in the list above but the first loses its address: no reset
        mail until it sets a new one, and with `mfa_enforcement = required` and no TOTP it goes to TOTP
        enrollment after the password alone (it used to get a code by mail). Tell those users, or fix the
        addresses by hand before. After the start, the log has a warning `recovery email removed from N
        account(s)` with the usernames, repeated at each start until `recovery_email_displaced` is dropped.
- [ ] **Cutover check, both ways, on the final image.**
      `pnpm --filter @plimail/e2e-cutover cutover-check` (forward: old writes, new reads; reverse: new writes,
      old reads; roll forward: the `TRUNCATE sessions;` step of the rollback below) and
      `bash deploy/cutover/test.sh`. Local result of 2026-12-02 on `main` with #149, #260 (0009) and #275 (0010)
      merged locally: forward 37 pass, 0 fail, 1 expected (the old backend's Redis sessions); reverse 18 pass,
      0 fail; roll forward 4 pass, 0 fail, 1 expected (without the TRUNCATE, a session opened on the new backend
      survives a password reset made by the old one). Green means 0 `fail`; the report is
      `e2e/cutover/out/report.md`.
- [ ] G2 green (0 unexplained) and G3 green, logs read.
- [ ] Re-login announced: everybody signs in again (second factor and trusted device still work); SSO-only accounts
      cannot sign in on V1.
- [ ] `--dry-run` of `cutover.sh` and `rollback.sh` read by both developers; rollback rehearsed.

After the switch: log in, send and receive a test mail, read `/api/health` with the token, watch the logs for an
hour. The journey is the HAR/smoke tour with a test account on the production URL; never run `record` against
production, it empties folders.

### Rehearsal on a copy of production

The whole night, run on a copy of the production database on the dev VM, before the real switch:
`deploy/cutover/rehearse.sh <dump-file> <report.md>`. Production is never touched: the script only reads the
dump file. It needs the data step (#432) on the checkout it runs from.

**Handing over the dump (Noé).** On production, a read-only `pg_dump -Fc` (the old backend keeps running):
`docker compose exec -T postgres pg_dump -U mailflow -Fc mailflow > plimail-copy-<date>.dump`, then
`chmod 600` and copy it to the dev VM with `scp` into `~/g4-copy/` (mode 700), outside any git checkout. Never
through GitHub, an issue, a PR or a chat: only the path is posted. The production `.env` and its
`ENCRYPTION_KEY` are not needed and are refused if set.

**What it does, in one command** (about the time of the restore plus 2 to 3 minutes, more while the search
indexes build):

1. a throwaway compose project (`deploy/cutover/rehearsal/copy.yml`, project `plimail-g4-rehearse`, API on
   `127.0.0.1:18197` only) in the production layout cutover.sh expects (compose file, override pinning the
   image, postgres `mailflow`). The dump is restored with `pg_restore --no-owner --no-privileges` (or `psql`
   for plain SQL, gzipped or not), then `vacuumdb --analyze-only`.
2. The copy cannot reach anything: plimail, postgres and redis are only on an `internal` Docker network (no
   route out, no DNS: no IMAP, SMTP, CalDAV, CardDAV, OAuth, push or update check). The script checks it
   from the postgres container and stops before the restore if a route exists. `ENCRYPTION_KEY` is a fresh
   random key, so every stored mail password and OAuth token of the copy is undecryptable: the accounts fail
   to sign in, which is expected (health may say `degraded`). The shadow guards (`IMAP_READ_ONLY` and the
   others) are not used: the cutover preflight refuses them, and the preflight is part of what is rehearsed.
   No OAuth client, no VAPID pair.
3. The old image (`--old-image`, default `ghcr.io/laupernoe/plimail:1.4.0` pinned by digest, as in
   production; the report prints its version) starts on the copy. Then the real scripts of `deploy/cutover`: `migrate-data.sh --dry-run` beside the old backend,
   `cutover.sh --dry-run`, `cutover.sh` (preflight, schema check, dump, data step, switch, health), a second
   `cutover.sh` (must say `already on`) and `migrate-data.sh --dry-run` again (must convert nothing and move
   no sequence), `rollback.sh` (with `--revert` of the preferences), `TRUNCATE sessions;` as in Rollback
   below, and `cutover.sh` once more (roll forward). The new image is `--new-image`, or built from the
   checkout and removed at the end.
4. Timed: restore, each script, the API unavailability (health polled every 0.2 s), each start until health,
   every statement of the new image's start-up migrations from the postgres log (`CREATE INDEX` of 0012,
   0020 if present, the 0003 backfill, `ALTER TABLE`; index or table names only), and the background search
   index build. Compare the start of the first cutover with `HEALTH_TIMEOUT` (120 s, `HEALTH_TIMEOUT=` to
   rehearse another value).
5. `migrate-data.sh --counts` after the restore, with the old image running, after the cutover, after the
   rollback and after the roll forward. Each difference of rows per table is explained against the list
   below: a table that lost rows or disappeared, or a sequence that went back, is `FAIL`; a new table or a
   growth not in the list is `WARN` (add it here once understood); everything else `PASS`.
6. The report (markdown, mode 600, written outside the checkout) holds counts and timings only: table names,
   row counts, number of folders, sequences and durations; never a name, address, folder, id or the data
   step's error details (those stay on the terminal). Post it on #26 / #49.
7. Everything is removed at the end, Ctrl-C included: containers, the volume with the copy, the dumps
   cutover.sh wrote, the work directory (`REHEARSE_TMP`, default `/var/tmp`) and the built image. Delete the
   dump file itself by hand once the rehearsal is read. `REHEARSE_KEEP=1` (debugging only) leaves it all up.

It refuses to start (exit 2) when the Docker root or `REHEARSE_TMP` has less free space than 5 times the dump
(`REHEARSE_DISK_FACTOR`), before anything is created.

Exit 0 on `PASS` or `WARN`, 1 on `FAIL`, 2 when it refused to start. Tested end to end on the synthetic data of
`cutover-check` (`deploy/cutover/rehearsal/sample-dump.sh <out.dump>`: the old image writes the seed of
`e2e/cutover` through its API against the lab, then `pg_dump -Fc`; no real data).

Expected differences (read by `rehearse.sh`; `new` = table created, `grow` = more rows, `shrink` = fewer rows;
`*` matches any name part):

<!-- rehearse-expected:begin -->
```text
new    sessions                    0001
new    recovery_email_displaced    0004
new    recovery_email_changes      0005
new    user_session_epochs         0005
new    pending_flag_pushes         0006 (core)
new    carddav_*                   0008
new    folder_sync_exclusions      0009 (core)
new    account_notification_folders 0010
new    totp_recovery_codes         0011
new    instance_keys               0011
new    user_notifications          0013
new    user_ai_settings            0014
new    calendar_shares             0016
new    calendar_public_links       0016
new    mail_attachment_uploads     0017
new    mail_autoreply_settings     0018 (empty until a user sets an auto-reply)
new    mail_autoreply_log          0018 (empty until an auto-reply is sent)
new    calendar_share_recipients   0019
new    calendar_share_recipients_backfill 0019 (one flag row once the backfill ran)
new    oauth_account_identities    0022 (empty until an OAuth account signs in again)
new    user_totp_steps             0023
new    email_account_verifications 0050
new    address_verification_sends  0050
new    device_tokens               0053
new    push_devices                0054
new    sync_changes                0056 (one row per entity written since)
new    sync_change_horizons        0056 (pruning and TRUNCATE horizons)
new    device_token_history        0060
new    send_idempotency            0062
new    calendar_subscriptions      0067 (empty until a user subscribes to a calendar by URL)
new    calendar_subscription_events 0067 (the events of the subscribed calendars)
new    cutover_preferences_backup  data step (originals of the converted preferences)
grow   system_settings             0002 inserts the missing defaults
grow   recovery_email_displaced    0004 (one row per displaced address)
grow   calendar_share_recipients   0019 backfill
grow   sync_changes                0056/0061 triggers: every write to mail, calendar or contact rows, by either backend
grow   sync_change_horizons        0059 a TRUNCATE of a tracked table, pruning
grow   user_totp_steps             TOTP sign-ins on the new backend
grow   send_idempotency            sends on the new backend
grow   auth_events                 sign-ins
grow   sessions                    sign-ins on the new backend
shrink sessions                    TRUNCATE before the roll forward
```
<!-- rehearse-expected:end -->

### Rollback

`cutover.sh` runs it by itself, preferences included, on a health timeout and on any failure or interrupt
(a failing command, the data step, Ctrl-C, SIGTERM, SIGHUP) once the old backend is stopped: production is never
left stopped (`CUTOVER FAILED after the point of no return (<stage>): <why>`, then rollback.sh in its own session,
logged to `backups/rollback-<stamp>.log`; `deploy/cutover/test.sh` injects one at each step, a second Ctrl-C and a
dead terminal included). Run the cutover inside tmux or screen. `rollback.sh` restores the saved override (old
image, same database). The data is **not** restored; a restore from the dump loses everything written since the cutover and is a decision, not a script. What stays after a rollback:

- Data written by the new backend stays, and is read by the old one (`cutover-check` reverse proves it).
- Preferences: `rollback.sh` stops the new backend and runs `migrate-data.sh --revert` before it starts the old
  image: every value the data step converted gets its original back from `cutover_preferences_backup`, unless the
  user changed it since (that newer value stays; the count is printed). A `hiddenFolders` still a list after
  that (changed, or first set, through the new backend) is also put back in the `{ "<accountId>": ["<path>"] }`
  shape, the only one the old frontend reads; a list with an entry that is not `<accountId>:<path>` stays as it
  is (the old frontend then shows every folder). Other keys changed in the new backend keep their value, in shapes
  the old backend wrote too. `--keep-preferences` skips it; a failure only warns (run `migrate-data.sh --revert`
  by hand). The backup table stays; the next cutover converts again, and replaces the backup of a key the old
  backend wrote again meanwhile.
- Added tables: `sessions` (0001), `recovery_email_displaced` (0004), `recovery_email_changes` and
  `user_session_epochs` (0005), `pending_flag_pushes` (0006), `carddav_accounts`, `carddav_books` and
  `carddav_cards` (0008), `folder_sync_exclusions` (0009), `account_notification_folders` (0010),
  `totp_recovery_codes` and `instance_keys` (0011), `user_notifications` (0013), `user_ai_settings` (0014),
  `calendar_shares` and `calendar_public_links` (0016), `mail_attachment_uploads` (0017),
  `calendar_share_recipients` and `calendar_share_recipients_backfill` (0019), `user_totp_steps` (0023),
  `email_account_verifications` and `address_verification_sends` (0050), `device_tokens` (0053),
  `push_devices` (0054), `sync_changes` and `sync_change_horizons` (0056), `device_token_history` (0060),
  `send_idempotency` (0062), the `token_hash` and `token_enc` columns of `calendar_public_links` (0064),
  with their indexes; the `mail_invites` markers the new backend writes in the old
  table; the read indexes of 0012 and the search functions (0015) and indexes stay and are harmless to
  the old backend (the old search indexes were kept). To get the disk back after a rollback that is meant to last:
  `DROP INDEX CONCURRENTLY IF EXISTS idx_messages_search_trgm;` then the same for `idx_messages_search_order`,
  `idx_messages_search_subject` and `idx_messages_search_from` (CONCURRENTLY takes one index per statement and runs outside a transaction). Leave the `plimail_*` functions and the extensions:
  they cost nothing and a new start would need them again.
- Public ICS links (0064): `calendar_public_links` has existed since 0016 and the legacy backend has no public
  links, so the old backend is not affected. A rollback to a new-backend image older than 0064 is: sealed links have
  `token` NULL, so the feed answers 404, the share list builds an empty URL and `PUT public-link` does nothing until
  the link is deleted. Delete and create the links again after such a rollback. 0063 removed bindings for good (the
  affected shares are pending until their recipient proves the address).
- `messages.is_deleted` stays NOT NULL and the unique index on `lower(users.recovery_email)` stays (0003/0004):
  the old backend never writes NULL there, but on an address already used it answers 500 on
  `PATCH /profile/recovery-email`, 409 "Username already taken" on the admin user edit, and the same 409 on a
  registration through an invite whose address is taken. The restore query for the displaced addresses is in
  `apps/api/src/migrations.ts` (0004).
- **The sync feed keeps filling.** The triggers of 0056, 0059 and 0061 stay: every write of the old backend also writes
  `sync_changes` (one row per entity), and nothing prunes it until the new backend runs again. They run as the
  writing role with its `search_path` (not `SECURITY DEFINER`, unqualified table names), so the old backend must
  use the same role and schema as the new one (true in the cutover: one database, one role); otherwise its
  writes to the tracked tables fail. The old backend's backup restore (TRUNCATE then INSERT) resets every
  mobile client (0059). To stop it after a rollback meant to last, run the removal SQL of 0056 and 0059 above (it covers 0061).
- **Lost:** flag changes queued in `pending_flag_pushes` that were not yet sent are never replayed by the old
  backend. Mail sent between the cutover and the rollback is not undone; scheduled sends the new backend created
  are sent by the old one. Users are signed out again.
- **Sessions after a rollback and a roll-forward.** The old backend keeps its sessions in Redis and never
  touches `sessions` or `user_session_epochs`: a password changed or reset under the old backend neither
  deletes the new backend's `sessions` rows nor moves the epoch. Before starting the new backend again,
  run `TRUNCATE sessions;` (everyone signs in again, as at the cutover; `cutover-check` step 5 proves both the
  need and the step). A session row signed in without
  an epoch counts as epoch 0, so a user whose epoch is above 0 cannot keep such a row anyway.
- A fresh install (an empty database) applies the base schema and records the old migrations (#179); that is not
  part of the rollback.
- **Key rotation.** If `ENCRYPTION_KEY_PREVIOUS` is set (#192 was merged into `noe/security-followups`, not into `main`: `main` does not read it yet), do not roll back in the middle of a rotation.
  The new backend never writes the `enc:v2` format by itself (only `rotate-encryption-key --format=v2`, an admin
  action that is not on `main` yet); if v2 was ever written, run `--format=v1` first, or the old backend cannot read those values.

**Green means.** Check-list ticked, `cutover-check` 0 fail, `test.sh` green, health green after the real switch,
a login, a send and a receive by hand, logs quiet for an hour.

## Status at a glance

| Gate | Command (short)                                    | Last known result                                                                                      | Blocking                        |
| ---- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------- |
| G0   | `pnpm test:contract`, CI `contract`                | 2026-12-01: 222 pass, 0 fail on the old backend (#57); new backend in CI since 2026-12-02 (#113, #147) | none, done                      |
| G1   | `pnpm check`, CI `check` and `lab`, `perf`, `load` | green per PR; 2026-12-01: load 0 lost, 0 errors (#128); 2026-12-02: read indexes (#254, #289)          | per PR                          |
| G2   | `pnpm diff:g2`, `pnpm diff:render`, `smoke`        | 2026-12-04, run 15 (main 55416f9f): HAR 0, contract 0, render 0                                        | a run after the next API merges |
| G3   | `deploy/shadow`, `e2e/api-soak`                    | 2026-12-02: soak 8 h, 0.19 MB/h, IDLE 100 %, 0 UID gap; lab rehearsal 2 h PASS (#315)                  | prerequisites above, a night    |
| G4   | `cutover-check`, `deploy/cutover`                  | 2026-12-04 (d82bcbcd): fwd 41/0/1, rev 18/0, roll fwd 4/0/1; rehearsal PASS, 0 WARN (synthetic)        | 0012 timing, prod copy, G2, G3  |

G2 row and the 0056 measures updated on 2026-12-04 (main 55416f9f). G3 and G4 updated on 2026-12-04 (#351 merged
on 2026-12-03; G4 run against `main` at d82bcbcd with the real old image `ghcr.io/laupernoe/plimail:latest`, the
rehearsal on `rehearsal/sample-dump.sh` data, no real data). G0 and G1 as of 2026-12-02. Update the date and the
results when a gate moves.

G4 was done on 2026-12-06 (main f203faf): the cutover ran with about 6 s of downtime, after a rehearsal on a copy of
the production data that passed. The expected list above was completed afterwards with the three empty tables of the
auto-reply and OAuth identity migrations, so a rehearsal no longer warns about them.
