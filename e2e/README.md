# e2e

Tests that need a running backend and the mail lab. They are not part of `pnpm test`: they
run at the validation gates (`docs/PLAN.md`).

| Path        | What                                                                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `legacy/`   | The old Plimail backend (published image), its PostgreSQL and Redis, wired to the lab                                                         |
| `contract/` | Contract tests: every route of `@plimail/contract` against a backend (`pnpm test:contract`)                                                   |
| `har/`      | One Playwright journey recorded as a HAR, for the old/new differential (`pnpm --filter @plimail/e2e-har record`)                              |
| `har/`      | The screen tour: every screen of the frontend opened once, with a verdict per screen (`pnpm --filter @plimail/e2e-har smoke`)                 |
| `diff/`     | The old/new differential of the G2 gate: HAR comparator, allowlist of explained differences, `pnpm diff:g2`                                   |
| `diff/`     | The render differential: the same corpus read by both backends, `pnpm diff:render`                                                            |
| `cutover/`  | In-place cutover (G4): the old backend writes, the new one reads the same database, and back (`cutover-check`)                                |
| `api-soak/` | Long run of the new API with the real engine on the soak lab (G3 preview: memory, IDLE, UIDs), `pnpm --filter @plimail/e2e-api-soak api-soak` |

## The old backend (`legacy/`)

```bash
pnpm lab:up                                   # Dovecot 1143, Mailpit 1025/8025 (lab/compose.yml)
cp e2e/legacy/.env.example e2e/legacy/.env    # throwaway secrets, never reuse them
docker compose -f e2e/legacy/docker-compose.yml up -d --wait
# ... http://localhost:13000
docker compose -f e2e/legacy/docker-compose.yml down -v
```

- Every compose file under `e2e/` publishes its ports on `127.0.0.1` only (a test checks it): these stacks have
  throwaway credentials and must not be reachable from the network.
- Image `ghcr.io/laupernoe/plimail:latest` (`PLIMAIL_TAG` picks another tag). Nothing is built here.
- HTTP on host port 13000 (`LEGACY_HTTP_PORT`); the HTTPS port is not published. `APP_URL` follows the
  port, so the WebSocket accepts the origin `http://localhost:13000`.
- PostgreSQL and Redis have no published port and keep their data in tmpfs: `down -v` leaves nothing.
- The backend reaches the lab through the host: mail servers are `host.docker.internal` with the lab's
  host ports (IMAP 1143, SMTP 1025). The lab has no TLS, private addresses and non-standard ports, so
  an admin has to allow them (`PATCH /api/admin/settings`); the contract run does it.
- A throwaway CalDAV server, Radicale (`tomsquest/docker-radicale`, GPL: a test image only, never a
  dependency of the code), for the calendar routes, as the lab has none. Any login is accepted. The
  backend reaches it at `http://radicale:5232/`, the host at `http://localhost:15232/`
  (`LEGACY_CALDAV_PORT`). Data in tmpfs.
- Several stacks side by side: give each its own `COMPOSE_PROJECT_NAME` and `LEGACY_HTTP_PORT`.

A fresh backend has no user: the first `POST /api/auth/register` becomes its admin, and registration
then closes (invites only).

## Contract tests (`contract/`)

```bash
pnpm lab:up && docker compose -f e2e/legacy/docker-compose.yml up -d --wait
pnpm test:contract                            # CONTRACT_BASE_URL=http://localhost:13000 by default
CONTRACT_REPORT=report.json pnpm test:contract
```

Against the new backend (`apps/api` on the host, a lab database at the current schema):

```bash
DATABASE_URL=postgres://plimail:plimail@localhost:5433/<db> SESSION_SECRET=... ENCRYPTION_KEY=... \
  PORT=13100 APP_URL=http://localhost:13100 TRUST_PROXY_HOPS=0 pnpm --filter @plimail/api start
CONTRACT_TARGET=new CONTRACT_BASE_URL=http://localhost:13100 CONTRACT_MAIL_HOST=127.0.0.1 \
  CONTRACT_SEED=0 pnpm test:contract
```

`CONTRACT_MAIL_HOST=127.0.0.1`: the API runs on the host, not in Docker. `CONTRACT_SEED=0` while the API
runs on the fake engine, which never syncs the lab: the cases that need seeded messages then fail.

CI (`.github/workflows/contract.yml`) runs this against `apps/api` on every PR: every domain, mail included
(`CONTRACT_DOMAINS`), `CONTRACT_SEED=1`, nothing skipped, the real engine with `ALLOW_PRIVATE_IMAP_HOSTS=true` and
the lab's TLS policy (set by the bootstrap). PostgreSQL, Radicale and Mailpit are service containers; Dovecot
starts from `e2e/contract/ci/compose.yml` (the lab's config, without Toxiproxy). The report, the API log and
the Dovecot log are the `contract-report` artifact.

What a run does:

1. **Bootstrap.** Signs in as `contract-admin`, or registers it on a fresh backend. Allows the lab in
   the admin settings and widens the sign-in rate limit (100 attempts a minute: the run makes a few
   wrong attempts on purpose). Adds the lab mailbox **u5** as a mail account (once; later runs reuse
   it), delivers this run's messages to its INBOX over LMTP (`src/seed.ts`, through `@plimail/lab`: Dovecot runs
   Sieve and stamps the delivery time) and waits until the API lists them. Opens the WebSocket `/ws` with the session cookie.
