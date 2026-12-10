# Configuration and operations reference

Every environment variable the new backend reads, taken from the code (`apps/api`, `packages/*`, `deploy/`,
`e2e/`, `lab/`, `scripts/`). Variables are read once at start-up unless the table says "every call".

Conventions used below:

- "Empty" means set to an empty string. Where a table says "treated as unset", `FOO=` in a compose file
  behaves like no `FOO` at all.
- "Sensitive" means the value is a secret or gives access to one: keep it out of logs, tickets and images.
- "Reader" is the code that reads the variable.
- Switches are not read the same way everywhere; see [Boolean switches](#boolean-switches).

## Contents

1. [Quick start](#quick-start)
2. [Database and encryption](#database-and-encryption)
3. [HTTP, proxy and URLs](#http-proxy-and-urls)
4. [Sessions and cookies](#sessions-and-cookies)
5. [Shadow run safeguards](#shadow-run-safeguards)
6. [Outbound network](#outbound-network)
7. [IMAP engine](#imap-engine)
8. [OAuth accounts](#oauth-accounts)
9. [Web Push](#web-push)
10. [AI assistant](#ai-assistant)
11. [Logs](#logs)
12. [System information and update check](#system-information-and-update-check)
13. [Tests, lab and tooling](#tests-lab-and-tooling)
14. [Boolean switches](#boolean-switches)
15. [Differences from the old backend](#differences-from-the-old-backend)

## Quick start

Four values are required, everything else has a default:

```
SESSION_SECRET=<openssl rand -hex 32>
ENCRYPTION_KEY=<64 hex characters, the old backend's key if you migrate>
DB_PASSWORD=<password>            # or DATABASE_URL
APP_URL=https://mail.example.com  # required when NODE_ENV=production
```

The backend refuses to start (exit code 1, message on stderr, values never printed) when a variable of the
database, secret or port group is invalid. The container image sets `NODE_ENV=production` and `PORT=3000`.

### Checking a configuration without starting

```bash
node dist/server.mjs --check-config               # in the image: docker compose run --rm --no-deps -T plimail node dist/server.mjs --check-config
PLIMAIL_CHECK_CONFIG=1 node dist/server.mjs        # same, for a runner that can only set the environment
node dist/server.mjs --check-config=cutover       # stricter, before the switch to production
PLIMAIL_CHECK_CONFIG=cutover node dist/server.mjs # same
node dist/server.mjs --check-config=shadow        # before a shadow run: every guard must be on
PLIMAIL_CHECK_CONFIG=shadow node dist/server.mjs  # same
node dist/server.mjs --check-config=schema        # the start checks, then the database schema level (opens the database)
PLIMAIL_CHECK_CONFIG=schema node dist/server.mjs  # same
```

It runs every configuration check of a normal start and stops before the database: it opens no database
connection, makes no network request and does not start the mail engine, so it needs no Postgres and works
with `network_mode: none`. It prints `config ok` as the last line on stdout and exits 0, or prints
`Invalid configuration:` followed by one `  - <problem>` line per problem on stderr and exits 1. Values are
never printed, only variable names and rules. `PLIMAIL_CHECK_CONFIG` is on for `1` or `true`, and selects the
cutover mode for `cutover` and the shadow mode for `shadow`. An unknown `--check-config=<mode>` exits 1 and never starts the server.

Two things are valid for a start but wrong for production, and the check reports them:

- a shadow guard left on (`IMAP_READ_ONLY`, `SMTP_DISABLED`, `CALDAV_READ_ONLY`, `PUSH_DISABLED`,
  `OAUTH_REFRESH_DISABLED`, `SIEVE_READ_ONLY`, `CARDDAV_READ_ONLY`, with the rule of the guards: any value but
  empty, `0` or `false`), reported with its boot line (`shadowGuardLines`) or by name when it has none;
- `HEALTH_TOKEN` unset or blank.

Plain `--check-config` prints each as a `warning: <problem>` line on stderr and still exits 0 with `config ok`.
`--check-config=cutover` fails on them: `Not ready for the cutover:` followed by one `  - <problem>` line each
on stderr, exit 1, after the `Invalid configuration:` block when there is one (one run lists everything).
`deploy/cutover` and the G4 check-list of [GATES.md](GATES.md#g4-cutover-runbook) use the cutover mode.

`--check-config=shadow` is the reverse, for a shadow run (G3, `deploy/shadow`): it fails unless all seven guards
are on (`Not ready for a shadow run:` followed by one `  - <GUARD> is off` line each, exit 1), and does not
warn about them. `apps/api/src/shadowCompose.test.ts` checks that `deploy/shadow/compose.yml` sets all seven.

`--check-config=schema` is the only mode that opens the database (read only, it applies nothing). It uses its
own connection with `default_transaction_read_only=on` and reads inside a `READ ONLY` transaction, so Postgres
itself refuses any write; a database that does not answer fails after 10 s (`the database could not be read:
... connection timeout`, exit 1). After the checks of plain `--check-config`, it checks what a start would refuse: tables without `users`, or a database of
the old backend whose `schema_migrations` lacks one of `apps/api/src/oldMigrations.ts` (named on stderr, exit 1:
upgrade the old backend and start it once first). Migrations it does not know are `warning:` lines. It also
refuses a sequence behind the rows it numbers (`N sequence(s) behind the rows they number: ...`, exit 1), which a
data copy without the sequence values leaves (owned ids, and the free-standing `folder_status_revision` against
`folders.server_count_revision`/`status_attempt_revision`): run `apps/api/scripts/resync-sequences.sql` with psql, then
check again. It prints
`schema ok` as the last line on stdout and exits 0.

It also prints `warning: <NAME> is not read by plimail` on stderr for an unknown `PLIMAIL_*` variable, and adds
`, did you mean <KNOWN>?` for a name within two edits of a known variable (`SMTP_DISABELD`). Warnings never
change the exit code or the `config ok` line. The known names are `KNOWN_ENV` in `apps/api/src/knownEnv.ts`;
`PLIMAIL_TEST_*`, `PLIMAIL_SOAK_*`, `PLIMAIL_TAG` and `PLIMAIL_DIR` (tests and tooling) are never flagged. A test
(`apps/api/src/envExample.test.ts`) fails when the code reads a variable that is missing from `KNOWN_ENV`, this
file, `.env.example` or [self-hosting.md](self-hosting.md#environment-variables), and when `KNOWN_ENV` or a
server table of this file lists a variable the code no longer reads.

What it checks is exactly what a start refuses, from one function (`readBootConfig`,
`apps/api/src/bootConfig.ts`) that `main.ts` calls first: the database, secret, port and log variables
(`parseConfig` of `packages/core`), `TRUST_PROXY_HOPS`, `APP_URL` when `NODE_ENV=production`, and
`HEALTH_TOKEN` (32 characters or more), and the push relay (`PUSH_RELAY_URL` https, both relay variables or
none, `PUSH_RELAY_TOKEN` 32 characters or more) when the VAPID pair is set, as the start does. It also reads the
OAuth client variables and the shadow guards the same way a start does; those have no invalid value today (half a
VAPID pair or a blank OAuth variable counts as unset, a guard fails closed). A rule added to the start belongs in that function, so
the check follows. It does not check what needs the database or the network: migrations, the OAuth clients
saved on the Settings page, the system email.

## Database and encryption

Read by `loadConfig` in `packages/core/src/config.ts`, called from `apps/api/src/main.ts`. All errors are
collected and reported together; an invalid value is a fatal start-up error, never a silent fallback.

| Variable                  | Role                                                                                              | Default    | Accepted values                                                   | Sensitive                |
| ------------------------- | ------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------- | ------------------------ |
| `DATABASE_URL`            | Full PostgreSQL connection URL. Wins over the `DB_*` variables.                                   | none       | non-empty string                                                  | yes (holds the password) |
| `DB_HOST`                 | PostgreSQL host, used when `DATABASE_URL` is unset.                                               | `postgres` | non-empty string                                                  | no                       |
| `DB_PORT`                 | PostgreSQL port.                                                                                  | `5432`     | integer 1 to 65535                                                | no                       |
| `DB_USER`                 | PostgreSQL user.                                                                                  | `mailflow` | non-empty string                                                  | no                       |
| `DB_PASSWORD`             | PostgreSQL password. Required when `DATABASE_URL` is unset.                                       | none       | non-empty string                                                  | yes                      |
| `DB_NAME`                 | PostgreSQL database.                                                                              | `mailflow` | non-empty string                                                  | no                       |
| `PG_POOL_MAX`             | Connections of the PostgreSQL pool.                                                               | `10`       | integer 1 to 1000                                                 | no                       |
| `PG_STATEMENT_TIMEOUT_MS` | Longest a query may run (ms); `0` for no limit. Migrations and the search index build are exempt. | `30000`    | integer 0 to 86400000                                             | no                       |
| `SESSION_SECRET`          | Signs session cookies. Required.                                                                  | none       | at least 32 characters                                            | yes                      |
| `ENCRYPTION_KEY`          | AES-256-GCM key for stored mail passwords, OAuth tokens, SMTP settings. Required.                 | none       | exactly 64 hexadecimal characters (either case, stored lowercase) | yes                      |

A request waits at most 10 seconds for a free pool connection, then fails instead of queueing without bound.

Reader of all of the above: `packages/core` (`parseConfig`). `ENCRYPTION_KEY` and `SESSION_SECRET` are then
passed to `apps/api`, `packages/smtp` and the mail engine.

Notes:

- The database defaults are those of the old backend, so a compose file written for it keeps working.
- When the URL is built from `DB_*`, user, password and name are percent-encoded.
- Migrations run at every start (`applyMigrations`), after every configuration check; a failure is fatal.
- **`ENCRYPTION_KEY` compatibility.** The format is the old backend's: the key is 64 hex characters and
  values are stored as `enc:v1:<iv>:<tag>:<ciphertext>` (AES-256-GCM, per-purpose keys derived with HKDF-SHA256
  and the `mailflow:<purpose>` info string, kept on purpose). Use the same key as the old backend and
  every stored account password and token stays readable. Values without the `enc:v1:` prefix are legacy
  plaintext and are returned unchanged. If the key is lost or changed, accounts must be signed in again.
- `SESSION_SECRET` may differ from the old one: the only effect is that existing sessions are dropped.

## HTTP, proxy and URLs

Read by `apiConfigFromEnv` (`apps/api/src/config.ts`) and `main.ts`.

| Variable             | Role                                                                                                                                                                                      | Default                                  | Accepted values and handling of invalid values                                                                                         | Reader                                       | Sensitive |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | --------- |
| `PORT`               | HTTP listen port.                                                                                                                                                                         | `3000`                                   | integer 1 to 65535; invalid is fatal at start                                                                                          | `packages/core`                              | no        |
| `APP_URL`            | Public URL people open, no trailing slash. The WebSocket accepts browsers from this origin only. Also the default CORS origin, the default VAPID subject and the fallback SMTP EHLO name. | none                                     | any URL; not validated here. Empty is treated as unset. **Required when `NODE_ENV=production`**: the process exits at start without it | `apps/api`, `packages/push`, `packages/smtp` | no        |
| `FRONTEND_URL`       | Origin allowed by CORS when the frontend is served elsewhere (development).                                                                                                               | `APP_URL`, else `http://localhost:5173`  | any URL; empty is treated as unset                                                                                                     | `apps/api`                                   | no        |
| `TRUST_PROXY_HOPS`   | Number of reverse proxies in front of the API, used for the client address and to decide whether the request is HTTPS (`Secure` cookie flag, CSP).                                        | `1`                                      | whole number, `0` for none. Unset or empty means 1. Anything else (`true`, `-1`, `1.5`, `loopback`) is refused and the process exits   | `apps/api`                                   | no        |
| `TRUST_PROXY_FROM`   | Addresses or ranges the proxies connect from: `X-Forwarded-For` is read only on a connection from one of them, anyone else is counted by their socket address.                            | any address                              | comma-separated IP addresses or CIDR ranges; anything else is refused and the process exits                                            | `apps/api`                                   | no        |
| `NODE_ENV`           | Only the value `production` matters: it makes `APP_URL` mandatory.                                                                                                                        | unset (set to `production` in the image) | any string; anything but `production` is development                                                                                   | `apps/api`                                   | no        |
| `PLIMAIL_STATIC_DIR` | Directory with the built frontend, relative to the working directory. Unknown paths fall back to its `index.html`.                                                                        | `public`                                 | any path; empty is treated as unset; a missing directory means the SPA routes answer 404                                               | `apps/api/src/static.ts`                     | no        |

Notes:

- With `TRUST_PROXY_HOPS=1` (default) only your proxy may reach the port: otherwise a client can forge its
  address and the `Secure` decision. Use `0` when browsers connect directly. When the port stays open to
  the LAN, `TRUST_PROXY_FROM` names the proxy, and only its connections have their `X-Forwarded-For` read.
- The old backend also served HTTPS on a second port (`TLS_PORT`, `TLS_CERT_DIR`). The new backend serves
  plain HTTP only; terminate TLS in a reverse proxy.

## Sessions and cookies

There is no variable for sessions beyond `SESSION_SECRET` (above), `APP_URL`, `NODE_ENV` and
`TRUST_PROXY_HOPS`. The fixed behaviour (`apps/api/src/session.ts`):

- Cookie name `connect.sid`, value signed with `SESSION_SECRET`, as in the old backend.
- Sessions are stored in PostgreSQL and expire after 7 days without use; expired rows are pruned every 15
  minutes.
- The `Secure` flag follows the request: set when the proxy says the browser used HTTPS (see
  `TRUST_PROXY_HOPS`).

### Device tokens of the native apps

Read by `deviceLifetimesFromEnv` (`apps/api/src/auth/deviceTokens.ts`); behaviour in
`specs/api/auth.md#device-tokens`. Absolute lifetimes, never extended by use; the admin ones apply while the
user is an admin.

| Variable                      | Role                                                                                                           | Default | Accepted values and handling of invalid values                                                                  | Sensitive |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------- | --------- |
| `DEVICE_TOKEN_TTL_DAYS`       | How long one device token is accepted after it was issued; the app refreshes it before (`auth.deviceRefresh`). | `90`    | whole days, 1 to 3650; unset or blank is the default; **anything else stops the start** (also `--check-config`) | no        |
| `DEVICE_TOKEN_TTL_ADMIN_DAYS` | The same for an admin.                                                                                         | `30`    | as above; a value above `DEVICE_TOKEN_TTL_DAYS` is lowered to it                                                | no        |
| `DEVICE_MAX_AGE_DAYS`         | How long after its sign-in a device may go on, refreshes included; then the app signs in again.                | `365`   | as above                                                                                                        | no        |
| `DEVICE_MAX_AGE_ADMIN_DAYS`   | The same for an admin.                                                                                         | `90`    | as above; a value above `DEVICE_MAX_AGE_DAYS` is lowered to it                                                  | no        |

## Shadow run safeguards

The shadow run (`deploy/shadow/`) starts the new backend on a copy of production data and real IMAP accounts
without allowing it to change anything. Each safeguard is independent; set all of them (`PUSH_DISABLED` and `SIEVE_READ_ONLY` are implied by `IMAP_READ_ONLY`, set them anyway).

| Variable                 | Role                                                                                                                                                                                                                                                                                                                                                                          | Default | Accepted values                                                                                                             | Reader                                                                | Sensitive |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------- |
| `SMTP_DISABLED`          | Refuses every send and opens no SMTP connection. Fails closed.                                                                                                                                                                                                                                                                                                                | off     | empty, `0` or `false` (any case, trimmed): off. **Any other value: on** (`1`, `true`, `yes`, `on`, `x`). Read at every call | `packages/smtp` (`smtpDisabled`), `apps/api` (`main.ts`, auth mailer) | no        |
| `CALDAV_READ_ONLY`       | No CalDAV write verb (PUT, DELETE, MOVE, MKCALENDAR, PROPPATCH, POST...) leaves for a calendar server; reads pass. Writes answer 503 `caldav_read_only`. Fails closed.                                                                                                                                                                                                        | off     | same rule as `SMTP_DISABLED`. Read at every call                                                                            | `packages/calendar` (`caldavReadOnly`)                                | no        |
| `CARDDAV_READ_ONLY`      | No CardDAV write verb (PUT, DELETE, MKCOL, PROPPATCH, POST...) leaves for a remote address book server; reads and sync pass. Writes of `/api/address-books` answer 503 `carddav_read_only`, nothing written locally. Fails closed.                                                                                                                                            | off     | same rule as `SMTP_DISABLED`. Read at every call                                                                            | `apps/api` (`addressBooks/readOnly.ts`, `bootGuards.ts`)              | no        |
| `IMAP_READ_ONLY`         | Mail engine only: refuses every IMAP command that would change a mailbox (allowlist of reads, mailboxes opened with EXAMINE), pauses the pending-write queues, leaves due snoozed messages where they are and only evaluates and logs rules; logs a warning at start. Does not guard SMTP, CalDAV or OAuth refresh (own switches), but also turns Web Push off. Fails closed. | off     | same rule as `SMTP_DISABLED`. Read once, when the engine is created                                                         | `packages/imap` (`createMailEngine`), `apps/api` (snooze waker)       | no        |
| `OAUTH_REFRESH_DISABLED` | No OAuth token is refreshed: Google and Microsoft are never contacted. OAuth accounts use their stored access token while it is valid, then fail with a transient error (no `sync_error` written). Fails closed.                                                                                                                                                              | off     | same rule as `SMTP_DISABLED`. Read at every call                                                                            | `apps/api` (`oauth/tokens.ts`, `bootGuards.ts`)                       | no        |
| `PUSH_DISABLED`          | Sends no Web Push to any browser (a push is an external write). Also on while `IMAP_READ_ONLY` is on (same rule). Fails closed.                                                                                                                                                                                                                                               | off     | same rule as `SMTP_DISABLED`. Read at every event                                                                           | `apps/api` (`push/guard.ts`)                                          | no        |
| `SIEVE_READ_ONLY`        | No ManageSieve command that changes a server (PUTSCRIPT, SETACTIVE) is sent; reads and CHECKSCRIPT pass. Writes answer 503 `sieve_read_only`. Also on with `IMAP_READ_ONLY`. Fails closed.                                                                                                                                                                                    | off     | same rule as `SMTP_DISABLED`. Read at every call                                                                            | `apps/api` (`sieve/readOnly.ts`)                                      | no        |

Notes:

- Every safeguard fails closed: any value but empty, `0` or `false` turns it on; `deploy/shadow/start.sh` still
  requires exactly `1` for each.
- `SMTP_DISABLED` also blocks the one-click unsubscribe POST (RFC 8058) to the list's server: the route
  answers the `url`/`mailto` fallback instead. The server never sends a `mailto` itself.
- The password reset link and the email sign-in code leave **only** through the system email (admin
  settings). Without it, or when it fails, nothing is sent (the answer to the user stays the same and the
  log says `system email not configured`): configure it, or password reset by email does not work. Only
  admin invites still fall back to the admin's own account with SMTP.
- While the system email is down or not configured, users whose only second factor is the email code cannot
  sign in: the login answers 503 instead of letting a password alone through. Such users should enrol an
  authenticator app (TOTP) in their security settings, which does not depend on the system email.
- Each of `IMAP_READ_ONLY`, `SMTP_DISABLED`, `CALDAV_READ_ONLY`, `CARDDAV_READ_ONLY`, `OAUTH_REFRESH_DISABLED` and
  `PUSH_DISABLED` (or `IMAP_READ_ONLY`, which implies it) that is on logs one warn line at boot
  (`IMAP_READ_ONLY_BOOT_LINE`, `SMTP_DISABLED_BOOT_LINE`, `CALDAV_READ_ONLY_BOOT_LINE`, `CARDDAV_READ_ONLY_BOOT_LINE`,
  `OAUTH_REFRESH_DISABLED_BOOT_LINE`, `PUSH_DISABLED_BOOT_LINE`), exported for `deploy/shadow` to match.
  Sieve script writes log `SIEVE_READ_ONLY_BOOT_LINE` (`SIEVE_READ_ONLY: no Sieve script is written to any ManageSieve
  server`) when `SIEVE_READ_ONLY` or `IMAP_READ_ONLY` is on.
- `CALDAV_READ_ONLY` also covers the task routes (`/api/tasks`): tasks live on the CalDAV accounts.
- `deploy/shadow/compose.yml` sets all seven to `1`. `deploy/shadow/start.sh` requires each of them, runs
  `node dist/server.mjs --check-config=shadow` in the image and aborts unless it passes, clears `smtp_host` and
  `system_settings.system_email_config` in the copied database and leaves OAuth accounts off.
- `IMAP_READ_ONLY` also stops the snooze waker (`apps/api/src/mail/snoozeWaker.ts`): due snoozed messages stay
  in the snooze folder and are only counted in the log.

## Outbound network

| Variable                   | Role                                                                                                                                                                                                                  | Default                                                                                                  | Accepted values                                       | Reader                                                              | Sensitive |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------- | --------- |
| `ALLOW_PRIVATE_IMAP_HOSTS` | Lets people add mail servers on local, private or reserved addresses. Ports stay the standard ones (143/993 for IMAP, 465/587 for SMTP) unless `ALLOW_NONSTANDARD_PORTS` or `allow_nonstandard_ports` says otherwise. | off                                                                                                      | exactly `1` or `true`; any other value is off         | `apps/api` (`main.ts`: the host policy it hands `createMailEngine`) | no        |
| `ALLOW_NONSTANDARD_PORTS`  | Lets the account forms use any port, and a CalDAV or CardDAV server on a private address be reached on a port other than 80 or 443, like the admin setting `allow_nonstandard_ports`.                                 | off                                                                                                      | exactly `1` or `true`; any other value is off         | `apps/api` (`main.ts`: ports; `calendar/transport.ts`)              | no        |
| `SMTP_EHLO_NAME`           | Name announced in the SMTP `EHLO`.                                                                                                                                                                                    | host name of `APP_URL` if it is a dotted name and not an IPv4 literal, else the mailer library's default | any non-empty string (trimmed); blank counts as unset | `packages/smtp` (`ehloName`), `apps/api/src/send/sending.ts`        | no        |

Notes:

- Host policy, private addresses and TLS strictness are mostly **instance settings stored in the database**
  and changed by an admin, not environment variables: `allow_private_hosts`, `allow_nonstandard_ports`,
  `allow_insecure_tls` (cached 30 s). The environment switch is an extra, as in the old backend. See
  `specs/api/accounts.md`, "Ports and hosts policy".
- The mail engine reads `allow_insecure_tls` and `allow_private_hosts` before every IMAP connection
  (`engineHostPolicy`, `apps/api/src/engineWiring.ts`, through the same 30 s cache); `ALLOW_PRIVATE_IMAP_HOSTS`
  allows private hosts whatever the setting says, on the standard ports only (`ALLOW_NONSTANDARD_PORTS` opens the
  others). There is no environment variable for TLS verification.
- CalDAV and CardDAV reach a private address only on port 80 or 443 unless `allow_nonstandard_ports` or
  `ALLOW_NONSTANDARD_PORTS` is on (`apps/api/src/calendar/transport.ts`, on every request and redirect).
- HTTP fetches the backend makes itself (autoconfig, CalDAV discovery) use a fetch that refuses private
  targets unless the instance allows them (`apps/api/src/accounts/safeFetch.ts`).

## IMAP engine

| Variable                           | Role                                                                                                                                                                                                                                                                                                                                                                                                                           | Default   | Accepted values and handling of invalid values                                                                                                                   | Reader                                            | Sensitive |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | --------- |
| `IMAP_MAX_PERSISTENT_PER_HOST`     | Most accounts per server that keep a permanent (IDLE) connection; the others poll. The budget is per host name.                                                                                                                                                                                                                                                                                                                | unlimited | positive number (fractions are rounded down). Empty, `0`, negative or non-numeric means **unlimited**, silently                                                  | `packages/imap` (`parseMaxPersistentPerHost`)     | no        |
| `IMAP_SYNC_INTERVAL_FLOOR_SECONDS` | Shortest time between two syncs of any account, above the user's setting (15 to 120 s) and the provider's ceiling. Meant for the shadow run (`deploy/shadow` sets 300), which polls real servers next to production. With a floor, an account shows "no successful sync" only after twice the floor, and the INBOX staleness probe of IDLE accounts (a fresh login, every 180 s by default) runs no more often than the floor. | none      | seconds, fractions kept. Empty, `0`, negative or non-numeric means **no floor**, silently                                                                        | `packages/imap` (`parseSyncIntervalFloorSeconds`) | no        |
| `IMAP_IDLE_PROBE_SECONDS`          | While an account idles, how often the engine checks (`STATUS INBOX` on an already open, idle pooled session; never a new login) that IDLE really announces new mail. A miss is logged (`idle_deaf`), shown in the engine health and fetched at once.                                                                                                                                                                           | `30`      | seconds, at least 5 (fractions are rounded down, smaller values become 5). `0` or negative turns the check off. Empty or non-numeric keeps the default, silently | `packages/imap`                                   | no        |
| `IMAP_SHARED_CONNECTIONS`          | Accounts (of one or several users) on the same real mailbox (same host, port, TLS, login **and** password) share one connection set: one IDLE session, one command pool, one place in the per-host budget. Each account keeps its own rows, state and events. OAuth accounts and accounts whose password differs never share.                                                                                                  | on        | `0`, `false`, `off` or `no` (any case, trimmed) turns it off; anything else, including empty, leaves it on                                                       | `packages/imap` (`parseSharedConnections`)        | no        |
| `PLIMAIL_BODY_BACKFILL`            | Slowly stores the bodies that a purge or an old sync left empty, one folder at a time (Trash and Junk are skipped).                                                                                                                                                                                                                                                                                                            | off       | `1` or `true` turns it on; anything else leaves it off. Read once, when the engine is created.                                                                   | `packages/imap` (`createMailEngine`)              | no        |
| `INVITE_CATCHUP`                   | Once, shortly after start, records the calendar invitations of recent mail the live hook never saw.                                                                                                                                                                                                                                                                                                                            | on        | `0` or `false` (any case, trimmed) turns it off; anything else, including empty, leaves it on                                                                    | `apps/api` (`calendar/runtime.ts`)                | no        |
| `IMAP_READ_ONLY`                   | See [Shadow run safeguards](#shadow-run-safeguards).                                                                                                                                                                                                                                                                                                                                                                           | off       | empty, `0` or `false`: off; anything else: on                                                                                                                    | `packages/imap`                                   | no        |
| `ALLOW_PRIVATE_IMAP_HOSTS`         | See [Outbound network](#outbound-network).                                                                                                                                                                                                                                                                                                                                                                                     | off       | exactly `1` or `true`                                                                                                                                            | `apps/api` (passed to `packages/imap`)            | no        |

The per-user `syncInterval` preference (15 to 120 seconds, default 60) is a user setting, not an environment
variable. Provider profiles may add their own tighter cap; the engine uses the lower of the two.

## OAuth accounts

Gmail and Microsoft 365 accounts linked by the old backend log in with OAuth access tokens that last about
an hour. The backend refreshes them with the stored refresh token and the instance's OAuth client
(`apps/api/src/oauth/tokens.ts`, behaviour in `specs/api/accounts.md`, "OAuth access tokens"). Keep the
values the old backend had, under the same names, or these accounts stop syncing and sending after an hour
with `oauth_app_config`.

The same clients let users link new Gmail and Microsoft accounts with the provider's consent page
(authorization code flow with PKCE, `apps/api/src/routes/oauth.ts`, behaviour in `specs/api/oauth.md`). The
"Se connecter avec Google / Microsoft" buttons show only for a provider that is offered: Google needs
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, Microsoft needs `MS_CLIENT_ID` (with `MS_CLIENT_SECRET` it is a
confidential client, without it a public one), and both need `APP_URL` in `https` (or `http` on localhost).
Register this redirect URI at the provider, exactly: `<APP_URL origin>/oauth/google/callback` (Google Cloud
console, "Web application" client) and `<APP_URL origin>/oauth/microsoft/callback` (Entra app, "Web" platform
for a confidential client, "Mobile and desktop applications" for a public one). Scopes asked: Google
`https://mail.google.com/ openid email profile`; Microsoft `openid email profile offline_access
https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send` (add the two Office 365
Exchange Online delegated permissions to the app). For work accounts, add the optional ID token claims
`email` and `xms_edov` to the Entra app (Token configuration): without `xms_edov` true a work account is
refused, because in a multi-tenant app the address is otherwise whatever the signing tenant wrote. Personal
accounts need nothing more. `MS_TENANT_ID` decides who may sign in: `common` (work and
personal accounts), `organizations`, `consumers` or one tenant. The boot log says which sign-ins are offered,
and warns when a client is set but none is.

| Variable               | Role                                                                                                | Default  | Accepted values and handling of invalid values                                       | Reader                         | Sensitive |
| ---------------------- | --------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------ | ------------------------------ | --------- |
| `GOOGLE_CLIENT_ID`     | OAuth client of the Google Cloud project: refreshes the Gmail accounts and links new ones.          | none     | string, trimmed. Empty, blank or a URL on the host `your-domain` is treated as unset | `apps/api` (`oauth/tokens.ts`) | no        |
| `GOOGLE_CLIENT_SECRET` | Its secret. Both are needed to refresh a Google token.                                              | none     | same                                                                                 | `apps/api` (`oauth/tokens.ts`) | yes       |
| `MS_CLIENT_ID`         | The instance's Microsoft Entra app, for Microsoft accounts that did not record their own client.    | none     | same                                                                                 | `apps/api` (`oauth/tokens.ts`) | no        |
| `MS_CLIENT_SECRET`     | Its secret, sent only for that app and only for accounts that are not public (device-code) clients. | none     | same                                                                                 | `apps/api` (`oauth/tokens.ts`) | yes       |
| `MS_TENANT_ID`         | Tenant for Microsoft accounts that did not record their own.                                        | `common` | same; a value that is not a plain name refuses the refresh (`oauth_app_config`)      | `apps/api` (`oauth/tokens.ts`) | no        |

Notes:

- Read once at start. Values an administrator saved on the old Settings page (table `integration_config`,
  secret encrypted with `ENCRYPTION_KEY`) win field by field over the environment, as in the old backend.
- Microsoft accounts linked through the old built-in app for personal accounts, or through another app,
  refresh through the client recorded on the account (`oauth_client_id`, `oauth_tenant_id`), with no
  secret; `MS_BUILTIN_APP` is not needed for that.
- `GOOGLE_REDIRECT_URI`, `MS_REDIRECT_URI` and `MS_BUILTIN_APP` of the old backend are not read: the redirect
  URI always comes from `APP_URL`, and the built-in app and the device-code sign-in are not offered.
- Deleting a Google account revokes its grant at `oauth2.googleapis.com/revoke`, unless another account still
  signs in with the same Google address or `OAUTH_REFRESH_DISABLED` is on. Microsoft has no such endpoint.
- The token endpoints are `oauth2.googleapis.com` and `login.microsoftonline.com` over HTTPS: allow them in
  an egress filter. A request times out after 10 s.
- Shadow run: a refresh is not blocked by `IMAP_READ_ONLY` (it changes no mailbox); it writes the new tokens
  to the copied database. Production's tokens stay valid. With `SMTP_DISABLED` the send side asks for no
  token. Set `OAUTH_REFRESH_DISABLED=1` (see [Shadow run safeguards](#shadow-run-safeguards)) to keep the
  shadow from contacting Google or Microsoft at all: OAuth accounts then work until their stored token
  expires (about an hour), then show a connection error. Note that the copied `integration_config` table
  can hold the clients even when the variables are empty.
- `main.ts` builds the token provider once at start (`createOAuthTokens`) and hands it to the mail engine and
  the send side. A failure to load the clients is logged at `fatal`
  (`OAuth clients not loaded`) and stops the process.

## Web Push

| Variable            | Role                                             | Default                                       | Accepted values and handling of invalid values        | Reader                                                                 | Sensitive |
| ------------------- | ------------------------------------------------ | --------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------- | --------- |
| `VAPID_PUBLIC_KEY`  | Public application server key given to browsers. | none                                          | string, trimmed. Push is off unless both keys are set | `apps/api` (`/api/auth/push/vapid-key`), `packages/push` (`loadVapid`) | no        |
| `VAPID_PRIVATE_KEY` | Signs push requests.                             | none                                          | string, trimmed                                       | `packages/push` (`loadVapid`), presence checked by `apps/api`          | yes       |
| `VAPID_SUBJECT`     | Contact claim in the VAPID token.                | `APP_URL`, else `mailto:admin@mailflow.local` | URL or `mailto:` string                               | `packages/push` (`loadVapid`)                                          | no        |

Native apps do not talk to a browser push service: they register with a push relay (`apps/push-relay`, its own
image) and the instance sends the same Web Push to the relay, which forwards it, still encrypted, to APNs or FCM.

| Variable           | Role                                                                  | Default | Accepted values and handling of invalid values                                                                                                | Reader                                                           | Sensitive |
| ------------------ | --------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------- |
| `PUSH_RELAY_URL`   | Push relay that serves native app endpoints (origin of the endpoint). | none    | `https` URL, set together with `PUSH_RELAY_TOKEN`. Checked only when the VAPID pair is set; invalid is fatal at start and in `--check-config` | `packages/push` (`loadPushRelay`), `apps/api` (`readBootConfig`) | no        |
| `PUSH_RELAY_TOKEN` | Sent to the relay only, never to a browser's push service.            | none    | 32 characters or more, set together with `PUSH_RELAY_URL`; same handling                                                                      | same                                                             | yes       |

Without a relay, browser subscriptions work and native-app endpoints answer 401. The relay's own variables (`RELAY_PUBLIC_URL`, `RELAY_INSTANCES`, `RELAY_DB`, `PORT`, `TRUST_PROXY`, `APNS_*`,
`FCM_*`) are listed in [`apps/push-relay/README.md`](../apps/push-relay/README.md) and
[`relay.env.example`](../apps/push-relay/relay.env.example); they are not read by the main image.

Pushes are sent for new INBOX mail only, skip muted and disabled accounts, and are limited to 10 per user per
minute (extra ones are dropped and logged). The old backend has no quiet hours, so there is no "do not disturb"
mode. `PUSH_DISABLED` and `IMAP_READ_ONLY` turn sending off, see
[Shadow run safeguards](#shadow-run-safeguards).

The names are the old backend's: keep the same key pair, because subscriptions already stored in browsers are
bound to the public key they were created with. Changing the pair silently drops every subscription.

## AI assistant

**Off unless `AI_PROVIDERS` lists a provider or an admin sets the instance's account.** An admin sets, in
Réglages > Administration > Assistant IA, one account for everyone (provider, address, key and an imposed
model) and whether users may connect their own instead (allowed by default). These variables are the
defaults of that page until it is first saved: the first provider of `AI_PROVIDERS` with its address and
model, no key, own accounts allowed; `AI_PROVIDERS` also lists the providers users may connect their own
account to. Each user still turns the assistant on in Réglages > Assistant IA; until then nothing is sent
anywhere. Keys are stored encrypted with `ENCRYPTION_KEY`, like the mail passwords, and never shown again.
Behaviour and limits: [specs/api/ai.md](../specs/api/ai.md#instance-account). An admin can still turn AI off
for one user (the user toggle in Admin > Users, the old backend's `ai_enabled`).

All read at start by `apps/api` (`src/ai/config.ts`); an invalid value stops the start (and fails
`--check-config`) with the variable named.

| Variable                                                                                  | Role                                                                                                                                                                                             | Default                                                                                           | Accepted values and handling of invalid values                                            | Sensitive |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------- |
| `AI_PROVIDERS`                                                                            | Providers offered to users, in this order: `ollama`, `openai-compatible`, `mistral`, `anthropic`.                                                                                                | none: the assistant is off                                                                        | comma-separated ids, any case, spaces ignored, duplicates dropped; an unknown id is fatal | no        |
| `AI_OLLAMA_URL`                                                                           | Your own Ollama (e.g. `http://ollama:11434`). Users then give no address, the provider is shown as local (mail stays with you). Without it, each user gives an `https` address on a public host. | none                                                                                              | `http` or `https` URL without credentials, query or fragment; anything else is fatal      | no        |
| `AI_OPENAI_COMPATIBLE_URL`                                                                | Your own OpenAI-compatible server (vLLM, LiteLLM, a gateway), up to the path before `/chat/completions` (e.g. `http://vllm:8000/v1`). Without it, each user gives one.                           | none                                                                                              | same as `AI_OLLAMA_URL`                                                                   | no        |
| `AI_OPENAI_COMPATIBLE_LOCAL`                                                              | Shows that server as local (it runs on your side and keeps the mail).                                                                                                                            | off                                                                                               | `1` or `true` (any case); only with `AI_OPENAI_COMPATIBLE_URL`                            | no        |
| `AI_OLLAMA_MODEL`, `AI_OPENAI_COMPATIBLE_MODEL`, `AI_MISTRAL_MODEL`, `AI_ANTHROPIC_MODEL` | Model used when a user leaves the model empty.                                                                                                                                                   | Mistral: `mistral-small-latest`; Anthropic: `claude-opus-5-5`; others: none (users must name one) | any string, trimmed, 200 characters at most                                               | no        |
| `AI_TIMEOUT_SECONDS`                                                                      | Longest provider call, from the request to the last byte of the answer.                                                                                                                          | `120`                                                                                             | whole number 5 to 600; anything else is fatal                                             | no        |
| `AI_RUNS_PER_HOUR`                                                                        | Assistant requests per user per hour (then `429`). Two at the same time per user at most.                                                                                                        | `60`                                                                                              | whole number 1 to 100000; anything else is fatal                                          | no        |

Network: Mistral (`https://api.mistral.ai`), Anthropic (`https://api.anthropic.com`) and every address a user
types are reached through the same outbound guard as the image proxy: `https` only, public addresses only,
no redirect followed. The two operator URLs above are trusted: plain `http` and private addresses are fine
there, which is how a local model is reached. Nothing is logged of a request but the provider, the action,
the status and the time.

## Logs

| Variable    | Role                   | Default | Accepted values and handling of invalid values                                                                                   | Reader          | Sensitive |
| ----------- | ---------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------- | --------- |
| `LOG_LEVEL` | Minimum level written. | `info`  | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` (lowercase). **Anything else, including `INFO`, is fatal at start** | `packages/core` | no        |

Logs are JSON lines on stdout (pino) with `service: "plimail"` and plain-text level names. Secrets and
passwords are not logged. Start-up failures (`ConfigError`, migrations, missing `APP_URL`) are logged at
`fatal`, or printed to stderr for configuration errors, before exit code 1.

## System information and update check

Read by `systemInfoFromEnv` (`apps/api/src/systemInfo.ts`) for the admin "about" data.

| Variable                   | Role                                                                                                                                                                                           | Default                        | Accepted values                                                                                                                                                                                   | Sensitive |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `APP_VERSION`              | Version shown and compared with the latest release.                                                                                                                                            | `0.1.0`                        | any string; empty means default                                                                                                                                                                   | no        |
| `BUILD_SHA`                | Build identifier shown next to the version.                                                                                                                                                    | none                           | any string                                                                                                                                                                                        | no        |
| `UPDATE_CHECK_REPO`        | GitHub repository (`owner/name`) queried for the latest release, cached 6 hours.                                                                                                               | the project's own repository   | `owner/name`                                                                                                                                                                                      | no        |
| `UPDATE_CHECK_DISABLED`    | Turns the release check off (no outbound request).                                                                                                                                             | off                            | `1`, `true`, `yes`, `on` (any case) is on; anything else is off                                                                                                                                   | no        |
| `PLIMAIL_FAVICON_PROVIDER` | Opt-in icon service asked last for a sender's favicon, after the sender's own domain. Privacy: the service learns the domain of every sender shown in a message list, so it is off unless set. | off (the sender's domain only) | an `https://` URL (e.g. `https://twenty-icons.com`, which the old backend always used); unset, empty, `off` (any case) or a value that is not `https://` is off                                   | no        |
| `HEALTH_TOKEN`             | Bearer token that unlocks the per-account detail of `GET /api/health` for a monitor. Failed attempts are limited to 10 per minute per client address.                                          | off                            | at least 32 characters (`openssl rand -hex 32`); a shorter one stops the process at start, before the database, with an explicit error (also reported by `--check-config`); unset or blank is off | yes       |

## Backup

Read by `apiConfigFromEnv` (`apps/api/src/config.ts`); behaviour in `specs/api/admin.md#adminbackuprestore`.

| Variable           | Role                                                                         | Default    | Accepted values and handling of invalid values                       | Sensitive |
| ------------------ | ---------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------- | --------- |
| `BACKUP_MAX_BYTES` | Largest backup upload `POST /api/admin/backup/restore` reads; larger is 413. | `52428800` | whole bytes, 1 MiB to 2 GiB; unset, blank or anything else is 50 MiB | no        |

## Tests, lab and tooling

None of these is read by the production backend.

| Variable                               | Role                                                                                                                                                                                     | Default                                                                                                  | Reader                                                              |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `PLIMAIL_TEST_DATABASE_URL`            | Enables every `*.pg.test.ts`, `*.lab.test.ts` and the API tests that need Postgres. Unset: those tests are skipped. Lab value: `postgres://plimail:plimail@localhost:5433/plimail_test`. | unset (`apps/api/vitest.db.config.ts` falls back to `postgres://plimail:plimail@localhost:5433/plimail`) | `apps/api`, `packages/imap`, `packages/mime`, `packages/push` tests |
| `PLIMAIL_TEST_MAILPIT_API`             | Mailpit HTTP API for the send tests.                                                                                                                                                     | `http://127.0.0.1:8025`                                                                                  | `apps/api/test/mail-send.pg.test.ts`                                |
| `PLIMAIL_TEST_SMTP_PORT`               | Mailpit SMTP port for the send tests.                                                                                                                                                    | `1025`                                                                                                   | same                                                                |
| `PLIMAIL_SOAK_DATABASE_URL`            | Database of the soak run (flag `--database-url` wins).                                                                                                                                   | the lab's Postgres                                                                                       | `lab/soak`                                                          |
| `OLD_DATABASE_URL`, `NEW_DATABASE_URL` | Database URLs compared by `scripts/shadow-compare.ts`. Both required, exit code 2 otherwise. Use a `pg_read_all_data` role for the old one (`start.sh` refuses a role that can write).   | none                                                                                                     | `scripts/shadow-compare.ts` (sensitive: hold passwords)             |
| `SKIP_ACCOUNTS`                        | Comma separated account ids left out of the comparison on both sides (`start.sh` passes the OAuth accounts).                                                                             | none                                                                                                     | `scripts/shadow-compare.ts`                                         |

Contract tests (`e2e/contract/src/env.ts`; whole numbers are validated and a bad value throws):

| Variable                                                                                                                                          | Role                                                                                                 | Default                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `CONTRACT_BASE_URL` (or `BASE_URL`)                                                                                                               | Backend under test.                                                                                  | `http://localhost:13000`                           |
| `CONTRACT_TARGET`                                                                                                                                 | `legacy` or `new` (anything else throws).                                                            | `legacy`                                           |
| `CONTRACT_ADMIN_USER`, `CONTRACT_ADMIN_PASSWORD`                                                                                                  | Admin account created for the run.                                                                   | `contract-admin`, `contract-admin-password`        |
| `CONTRACT_MAIL_HOST`, `CONTRACT_IMAP_PORT`, `CONTRACT_SMTP_PORT`                                                                                  | Lab mail server as seen by the backend.                                                              | `host.docker.internal`, lab ports                  |
| `CONTRACT_MAIL_USER`, `CONTRACT_MAIL_ADDRESS`, `CONTRACT_MAIL_PASSWORD`                                                                           | Lab mailbox.                                                                                         | `u5`, `<user>@lab.test`, lab password              |
| `CONTRACT_CALDAV_URL`, `CONTRACT_CALDAV_HOST_URL`                                                                                                 | Radicale as seen by the backend and by the host.                                                     | `http://radicale:5232/`, `http://localhost:15232/` |
| `CONTRACT_SEED`                                                                                                                                   | `0` skips seeding the mailbox.                                                                       | on                                                 |
| `CONTRACT_AUTH_PROBE`                                                                                                                             | `0` skips the authentication probes.                                                                 | on                                                 |
| `CONTRACT_SYNC_TIMEOUT_MS`                                                                                                                        | Wait for the first sync.                                                                             | `90000`                                            |
| `CONTRACT_REPORT`, `CONTRACT_DOMAINS`                                                                                                             | JSON report file; comma separated list of domains to run.                                            | all                                                |
| `CONTRACT_NEW_BASE_URL` (required for the diff), `CONTRACT_NEW_SEED`, `CONTRACT_NEW_MAIL_HOST`, `CONTRACT_NEW_CALDAV_URL`, `CONTRACT_DIFF_REPORT` | The new backend of a differential run; the three `NEW_` options default to the old backend's values. | none                                               |

HAR journey and G2 differential (`e2e/har`, `e2e/diff`): `BASE_URL`, `E2E_USERNAME`, `E2E_PASSWORD`,
`E2E_TOTP_SECRET` (sensitive), `LAB_USER`, `LAB_PASSWORD`, `LAB_ADDRESS`, `LAB_IMAP_HOST`, `LAB_IMAP_PORT`,
`LAB_BACKEND_IMAP_HOST`, `LAB_BACKEND_IMAP_PORT`, `LAB_BACKEND_SMTP_HOST`, `LAB_BACKEND_SMTP_PORT`,
`LAB_MAILPIT_URL`, `LAB_CALDAV_USER`, `LAB_CALDAV_PASSWORD`, `LAB_CALDAV_URL`, `LAB_CALDAV_HOST_URL`,
`LAB_RESET` (`0` keeps the mailbox), `HAR_RAW_DIR`, `RECORDING_NAME`, `G2_STEPS`, `G2_OUT`, `G2_ALIASES`,
`NEW_BASE_URL`, `NEW_CONTRACT_BASE_URL`, `LEGACY_BASE_URL`. Defaults are in `e2e/har/src/config.ts` and
`e2e/diff/src/g2.ts`.

Render comparison (`e2e/diff/src/render.ts`): `RENDER_LEGACY_URL`, `RENDER_NEW_URL`, `RENDER_MAIL_PASSWORD`,
`RENDER_{LEGACY,NEW}_MAILBOX`, `RENDER_{LEGACY,NEW}_MAIL_HOST`, `RENDER_{LEGACY,NEW}_IMAP_PORT`,
`RENDER_IMAP_HOST`, `RENDER_IMAP_PORT`, `RENDER_ADMIN_USER`, `RENDER_ADMIN_PASSWORD`, `RENDER_OUT`,
`RENDER_SEED` (`0` skips seeding), `RENDER_SYNC_TIMEOUT_MS`.

Deployment scripts and compose files:

| Variable           | Role                                                                            | Default                            | Reader                                            |
| ------------------ | ------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------- |
| `PLIMAIL_DIR`      | Directory with the production `docker-compose.yml` and override.                | current directory                  | `deploy/cutover/lib.sh`                           |
| `HEALTH_URL`       | Health endpoint polled after a cutover.                                         | `http://127.0.0.1:8097/api/health` | `deploy/cutover/lib.sh`                           |
| `HEALTH_TIMEOUT`   | Seconds to wait for health before rolling back (cutover) or giving up (shadow). | `120`                              | `deploy/cutover/lib.sh`, `deploy/shadow/start.sh` |
| `PLIMAIL_TAG`      | Image tag of the shadow compose file.                                           | `shadow`                           | `deploy/shadow/compose.yml`                       |
| `LEGACY_HTTP_PORT` | Host port of the legacy stack used for comparisons.                             | `13000`                            | `e2e/legacy/docker-compose.yml`                   |

Shadow run (`deploy/shadow/`, read from the environment, then `deploy/shadow/.env`; see `env.example`):

| Variable                                               | Role                                                                                    | Default                                 |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- | --------------------------------------- |
| `SOURCE_CONTAINER`                                     | The old backend's postgres container: `start.sh` takes its `pg_dump`.                   | none (required)                         |
| `SOURCE_DB_USER`, `SOURCE_DB_NAME`                     | Role and database of that dump.                                                         | the container's `POSTGRES_USER` / `_DB` |
| `ENCRYPTION_KEY`                                       | Production's key (account passwords in the copy are encrypted with it). Sensitive.      | none                                    |
| `KEYS_FROM_CONTAINER`                                  | Old app container to read `ENCRYPTION_KEY` from when it is not set.                     | none                                    |
| `COMPARE_DB_USER`, `COMPARE_DB_PASSWORD`               | `pg_read_all_data` role for the comparison, at `SOURCE_CONTAINER`'s address. Sensitive. | none (or `OLD_DATABASE_URL`)            |
| `SHADOW_PORT`, `SHADOW_DB_PORT`                        | Loopback ports of the shadow api and of the copy.                                       | `8098`, `5498`                          |
| `SHADOW_MEM_LIMIT`, `SHADOW_CPUS`                      | Limits of the shadow api, which runs next to production.                                | `1g`, `1`                               |
| `SHADOW_LOG_DIR`                                       | Where `compare.log` (loop) and `compare-manual.log` go.                                 | `deploy/shadow`                         |
| `SHADOW_OVERRIDE`                                      | Extra compose file (lab rehearsal, `test.sh`).                                          | none                                    |
| `SHADOW_DB_PASSWORD`, `SESSION_SECRET`, `HEALTH_TOKEN` | Generated by `start.sh` for each run; never production's.                               | generated                               |

`lab/compose.yml` sets `MP_ENABLE_CHAOS` for Mailpit only.

## Boolean switches

The switches read by `apps/api` all go through one helper, `envFlag(raw, rule)` (`apps/api/src/config.ts`), with
four rules that keep the legacy outcome of each variable. Write `1` for every switch below: it is accepted by all
of them (for `INVITE_CATCHUP`, `1` or unset means on).

| Rule         | Variables                                                                                                                                                                                    | Off                                            | On                                               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------ |
| `failClosed` | `OAUTH_REFRESH_DISABLED`, `PUSH_DISABLED`, `IMAP_READ_ONLY` (push and engine); `CARDDAV_READ_ONLY`; `SMTP_DISABLED` and `CALDAV_READ_ONLY` in their packages; `SIEVE_READ_ONLY` (`apps/api`) | unset, empty, `0`, `false` (trimmed, any case) | anything else                                    |
| `strict`     | `ALLOW_PRIVATE_IMAP_HOSTS`, `ALLOW_NONSTANDARD_PORTS`, `PLIMAIL_CHECK_CONFIG`                                                                                                                | anything but the two on values                 | exactly `1` or `true`                            |
| `words`      | `UPDATE_CHECK_DISABLED`                                                                                                                                                                      | anything but the on values                     | `1`, `true`, `yes`, `on` (any case, not trimmed) |
| `defaultOn`  | `INVITE_CATCHUP`                                                                                                                                                                             | `0`, `false` (trimmed, any case)               | unset or anything else                           |
| (scripts)    | `CONTRACT_SEED`, `CONTRACT_AUTH_PROBE`, `LAB_RESET`, `RENDER_SEED`                                                                                                                           | exactly `0`                                    | anything else                                    |

## Differences from the old backend

Compared with `.env.example` and the `process.env` reads of the old backend.

Unchanged (same name, same meaning): `SESSION_SECRET`, `ENCRYPTION_KEY`, `DB_PASSWORD`, `DB_HOST`, `DB_PORT`,
`DB_USER`, `DB_NAME`, `APP_URL`, `FRONTEND_URL`, `TRUST_PROXY_HOPS`, `PORT`, `LOG_LEVEL`, `NODE_ENV`,
`APP_VERSION`, `BUILD_SHA`, `UPDATE_CHECK_REPO`, `UPDATE_CHECK_DISABLED`, `VAPID_PUBLIC_KEY`,
`VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `IMAP_MAX_PERSISTENT_PER_HOST`, `ALLOW_PRIVATE_IMAP_HOSTS`.

Stricter than before:

- `LOG_LEVEL`: the old logger fell back to `info` on an unknown value (and accepted any case); the new one
  refuses to start. The level names are pino's (`fatal`, `trace`, `silent` are new).
- `SESSION_SECRET` must be 32 characters or more and `PORT`/`DB_PORT` are range checked at start.
- `APP_URL` is mandatory with `NODE_ENV=production`.
- `ALLOW_PRIVATE_IMAP_HOSTS` also accepts `1`, and no longer opens non-standard ports (`ALLOW_NONSTANDARD_PORTS`,
  new, does).
- `IMAP_MAX_PERSISTENT_PER_HOST` fractions are rounded down (the old backend parsed an integer prefix).

Removed:

- `REDIS_URL`: no Redis. Sessions live in PostgreSQL; rate limits and the event bus are in memory;
  drop the `redis` service from compose.
- `TLS_PORT`, `TLS_CERT_DIR` and the compose variables `HTTP_PORT`, `HTTPS_PORT`: no built-in HTTPS server.
- `MS_REDIRECT_URI`, `MS_BUILTIN_APP`, `GOOGLE_REDIRECT_URI`: linking a new OAuth account is V1.1 and they
  are not read yet (the OAuth routes answer empty). `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
  `MS_CLIENT_ID`, `MS_CLIENT_SECRET` and `MS_TENANT_ID` are read again, same names and meaning, to refresh
  the tokens of existing OAuth accounts (see [OAuth accounts](#oauth-accounts)).
- `MAIL_IMPORT_MAX_MB`, `IMAGE_CACHE_DIR`, `IMAGE_CACHE_MAX_MB`: mail import/export and the image cache are not
  part of V1.
- `MAILFLOW_TEST_DATABASE_URL`: replaced by `PLIMAIL_TEST_DATABASE_URL`.

New:

- `SMTP_DISABLED`, `CALDAV_READ_ONLY`, `CARDDAV_READ_ONLY`, `IMAP_READ_ONLY`, `SIEVE_READ_ONLY`, `PUSH_DISABLED`,
  `OAUTH_REFRESH_DISABLED`: shadow run safeguards.
- `DATABASE_URL`: alternative to the `DB_*` group (used by the shadow compose file).
- `SMTP_EHLO_NAME`, `PLIMAIL_STATIC_DIR`, `INVITE_CATCHUP`, `PLIMAIL_CHECK_CONFIG`, `PUSH_RELAY_URL`,
  `PUSH_RELAY_TOKEN`, `HEALTH_TOKEN`.
- `AI_PROVIDERS`, `AI_OLLAMA_URL`, `AI_OPENAI_COMPATIBLE_URL`, `AI_OPENAI_COMPATIBLE_LOCAL`, `AI_*_MODEL`,
  `AI_TIMEOUT_SECONDS`, `AI_RUNS_PER_HOUR`: the AI assistant of the new frontend. The old backend configured
  its AI in the admin page (`system_settings`), not in the environment.
- Test and tooling variables (`PLIMAIL_TEST_*`, `PLIMAIL_SOAK_DATABASE_URL`, `CONTRACT_*`, `LAB_*`,
  `RENDER_*`, `OLD_DATABASE_URL`, `NEW_DATABASE_URL`, and the `deploy/` ones).