2. **Without a session.** Every `auth: 'session'` route must answer 401 with `{ error }`, every
   CardDAV (`auth: 'basic'`) route 401 with its `WWW-Authenticate` challenge.
3. **Routes.** Every route of every `*Routes` export of `@plimail/contract`, in this order: all reads,
   then writes, then deletes, then `last` (logout). The request is checked against the route's
   `params`/`query`/`body` schemas, sent, and the answer must have a documented status (below 400
   unless the fixture expects another) whose schema accepts the body.
4. **WebSocket.** Every frame received during the run must match `WsServerEvent`.

Bodies as the schemas see them: JSON is parsed, any other body is a `Uint8Array`, an empty body is
`undefined`. The CardDAV routes (`davRoutes`) are the exception, as their contract says: text both
ways (`''` when empty), Basic auth with the admin's password, and their `responseHeaders` checked too.

Results: `pass`, `fail`, `skip` (the fixture says why) or `todo` (no fixture). A summary table per
domain is printed at the end, and written with every result to `CONTRACT_REPORT` when set.

| Variable                                          | Default                                      |                                                                       |
| ------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------- |
| `CONTRACT_BASE_URL`                               | `http://localhost:13000`                     | backend under test                                                    |
| `CONTRACT_TARGET`                                 | `legacy`                                     | `new`: also run the `legacySkip` cases (V1.1-empty routes)            |
| `CONTRACT_ADMIN_USER` / `CONTRACT_ADMIN_PASSWORD` | `contract-admin` / `contract-admin-password` |                                                                       |
| `CONTRACT_MAIL_USER` / `CONTRACT_MAIL_PASSWORD`   | `u5` / `test`                                | lab mailbox; u1 to u4 belong to `lab:seed` and the lab's tests        |
| `CONTRACT_MAIL_HOST`                              | `host.docker.internal`                       | the lab as the backend reaches it                                     |
| `CONTRACT_IMAP_PORT` / `CONTRACT_SMTP_PORT`       | `1143` / `1025`                              | idem                                                                  |
| `CONTRACT_SEED`                                   | `1`                                          | `0`: deliver nothing (cases that need the seeded messages fail)       |
| `CONTRACT_SEED_VIA` / `CONTRACT_LMTP_PORT`        | `lmtp` / `2424`                              | `append`: IMAP APPEND with fixed dates instead; the lab's LMTP port   |
| `CONTRACT_CALDAV_URL`                             | `http://radicale:5232/`                      | the CalDAV server as the backend reaches it (login: the mail address) |
| `CONTRACT_CALDAV_HOST_URL`                        | `http://localhost:15232/`                    | the same server as the tests reach it, to plant the run's calendar    |
| `CONTRACT_AUTH_PROBE`                             | `1`                                          | `0`: skip the "without a session" calls                               |
| `CONTRACT_SYNC_TIMEOUT_MS`                        | `90000`                                      | wait for the seeded messages                                          |
| `CONTRACT_REPORT`                                 |                                              | JSON report path                                                      |
| `CONTRACT_DOMAINS`                                |                                              | `auth,admin,...`: only these domains (all when unset)                 |
| `CONTRACT_SKIP`                                   |                                              | `id` or `id [case]`, comma separated: left out of the run             |

### Fixtures

A route runs with the cases of `contract/src/fixtures/<domain>.ts`, keyed by route id. A GET with no
path param and no required query param runs once as is (`[auto]`) when it has no fixture; any other
route without a fixture is `todo`.

```ts
export default defineFixtures({
  'mail.setStar': [
    {
      name: 'star',
      params: async (ctx) => ({ id: (await seeded(ctx, 'plain')).id }),
      body: { starred: true },
    },
  ],
  'mail.createFolder': {
    body: (ctx) => ({ accountId: ctx.account.id, name: `Contract-${ctx.runId}` }),
    after: (ctx, body) => {
      ctx.store.set('folder', (body as { path: string }).path);
    },
  },
  'contacts.gravatar': { skip: 'calls gravatar.com' },
});
```

- `params`, `query`, `body`, `form`, `raw` (`{ bytes, type }`, an upload sent as a bare file): values, or functions of the context (`ctx.http` signed in as the
  admin, `ctx.account`, `ctx.runId`, `ctx.store` to hand values to a later case).
- `expectStatus`: the exact status wanted, for error cases (`name` it: `'not found'`).
- `phase`: `read` / `write` / `destroy` / `last`, when the method's default (GET, DELETE, other) is wrong.
- `before` / `after`: set something up, remember an id, restore what the case changed.
- `anonymous: true` (no cookie) or `client: (ctx) => ...` (another session, see `secondSession` and
  `invitedUser` in `helpers.ts`).
- `invalidInput: true`: the request breaks the contract's input schema on purpose.
- `skip: 'why'`: never called (outside traffic).
- `newSkip: 'why'`: not called against the new backend (`CONTRACT_TARGET=new`): the old backend's
  answer, kept beside a `legacySkip` case that holds the V1 one (e.g. `oidc.linkConfirm`).
- `legacySkip: 'why'`: not called against the old backend (`CONTRACT_TARGET=legacy`, the default): the
  contract has the new backend's answer on purpose, as for every V1.1-empty route (`v1-1-empty.ts`).

### Coverage

`pnpm --filter @plimail/e2e-contract coverage` (also a unit test of `pnpm test`, so CI fails on a gap) computes
from the contract registry and the fixtures which (route, success | documented error status) pairs a case
exercises, on at least one of the two backends. A case counts for a status through its `expectStatus`
(none or below 400: the success); a `skip` case counts for nothing; 401 is left to the unauthenticated probe.
A pair that no case covers must be listed in `contract/src/coverage-allowlist.ts` with a reason (`*`, `<group>.*`
or a route id); `coverage-baseline.ts` holds the debt that is only not written yet, and a line there that
a fixture now covers fails the test: delete it. `scripts/baseline.ts` rewrites that file from the current gaps.

Two generated sets of cases (`fixtures/shared-errors.ts`) add the 400 for a malformed id and the 404 for an unknown
one to the routes of `ID_ERRORS`, and the 403 of a non-admin session to every `admin.*` route.

WebSocket: every event of `WsServerEvent` that V1 sends (all but `WsEventsNotSentInV1`) must be seen at least once
during the run. The check needs the real engine (the fake one pushes only `connected`), so it is off unless
`CONTRACT_WS_COVERAGE=1`; `wsExemptions` in the allowlist holds the events the lab cannot provoke (`exists_hint`, which
`apps/api` drops, and `rules_run_complete` until the rules engine is wired). The run provokes the rest: a `ping` for `pong`,
a flag changed by a second IMAP client then `mail.syncNow` for `flags_synced`, a wrong password on the second account for
`account_error`, a folder only that account's `reindex` discovers for `backfill_progress` and `backfill_complete`.

Helpers (`fixtures/helpers.ts`): `seeded(ctx, key)` finds a message of `src/seed.ts`; add a `spare-*`
key there for each case that moves or deletes a message. A new domain gets a file listed in
`fixtures/index.ts`. A fixture id that names no route fails the unit tests.

Things to know about the old backend: the totp routes allow 5 calls per user per 15 minutes (the
fixtures use a fresh invited user), and lock/unlock run on a second session so the main one stays
usable. Each run's second mail account (`accounts.create`) opens the lab mailbox u4, read only: the
old backend backs off per mailbox when connections drop, and reconnecting or deleting that account
must not slow the main one down.

## HAR journey (`har/`)

One browser journey on the real frontend, recorded as a HAR so that the old and the new backend can be
compared request by request. Chromium only (Playwright 1.65.1). Not run by CI: it needs the lab and a
backend. Its unit tests (the normalizer) do run in CI.

The journey: register the first user, turn on the authenticator app (TOTP), allow the lab in the admin
settings, sign out, sign in with a TOTP code generated from the secret (`otplib`), add the lab mail
account, read a message, reply, undo the send, send for real (checked in Mailpit), move to Archive,
delete, search, connect a CalDAV calendar and create an event. The recording keeps every `/api`
request and the frames of every `/ws` socket (added to the HAR as `_webSocketMessages`, which Playwright
does not record by itself).

```bash
pnpm lab:up                                              # Dovecot, Mailpit
cp e2e/legacy/.env.example e2e/legacy/.env
docker compose -f e2e/legacy/docker-compose.yml up -d --wait   # backend :13000 and Radicale :15232
pnpm --filter @plimail/e2e-har exec playwright install chromium   # once, ~/.cache/ms-playwright
pnpm --filter @plimail/e2e-har record                    # run + normalize -> har/recordings/legacy.har.json
docker compose -f e2e/legacy/docker-compose.yml down -v
```

Chromium also needs a few system libraries on a bare VM (`playwright install-deps chromium`, or the
`libatk`, `libgbm`, `libasound2`... packages).

Replay against another backend: `BASE_URL=http://localhost:3000 RECORDING_NAME=new pnpm --filter
@plimail/e2e-har record` writes `har/recordings/new.har.json`; then compare the two files with
`pnpm --filter @plimail/e2e-diff compare` (next section). A failing step still writes what was
recorded up to that point.

- **Fresh backend needed.** The journey registers its own user (the first one, so the admin) and opens
  the lab to it; on a backend that already has a user it stops at the first step.
- **The lab mailbox** (`LAB_USER`, lab #81) is `u6` when recording the old backend and `u7` for the
  replay of `pnpm diff:g2`: `u1` to `u3` belong to `lab:seed` and the engine's tests, `u4` and `u5` to
  the contract tests. The journey first empties the folders it uses (INBOX, Archive, Sent, Drafts, Trash,
  Junk; `LAB_RESET=0` keeps them), so both backends start from the same mailbox; UIDs still go on from
  the mailbox's history. It then appends its four messages to INBOX and replies to boss@lab.test through
  Mailpit, so use a lab you can throw away. `legacy.har.json` was recorded on `u6`, from a fresh Dovecot.
  The four messages carry fixed past INTERNALDATEs (1 to 4 January 2026, 10:00 UTC): the reply quotes
  the date and time of the message, so a date relative to now would change the recording every run.
- **TOTP quirks of the old backend**, handled by the journey: a code is refused if the same one was
  accepted already (it waits for the next 30 s step between enabling 2FA and signing in), and the
  pending sign-in must be saved before the code is sent (it pauses 1.5 s).
- **Recording again.** Start from a fresh Dovecot and a fresh backend each time (`down -v`, and recreate
  Dovecot): the mailbox history leaks into the UIDNEXT and MODSEQ values of the folder list. If the shared
  lab's Dovecot has no `u6` (it mounts the `lab/dovecot/users` of the worktree that started it), run a
  private one from the `lab/dovecot/users` of your worktree, with its own `COMPOSE_PROJECT_NAME` and a host
  port other than 1143. The backend is given that port, so it is what the recording holds (`imap_port`):

  ```bash
  # a private Dovecot: the lab's dovecot service, published on another host port (here 21143)
  COMPOSE_PROJECT_NAME=har LEGACY_HTTP_PORT=23000 LEGACY_CALDAV_PORT=25232 \
    docker compose -f e2e/legacy/docker-compose.yml up -d --wait
  BASE_URL=http://localhost:23000 LAB_IMAP_PORT=21143 LAB_BACKEND_IMAP_PORT=21143 \
    LAB_CALDAV_HOST_URL=http://localhost:25232/u6/lab/ pnpm --filter @plimail/e2e-har record
  ```

  Replaying on the lab's standard port 1143 then needs the port aliased, as a number as well as a string:
  add `1143=21143` to `G2_ALIASES`, next to the mailbox alias (`G2_ALIASES=u7=u6,1143=21143`). The
  recording stays true to what was sent: no port is rewritten in the artifact.
  Then format the recording as the repository does (`pnpm biome format --write e2e/har/recordings`).
  The old backend sometimes answers the first requests after the sign-up with 401 (its session is not
  stored yet): the journey stops there with a message; start a fresh backend and run again.
- **Reproducibility.** Two recordings made this way hold the same requests and answers, up to what is
  timing: the order of requests the page sends in parallel, and the counters that follow the pace of the
  first sync (`unread-counts` snapshots, a `snippet` not yet filled). Diff by route
  (`pnpm --filter @plimail/e2e-diff compare`), not line by line.
- **Normalizing** (`src/normalize.ts`, `pnpm --filter @plimail/e2e-har normalize [raw] [out]`) drops
  cookies and all headers but the content type, timings, dates, tokens and secrets (the password, the
  TOTP secret, PGP key blocks), the IMAP UIDVALIDITY, requests that were cut short and keep-alive pings,
  keeps JSON bodies and frames, and numbers ids by first appearance (`<uuid:3>`, also as an object key). It refuses to write a file that still matches a cookie or the password. The raw HAR
  (`har/recordings/raw/`, git-ignored) holds real session cookies: never commit it. Request order can
  differ a little between runs (parallel polling), so diff by route rather than by line.
- Settings: `BASE_URL`, `E2E_USERNAME`, `E2E_PASSWORD`, `LAB_USER`, `LAB_ADDRESS`, `LAB_IMAP_HOST`,
  `LAB_IMAP_PORT` (host side), `LAB_BACKEND_IMAP_HOST`, `LAB_BACKEND_IMAP_PORT`, `LAB_BACKEND_SMTP_HOST`,
  `LAB_BACKEND_SMTP_PORT` (backend side), `LAB_MAILPIT_URL`, `LAB_CALDAV_URL`, `LAB_CALDAV_HOST_URL`
  (see `har/src/config.ts`).

## Screen tour (`har/tests/screens.smoke.ts`, #25)

The HAR journey covers the main path only. The screen tour opens every screen and panel of the frontend
once, on any backend, and judges each one on its own: a screen **fails** on an `/api` answer of 500 or
more, an uncaught exception in the page, a visible error screen ("Plimail hit an error and stopped") or
error toast, or a step that could not be done (a button or a text that never showed up); it **warns** on
a 4xx or a `console.error`. Error answers the frontend gets on purpose (V1.1-empty writes, removed
features, no VAPID key, no contact photo) are listed in `EXPECTED` with the spec that says so, and
reported apart. A screen that fails does not stop the tour. Not run by CI: it needs the lab.

What it opens: sign in (or registers the first user on a fresh database); Settings, every tab and
sub-tab (accounts, signatures, rules and block list, server filters, out of office, categories,
protected messages, PGP, calendar accounts and calendars, appearance, behavior, notifications,
shortcuts, security with 2FA setup, a screen-lock PIN and a passkey added through a virtual authenticator, privacy, AI,
users and invitations, system e-mail, single sign-on, e-mail providers, backup, about); the profile; the
unified inbox (two lab mailboxes), an account's INBOX, a message with an attachment, the conversation
pane, download .eml, print, full headers; snooze, the Snoozed view and unsnooze; search with operators;
a draft saved, reopened and scheduled with Send later, the Scheduled view; a folder created, renamed and
deleted; the special folders; contacts (list, create, edit, groups); the calendar (connect CalDAV, day,
week, month and agenda views, create, edit and delete an event); the command palette; sign in with the
passkey; the lock screen, unlocked with the PIN.

```bash
pnpm lab:up                                   # only Mailpit is used (sending, the invitation)
COMPOSE_PROJECT_NAME=smoke docker compose -f e2e/har/smoke.compose.yml up -d --wait
# its own Dovecot on :21243 (this checkout's lab users), Radicale on :25332, PostgreSQL on :15535
docker compose -p smoke -f e2e/har/smoke.compose.yml exec -T postgres createdb -U plimail smoke
docker compose -p smoke -f e2e/har/smoke.compose.yml exec -T postgres psql -q -U plimail -d smoke \
  < packages/core/test/schema.sql
# the new backend on the host, serving the frontend of the old image:
cid=$(docker create ghcr.io/laupernoe/plimail:latest) && docker cp $cid:/app/public /tmp/plimail-public && docker rm $cid
DATABASE_URL=postgres://plimail:plimail@localhost:15535/smoke SESSION_SECRET=... ENCRYPTION_KEY=... \
  PORT=13300 APP_URL=http://localhost:13300 TRUST_PROXY_HOPS=0 ALLOW_PRIVATE_IMAP_HOSTS=true PLIMAIL_LAB_LOOPBACK_MAIL_HOSTS=1 \
  PLIMAIL_STATIC_DIR=/tmp/plimail-public pnpm --filter @plimail/api start
BASE_URL=http://localhost:13300 LAB_USER=u7 LAB_IMAP_PORT=21243 \
  LAB_BACKEND_IMAP_HOST=127.0.0.1 LAB_BACKEND_IMAP_PORT=21243 LAB_BACKEND_SMTP_HOST=127.0.0.1 \
  LAB_CALDAV_URL=http://localhost:25332/u7/lab/ LAB_CALDAV_HOST_URL=http://localhost:25332/u7/lab/ \
  SMOKE_OUT=/tmp/smoke pnpm --filter @plimail/e2e-har smoke
COMPOSE_PROJECT_NAME=smoke docker compose -f e2e/har/smoke.compose.yml down -v
```

- **Output** in `SMOKE_OUT` (default `e2e/har/test-results/smoke`): one screenshot per screen, the print
  window, and `report.md` (a table screen / status / cause) with `report.json`. The test fails when a
  screen fails.
- **Mailboxes.** `LAB_USER` holds the tour's messages: a thread of two, a message with an attachment, and
  a few plain ones; its folders are emptied first (`LAB_RESET=0` keeps them). A second mailbox
  (`SMOKE_SECOND_LAB_USER`, `u6`) is added only so that the unified inbox shows; it is only listed. Both
  are the tour's own on its private Dovecot; on the shared lab, pick mailboxes nothing else uses.
- **One mailbox per backend.** Dovecot caps connections per user and IP (`mail_max_userip_connections=10`)
  and the engine keeps about 8 connections per account, so two backends on the same mailbox make Dovecot
  refuse connections. Give each backend its own mailbox (`LAB_USER`, `SMOKE_SECOND_LAB_USER`) for the tour
  and for the old/new differential, and do not run them at the same time on one mailbox.
- **Sending** goes to the lab Mailpit: the invitation mail (to `smoke-invitee@lab.test`). The scheduled
  message is due the next morning and is never sent while the tour runs.
- **Re-runs.** On a backend that already has the tour's user, the tour signs in instead, and skips adding
  the accounts and the CalDAV calendar when they are there. A fresh database is still the reference run.
- `SMOKE_ONLY=<regex>` runs only the screens whose name matches (signing in and adding the accounts
  always run); `SMOKE_STEP_TIMEOUT_MS` (default 20000) bounds each wait.
- The legacy backend can be toured the same way (`BASE_URL=http://localhost:13000`, with the lab
  addresses as it sees them), to tell a frontend quirk from a regression.

## Old/new differential (`diff/`, G2)

G2 (`docs/PLAN.md`) asks for an old/new differential with no unexplained difference and a green
journey. `pnpm diff:g2` runs the three steps and writes its reports to `e2e/diff/out/` (`har.md`,
`contract.md`, and `g2.md` with both): exit 0 only when the journey is green and every difference is
explained.

1. **Replay** the journey against `NEW_BASE_URL` (a fresh new backend) into `har/recordings/new.har.json`.
2. **Compare** it with `har/recordings/legacy.har.json`.
3. **Contract differential**: every case of the contract run sent to the old backend (`LEGACY_BASE_URL`)
   and to the new one (`NEW_CONTRACT_BASE_URL`), one after the other, answers compared the same way.

```bash
pnpm lab:up
COMPOSE_PROJECT_NAME=g2 LEGACY_HTTP_PORT=13000 docker compose -f e2e/legacy/docker-compose.yml up -d --wait
# two new backends on fresh databases: the journey registers its own first user, the contract run
# registers contract-admin, and each needs to be the first one. Each backend creates the default
# `system_settings` rows (`registration_open` and co) itself at startup, so no dump of an old backend is needed.
NEW_BASE_URL=http://localhost:13101 NEW_CONTRACT_BASE_URL=http://localhost:13102 \
  LAB_BACKEND_IMAP_HOST=127.0.0.1 LAB_BACKEND_SMTP_HOST=127.0.0.1 \
  LAB_CALDAV_URL=http://localhost:15232/u7/lab/ LAB_CALDAV_HOST_URL=http://localhost:15232/u7/lab/ \
  G2_ALIASES=u7=u3,127.0.0.1=host.docker.internal,localhost:15232=radicale:5232 \
  CONTRACT_NEW_SEED=1 CONTRACT_NEW_MAIL_HOST=127.0.0.1 CONTRACT_NEW_CALDAV_URL=http://localhost:15232/ pnpm diff:g2
```

How two answers are compared (`diff/src`):

- **Pairing.** A HAR is paired by route, not by line: the key is the method, the contract path
  (`GET /api/mail/messages/:id/body`, from `@plimail/contract`) and the names of the query parameters;
  the n-th call of a key on one side meets the n-th on the other. Calls left over are `missing-call`
  (old only) or `extra-call` (new only). The contract differential pairs by case.
- **Answers.** A different status is reported alone. Otherwise: content type, then the response body,
  the request body and the query values, structurally: `missing-key`, `extra-key`, `null-vs-absent`,
  `type`, `length` (array elements are compared by index, under `path[]`) and `value`. An array of
  objects that all carry a Message-ID (`message_id`, `messageId`) is paired by it instead: fields are
  compared message by message, `missing-item` / `extra-item` are the messages one side lacks (copies
  of one Message-ID, as the two contract runs append the same seed to u5, pair in order of appearance), and
  `order` means two common messages come in another order and their dates differ (a permutation of
  messages with equal dates is not a difference). Volatile
  values are already placeholders (the normalizer); `<uuid:3>` and `<uuid:7>` compare equal, as the two
  sides number them separately.
- **WebSocket frames** by direction and type (`WS receive sync_complete`), never one by one: a type
  only one side received is a missing or extra call; for the others, the keys and JSON types seen over
  all frames of that type. Counts and values are not compared (they follow timing).
- **Aliases** rewrite whole words of the new side that differ on purpose: the lab mailbox of the
  replay (by default `<LAB_USER>=<the recording's mailbox>`, read from `legacy.har.json`), a host seen
  from Docker or from the host. They apply to strings only. The contract differential aliases both run
  ids on both sides (the two runs share u5 and Radicale) and `CONTRACT_NEW_MAIL_HOST` /
  `CONTRACT_NEW_CALDAV_URL`.

**Explained differences** (`diff/explained.ts`): one commented rule per known and wanted difference
(V1.1-empty routes, `pgp` null in V1, a 400 where the old backend answered 500...), matched
on the route (key, contract id or case title), the path (`*` one segment, `**` any), the kind and the
values. The report lists unexplained differences first, then the explained ones by reason, then the
rules that matched nothing (remove them once the gate is green).

| Variable                | Default                  |                                                                  |
| ----------------------- | ------------------------ | ---------------------------------------------------------------- |
| `NEW_BASE_URL`          |                          | new backend for the replay; must be fresh                        |
| `NEW_CONTRACT_BASE_URL` | `NEW_BASE_URL`           | new backend for the contract differential                        |
| `LEGACY_BASE_URL`       | `http://localhost:13000` | old backend for the contract differential                        |
| `G2_STEPS`              | `replay,har,contract`    | a subset, e.g. `har` to compare an existing `new.har.json` again |
| `LAB_USER`              | `u7`                     | lab mailbox of the replay                                        |
| `G2_ALIASES`            | `<LAB_USER>=<recorded>`  | `from=to,...`, rewritten in the new recording before comparing   |
| `G2_OUT`                | `e2e/diff/out`           | reports                                                          |

The journey's `LAB_*` settings and the contract run's `CONTRACT_*` settings apply. For the contract
step alone: `CONTRACT_NEW_BASE_URL=... pnpm --filter @plimail/e2e-contract test:diff`, with
`CONTRACT_DIFF_REPORT` for the Markdown report, `CONTRACT_NEW_SEED`, `CONTRACT_NEW_MAIL_HOST`,
`CONTRACT_NEW_CALDAV_URL` when the new backend differs from the old one there, and `CONTRACT_DOMAINS`
(`auth,admin,...`, also honoured by `pnpm test:contract`) to run some domains only. `legacySkip` and
`newSkip` cases go to both backends; the V1.1-empty routes the old backend would serve by reaching the
internet (`LEGACY_OUTBOUND` in `contract/src/differential.ts`) go to the new one only and are listed as
not compared. Two recordings at hand: `pnpm --filter @plimail/e2e-diff compare <old.har.json>
<new.har.json> [--out report.md] [--alias u5=u3]`.

`scripts/shadow-compare.ts` (G3) is the database side of the same question on real accounts: it
compares UID sets and flags of two databases that share account ids, which the throwaway G2 stacks do
not (each backend creates its own accounts), so G2 does not run it.

## Render differential (`diff/src/render.ts`, #25)

`pnpm diff:render` checks what the reader sees: the same corpus goes to two lab mailboxes, the old
backend reads one and the new backend the other, and both are read through the API, then compared
message by message (paired by Message-ID) and field by field. Exit 0 when every difference is
explained, 1 when one is not or a message was not listed, 2 when it could not run.

```bash
pnpm lab:up
COMPOSE_PROJECT_NAME=render LEGACY_HTTP_PORT=13000 docker compose -f e2e/legacy/docker-compose.yml up -d --wait
# the new backend on the host, on a fresh database at the current schema, with ALLOW_PRIVATE_IMAP_HOSTS=true
RENDER_NEW_URL=http://localhost:13101 pnpm diff:render
```

- **Corpus** (`src/render/corpus.ts`): every `.eml` of `lab/fixtures`, a 5 MB attachment, and the hard
  cases, built in code with fixed bytes: ISO-2022-JP, KOI8-R, GBK labelled gb2312, Shift_JIS, Big5,
  EUC-KR, ISO-8859-2 in QP, raw 8-bit without a charset or a Content-Type, a mislabelled us-ascii part,
  an unknown charset, a charset only in `<meta>`, raw UTF-8 headers, BOM and NUL, broken encoded
  words, hostile HTML, a newsletter with tracking pixels, dark mode and light-only CSS, cid images
  (case, percent-encoding, missing, SVG, Content-Location, unreferenced, 300 KiB), attachment names
  (RFC 2231, none), message/rfc822, Sender, S/MIME and PGP (signed, encrypted, inline), 2 MB of HTML,
  and odd dates.
- **Run.** Empties INBOX of both mailboxes and appends the corpus (`RENDER_SEED=0` skips that), signs
  in (or registers the first user), opens the lab in the admin settings, adds the mailbox, waits until
  every Message-ID is listed, then reads, for each message: its list row, `mail.getBody` (images
  blocked, then `remoteImages=1`), `mail.getMessage`, and the list row again (opening may rewrite the
  snippet). Use fresh backends: rows of an earlier run share the Message-IDs.
- **Comparison.** The HTML is compared by what the reader gets (`src/render/html.ts`): visible text,
  element counts, attribute names, links, images (proxy URLs decoded, `data:` URIs as type, size and
  hash), CSS `url()`s and anything that could run. Texts are compared without line-end or trailing
  blank noise; UUIDs become `<uuid>`, ISO dates one form, the account fields (`id`, `account_*`) are
  dropped, and the new side's mailbox name is aliased to the old one's.
- **Allowlist.** `renderExplained` in `diff/explained.ts`, plus the G2 rules (V1.1 `pgp`).
- **Output** in `RENDER_OUT` (`e2e/diff/out/render`): `render.md`, and `legacy.json` / `new.json` with
  every raw answer, to look at the HTML itself.

| Variable                                              | Default                                  |                                                               |
| ----------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------- |
| `RENDER_LEGACY_URL`                                   | `http://localhost:13000`                 | old backend                                                   |
| `RENDER_NEW_URL`                                      |                                          | new backend (required)                                        |
| `RENDER_LEGACY_MAILBOX` / `RENDER_NEW_MAILBOX`        | `u6` / `u7`                              | lab mailboxes (#81), password `RENDER_MAIL_PASSWORD` (`test`) |
| `RENDER_IMAP_HOST` / `RENDER_IMAP_PORT`               | `127.0.0.1` / `1143`                     | Dovecot as this script reaches it (seeding)                   |
| `RENDER_LEGACY_MAIL_HOST` / `RENDER_LEGACY_IMAP_PORT` | `host.docker.internal` / `1143`          | Dovecot as the old backend reaches it                         |
| `RENDER_NEW_MAIL_HOST` / `RENDER_NEW_IMAP_PORT`       | `127.0.0.1` / `1143`                     | Dovecot as the new backend reaches it                         |
| `RENDER_ADMIN_USER` / `RENDER_ADMIN_PASSWORD`         | `render-admin` / `render-admin-password` |                                                               |
| `RENDER_SEED`                                         | `1`                                      | `0`: do not touch the mailboxes                               |
| `RENDER_SYNC_TIMEOUT_MS`                              | `180000`                                 | wait for every Message-ID to be listed                        |
| `RENDER_OUT`                                          | `e2e/diff/out/render`                    | reports                                                       |

## In-place cutover (`cutover/`, G4)

`docs/PLAN.md` promises the new backend runs on the **current** PostgreSQL schema with no data migration, and
opens what the old one encrypted with the current `ENCRYPTION_KEY`. `cutover-check` proves it end to end on one
database: the old backend writes real data through its API, stops, the new backend starts on the same
database with the same key and must read all of it; then the new one writes, stops, and the old one starts
again and must read that (the rollback of G4).

```bash
pnpm lab:up                                     # only Mailpit is used (SMTP 1025, API 8025); never emptied
pnpm --filter @plimail/e2e-cutover cutover-check
# the new backend on the real engine: another checkout's apps/api
CUTOVER_NEW_API_DIR=/path/to/checkout/apps/api pnpm --filter @plimail/e2e-cutover cutover-check
```

- **Stack.** `e2e/legacy/docker-compose.yml` (published image, nothing built) with `cutover/compose.yml` on
  top: PostgreSQL published on `127.0.0.1:35433`, a private Dovecot (the lab's image and config, mounting
  this checkout's `lab/dovecot/users`, host port 31143) and Radicale. Project `rox-cutover` by default
  (`COMPOSE_PROJECT_NAME`). The old backend is stopped and started with `docker compose stop|start plimail`:
  PostgreSQL keeps its data meanwhile. The new backend runs on the host (`node src/main.ts` in
  `CUTOVER_NEW_API_DIR`, port 33100, `ALLOW_PRIVATE_IMAP_HOSTS=true`, a `HEALTH_TOKEN` of 32 characters or
  more, as it requires), its log in `cutover/out/new-api.log`. Both store the same server addresses: the
  private Dovecot and Radicale at their container's address on the stack's network (internal ports 143 and
  5232), which the old backend's container and the host both reach, while the published ports stay on
  127.0.0.1; SMTP is the lab's Mailpit at the Docker bridge gateway (`172.17.0.1`). A fresh `ENCRYPTION_KEY`
  and `SESSION_SECRET` per run, given to both.
  `down -v` at the end (`CUTOVER_KEEP=1` leaves the stack up); `e2e/legacy/.env` is created from the
  example when missing and removed again.
- **Step 1, the old backend writes** (`src/write.ts`): admin registration, admin settings (lab access, rate
  limits, `mfa_device_trust`, `custom_css`), system email (encrypted password), a second user through an
  invite (password changed, recovery email), a pending invite, preferences and the image whitelist, the
  profile, the lab mail account u7 (encrypted password), an alias, two library signatures with an uploaded
  image, an assignment, a rule and a block list entry, contacts through the API and through CardDAV, a
  CalDAV account (encrypted password) and an event, messages read, starred and snoozed, a draft, a send
  scheduled three days ahead (sealed payload), then TOTP for the admin and a trusted device (`mf_td`).
- **Preflight**, before the old backend stops, as `deploy/cutover` does: the new backend's `--check-config`
  must accept the environment it is about to start with (exit 0, `config ok`), and refuse the same one with a
  short `HEALTH_TOKEN` and `SESSION_SECRET` without printing their values. `DATABASE_URL` points at a closed
  port there, so a backend without the flag fails instead of migrating the shared database.
- **Step 2.** Stops the old backend, snapshots the schema (columns, indexes, extensions, the public schema's
  own functions, constraints) and `system_settings`, starts the new backend, snapshots again: its startup
  may only add (tables, columns, indexes, extensions, functions, constraints, default settings) and must not
  change a setting. The one column change allowed is `messages.is_deleted` becoming `NOT NULL DEFAULT false`
  (#110). The report gives the new backend's startup time (migrations included) and the old backend's
  restart time on the migrated database.
- **Step 3, the new backend reads** (`src/read.ts`): sign-in with the same password and an otplib TOTP code,
  the trusted device skips the second factor, the second user, preferences, settings, system email (SMTP
  test, and a password reset mail that reaches Mailpit through it), the old invite link validates and
  registers, the account (reconnect, then a message appended now must be listed: only a live IMAP login can
  bring it), alias, signatures and the image bytes, rules, contacts (API, and CardDAV with the web
  password; refused with 403 to a TOTP user, as before), the CalDAV account syncs, the draft, read, star
  and snooze states, and the scheduled send: listed, opened, then "send now" and its content checked in
  Mailpit. The old backend's sessions lived in Redis: they are not reused, which is expected.
- **Step 4, rollback** (`src/reverse.ts`, `CUTOVER_REVERSE=0` skips it): the new backend changes the second
  user's password, recovery email (confirmed through the link it mails, when it asks for one), adds TOTP and a trusted device, changes preferences, settings and the
  system email, makes an invite, a signature, a contact, a CardDAV card, a rule, a block list entry, saves
  the account and CalDAV passwords again and schedules a send; it leaves its `sessions` rows and the
  invitation markers of #105 (`mail_invites` with `ical = ''`; one is written as the recorder does when
  the engine did not make one). The old backend then reads all of it, sends the scheduled message now and
  lists invitations.
- **Step 5, roll forward again** (`src/rollforward.ts`, with step 4): the G4 runbook's `TRUNCATE sessions;`
  before the new backend starts again after a rollback. The new backend starts once without it: the session
  user2 had on it before the rollback is still accepted although the old backend reset the password (the old
  backend keeps its sessions in Redis and never ends these; `expected`, it is why the step exists). Then the
  new backend stops, `TRUNCATE sessions` runs, and it starts again: the sessions of user2 and the admin from
  before the rollback answer 401, user2 signs in with the reset password and TOTP, the admin signs in again.
- **Report.** Every check is `pass`, `fail` or `expected`, written to `cutover/out/report.md` (`CUTOVER_REPORT`);
  exit 1 on any failure. `cutover/out/world.json` holds what step 1 wrote (throwaway secrets).

| Variable                                    | Default                     |                                                |
| ------------------------------------------- | --------------------------- | ---------------------------------------------- |
| `CUTOVER_NEW_API_DIR`                       | this checkout's `apps/api`  | the new backend to run (another worktree's)    |
| `COMPOSE_PROJECT_NAME`                      | `rox-cutover`               | the private stack                              |
| `LEGACY_HTTP_PORT` / `CUTOVER_NEW_PORT`     | `33000` / `33100`           | old and new backend                            |
| `CUTOVER_PG_PORT` / `CUTOVER_IMAP_PORT`     | `35433` / `31143`           | PostgreSQL and Dovecot on the host             |
| `LEGACY_CALDAV_PORT`                        | `35232`                     | Radicale                                       |
| `CUTOVER_MAIL_HOST`                         | the Docker bridge gateway   | SMTP host both backends store                  |
| `CUTOVER_SMTP_PORT` / `CUTOVER_MAILPIT_API` | `1025` / `127.0.0.1:8025`   | the lab's Mailpit                              |
| `CUTOVER_MAIL_USER`                         | `u7`                        | lab mailbox (password `CUTOVER_MAIL_PASSWORD`) |
| `CUTOVER_REVERSE` / `CUTOVER_KEEP`          | `1` / `0`                   | run steps 4 and 5 / leave the stack up         |
| `CUTOVER_REPORT`                            | `e2e/cutover/out/report.md` |                                                |
