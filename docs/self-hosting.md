# Self-hosting plimail

One container image, one PostgreSQL database. No Redis, no built-in HTTPS: put a reverse proxy in front.
This page covers the common case; every variable is documented in full in [`CONFIG.md`](CONFIG.md).

## Prerequisites

- Docker with the Compose plugin.
- A host name with TLS terminated by a reverse proxy (Caddy, nginx, Traefik, Cloudflare Tunnel...). The
  backend serves plain HTTP only.
- Outbound access to your mail providers' IMAP and SMTP servers.
- PostgreSQL 14 or newer is required (the start and `--check-config=schema` refuse an older server); 16 is
  the version CI and the lab use.

## Ready-made files

The repository root has [`docker-compose.example.yml`](../docker-compose.example.yml) (the image plus
PostgreSQL with a volume and health checks) and [`.env.example`](../.env.example) (every variable an
operator sets, required ones first). Copy the second to `.env`, fill in the four required values, then check
the configuration before the first start. The check opens no database connection and makes no request:

```bash
cp .env.example .env
docker compose -f docker-compose.example.yml run --rm --no-deps -T plimail node dist/server.mjs --check-config
docker compose -f docker-compose.example.yml up -d
```

It prints `config ok`, or lists each problem by variable name (never by value) and exits 1; see
[`CONFIG.md`](CONFIG.md#checking-a-configuration-without-starting). A test keeps `.env.example` in step with
the variables the code reads. The compose snippet below is the same thing written out. Two values of `.env`
are also read by Compose itself in `docker-compose.example.yml`: `PLIMAIL_TAG` (image tag, default `latest`)
and `PORT` (published on `127.0.0.1`, default `3000`).

## PostgreSQL rights and disk

**Rights.** The database user should own the database and the `messages` table; it does not need to be a
superuser. At start, Plimail runs `CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public` and the same
for `pg_trgm` (mail search). Both are trusted extensions, so the owner of the database may create them. When
the user may not (a managed PostgreSQL, a user that does not own the database), Plimail still starts: search
works, slower, and without `unaccent` it does not ignore accents. The log then says `search extensions or
indexes missing` with the SQL to run. Have an administrator run it once, in the Plimail database, then restart
Plimail:

```sql
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
```

Only the extensions are for the administrator to create: leave the `public.plimail_*` functions to
Plimail. Created by another role, they belong to it, and the start fails with `must be owner of function`
when Plimail replaces them (drop them, or give them to the Plimail user with `ALTER FUNCTION ... OWNER TO`).

Extensions already installed in another schema (`extensions`, on some providers) are fine: Plimail uses
them where they are.

**Disk.** The search index takes about 1.5 times the text it covers: about 3 KB per message with a 2 KB
body, so about 300 MB per 100 000 messages, and up to about 1.5 GB per 100 000 with 10 KB bodies (only the
first 50 000 characters of a body are indexed), plus two small ones on the subject and the sender (about
20 MB per 100 000 messages). Check the free space before the update that brings
search. The index is built in the background after the first start (about a minute per 100 000
messages); search works meanwhile, only slower. If Plimail stops during that build, PostgreSQL cancels it
within 2 seconds (`client_connection_check_interval`, PostgreSQL 14+ on Linux) and the next start builds it
again, so a restart never waits for it.

**Major upgrade of PostgreSQL.** The search index depends on the `unaccent` rules, which can change from
one major version to the next. Plimail notices at the next start and rebuilds it in the background, with
search slower until it is done. After changing the PostgreSQL image without a major upgrade (another
base distribution, say), rebuild it by hand: `REINDEX INDEX CONCURRENTLY idx_messages_search_trgm;`.

## Minimal compose

The image is built by `.github/workflows/image.yml` and published as `ghcr.io/selfhostr/plimail`
(tags `latest` and `<version>` on a `v*` release tag, `edge` for `main`). Pin a version.

```yaml
services:
  plimail:
    image: ghcr.io/selfhostr/plimail:latest # TODO: pin an exact version once a release tag exists
    restart: unless-stopped
    stop_grace_period: 30s
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      APP_URL: https://mail.example.com
      SESSION_SECRET: ${SESSION_SECRET:?}
      ENCRYPTION_KEY: ${ENCRYPTION_KEY:?}
      DB_PASSWORD: ${DB_PASSWORD:?}
      DB_HOST: postgres
    ports:
      - "127.0.0.1:3000:3000"

  postgres:
    image: postgres:16
    restart: unless-stopped
    shm_size: 256mb
    environment:
      POSTGRES_USER: mailflow
      POSTGRES_PASSWORD: ${DB_PASSWORD:?}
      POSTGRES_DB: mailflow
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U mailflow -d mailflow"]
      interval: 5s
      retries: 10

volumes:
  pgdata:
```

`.env` next to it:

```
SESSION_SECRET=<openssl rand -hex 32>
ENCRYPTION_KEY=<openssl rand -hex 32>
DB_PASSWORD=<a password>
```

Check the values first with `docker compose run --rm --no-deps -T plimail node dist/server.mjs --check-config`
(prints `config ok`, needs no database). Then run `docker compose up -d`. Migrations are applied at every start; an empty database gets the base schema.
The image's health check is `GET /api/health` on port 3000.

`shm_size: 256mb` raises the container's `/dev/shm` from Docker's 64 MB. PostgreSQL puts the shared memory of
parallel queries and parallel `VACUUM` there; with 64 MB a parallel hash join or the vacuum of a big `messages`
table fails with `could not resize shared memory segment ... No space left on device` (seen on the lab with
250 000 messages). Keep it at least 256 MB; with a raised `work_mem` or `max_parallel_workers_per_gather`, give
it more. An existing deployment only needs the line added and the `postgres` service recreated
(`docker compose up -d postgres`).

Keep `ENCRYPTION_KEY` safe and never change it: it encrypts the stored mail passwords and tokens. Lose it
and every account has to be signed in again (see [`security.md`](security.md)).

## Environment variables

Required: `SESSION_SECRET`, `ENCRYPTION_KEY`, a database (`DATABASE_URL`, or `DB_PASSWORD` with the `DB_*`
variables), and `APP_URL` (when `NODE_ENV=production`, which the image sets). An invalid value stops the
process at start with a message on stderr; values are never printed.

| Variable                                                                                  | Effect                                                                                                                                                          | Default                                                             |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `SESSION_SECRET`                                                                          | Signs session cookies. At least 32 characters.                                                                                                                  | required                                                            |
| `ENCRYPTION_KEY`                                                                          | AES-256-GCM key for stored passwords, tokens and SMTP settings. Exactly 64 hex characters.                                                                      | required                                                            |
| `DATABASE_URL`                                                                            | Full PostgreSQL URL. Wins over the `DB_*` variables.                                                                                                            | none                                                                |
| `DB_HOST`, `DB_PORT`                                                                      | PostgreSQL address.                                                                                                                                             | `postgres`, `5432`                                                  |
| `DB_USER`, `DB_NAME`                                                                      | PostgreSQL user and database.                                                                                                                                   | `mailflow`, `mailflow`                                              |
| `DB_PASSWORD`                                                                             | PostgreSQL password; required without `DATABASE_URL`.                                                                                                           | required                                                            |
| `PG_POOL_MAX`                                                                             | Connections of the PostgreSQL pool (1 to 1000).                                                                                                                 | `10`                                                                |
| `PG_STATEMENT_TIMEOUT_MS`                                                                 | Longest a query may run, in ms; `0` for no limit. Migrations and the search index build are exempt.                                                             | `30000`                                                             |
| `APP_URL`                                                                                 | Public URL, no trailing slash. The WebSocket only accepts browsers from this origin.                                                                            | required in production                                              |
| `PORT`                                                                                    | HTTP listen port.                                                                                                                                               | `3000`                                                              |
| `TRUST_PROXY_HOPS`                                                                        | Number of reverse proxies in front of the API. See below.                                                                                                       | `1`                                                                 |
| `TRUST_PROXY_FROM`                                                                        | Addresses the proxies connect from. See below.                                                                                                                  | any                                                                 |
| `FRONTEND_URL`                                                                            | CORS origin when the frontend is served elsewhere (development).                                                                                                | `APP_URL`, else `http://localhost:5173`                             |
| `NODE_ENV`                                                                                | Only `production` matters: it makes `APP_URL` mandatory. The image sets it.                                                                                     | `production` in the image                                           |
| `PLIMAIL_STATIC_DIR`                                                                      | Directory with the built frontend; empty means the default.                                                                                                     | `public`                                                            |
| `LOG_LEVEL`                                                                               | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`, lowercase; anything else stops the start.                                                       | `info`                                                              |
| `ALLOW_PRIVATE_IMAP_HOSTS`                                                                | `1` or `true` lets accounts use mail servers on private addresses, on the standard ports.                                                                       | off                                                                 |
| `ALLOW_NONSTANDARD_PORTS`                                                                 | `1` or `true` lets accounts use any port (mail, and DAV on a private address).                                                                                  | off                                                                 |
| `IMAP_MAX_PERSISTENT_PER_HOST`                                                            | Accounts per server that keep a permanent (IDLE) connection; the others poll.                                                                                   | unlimited                                                           |
| `IMAP_SYNC_INTERVAL_FLOOR_SECONDS`                                                        | Shortest time between two syncs of an account, in seconds, even past the 120 s of the user setting (the shadow run uses 300).                                   | none                                                                |
| `IMAP_IDLE_PROBE_SECONDS`                                                                 | How often an idling account checks that IDLE really reports new mail (see Troubleshooting). `0` = off.                                                          | `30`                                                                |
| `IMAP_SHARED_CONNECTIONS`                                                                 | Accounts on the same real mailbox share one connection set. `0` gives each its own.                                                                             | on                                                                  |
| `PLIMAIL_BODY_BACKFILL`                                                                   | `1` slowly stores the bodies that a purge or an old sync left empty.                                                                                            | off                                                                 |
| `SMTP_EHLO_NAME`                                                                          | Name announced in the SMTP `EHLO`.                                                                                                                              | host of `APP_URL` if it is a dotted name, else the mailer's default |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`                                                   | Web Push key pair; push is off unless both are set.                                                                                                             | none                                                                |
| `VAPID_SUBJECT`                                                                           | Contact claim in the push token.                                                                                                                                | `APP_URL`, else `mailto:admin@mailflow.local`                       |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                                | OAuth client used to refresh tokens of linked Gmail accounts.                                                                                                   | none                                                                |
| `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MS_TENANT_ID`                                        | Same for Microsoft accounts.                                                                                                                                    | none, none, `common`                                                |
| `INVITE_CATCHUP`                                                                          | `0` or `false` turns off the one-time catch-up of calendar invitations in recent mail after start.                                                              | on                                                                  |
| `PUSH_RELAY_URL`, `PUSH_RELAY_TOKEN`                                                      | Push relay of the native apps (both or neither; https URL, token of 32 characters or more; read only when the VAPID pair is set).                               | none                                                                |
| `DEVICE_TOKEN_TTL_DAYS`, `DEVICE_TOKEN_TTL_ADMIN_DAYS`                                    | Days a native app token is accepted after it was issued, for a user and an admin; the app refreshes it before.                                                  | 90, 30                                                              |
| `DEVICE_MAX_AGE_DAYS`, `DEVICE_MAX_AGE_ADMIN_DAYS`                                        | Days after its sign-in a native app may go on refreshing, for a user and an admin; then it signs in again.                                                      | 365, 90                                                             |
| `BACKUP_MAX_BYTES`                                                                        | Largest backup file a restore accepts, in bytes.                                                                                                                | 50 MiB                                                              |
| `HEALTH_TOKEN`                                                                            | Bearer token (32 characters or more) that unlocks per-account detail on `/api/health`.                                                                          | off                                                                 |
| `UPDATE_CHECK_DISABLED`                                                                   | `1`, `true`, `yes` or `on` turns off the release check (no outbound request).                                                                                   | off                                                                 |
| `UPDATE_CHECK_REPO`                                                                       | `owner/name` queried for the latest release.                                                                                                                    | the project's repository                                            |
| `PLIMAIL_FAVICON_PROVIDER`                                                                | Opt-in `https://` URL of an icon service asked last for a sender's favicon (it learns every sender domain shown); unset or `off` asks the sender's domain only. | off                                                                 |
| `APP_VERSION`, `BUILD_SHA`                                                                | Shown in the admin "about" data.                                                                                                                                | `0.1.0`, none                                                       |
| `AI_PROVIDERS`                                                                            | AI assistant providers offered to users, in order: `ollama`, `openai-compatible`, `mistral`, `anthropic`. See [`CONFIG.md`](CONFIG.md#ai-assistant).            | none: assistant off                                                 |
| `AI_OLLAMA_URL`, `AI_OPENAI_COMPATIBLE_URL`                                               | Your own Ollama or OpenAI-compatible server; without it each user gives an `https` address.                                                                     | none                                                                |
| `AI_OPENAI_COMPATIBLE_LOCAL`                                                              | `1` or `true` shows that OpenAI-compatible server as local.                                                                                                     | off                                                                 |
| `AI_OLLAMA_MODEL`, `AI_OPENAI_COMPATIBLE_MODEL`, `AI_MISTRAL_MODEL`, `AI_ANTHROPIC_MODEL` | Model used when a user leaves the model empty.                                                                                                                  | see `CONFIG.md`                                                     |
| `AI_TIMEOUT_SECONDS`                                                                      | Longest provider call, 5 to 600 seconds.                                                                                                                        | `120`                                                               |
| `AI_RUNS_PER_HOUR`                                                                        | Assistant requests per user per hour, 1 to 100000.                                                                                                              | `60`                                                                |

Plimail needs a direct connection to PostgreSQL, or PgBouncer in `session` pooling mode. `transaction`
and `statement` modes are not supported: the background search index build holds an advisory lock and
session settings on its connection, and is stopped by cancelling its own server process, which only works
when the client keeps the same server connection. Behind PgBouncer, also set `PG_STATEMENT_TIMEOUT_MS=0`
(or add `statement_timeout` to its `ignore_startup_parameters`): the timeout is sent as a startup
parameter, which PgBouncer refuses otherwise. Either way the queries then run without that timeout:
PgBouncer drops an ignored parameter silently. Set `statement_timeout` on the PostgreSQL role instead
(`ALTER ROLE ... SET statement_timeout = '30s'`) to keep one; migrations and the search index build
still lift it.

Safeguard switches for trial runs on a copy of real data (`SMTP_DISABLED`, `IMAP_READ_ONLY`,
`CALDAV_READ_ONLY`, `CARDDAV_READ_ONLY`, `SIEVE_READ_ONLY`, `OAUTH_REFRESH_DISABLED`, `PUSH_DISABLED`) are not
needed in normal use. They all fail closed (any value but empty, `0` or `false` turns them on; `IMAP_READ_ONLY`
also turns Web Push and Sieve writes off). Write `1`. See [`CONFIG.md`](CONFIG.md#boolean-switches).

`PLIMAIL_CHECK_CONFIG` (`1` or `true`) is the same as `--check-config`; `cutover` and `shadow` select
`--check-config=cutover` and `--check-config=shadow`. The check prints a `warning:` line on
stderr for a variable that looks like a typo of a known one (`SMTP_DISABELD`) or an unknown `PLIMAIL_*` name; it
never changes the exit code.

## Reverse proxy and `TRUST_PROXY_HOPS`

The proxy terminates TLS and forwards to port 3000, including WebSocket upgrades on `/ws`. It must send
`X-Forwarded-For` and `X-Forwarded-Proto`: the backend uses them for the client address and to decide that
the browser used HTTPS (the `Secure` cookie flag, the CSP `connect-src`, and `Strict-Transport-Security`,
which is only sent when the proxy says HTTPS).

`TRUST_PROXY_HOPS` is the number of proxies between the browser and the API:

- `1` (default): one proxy. Publish the port on `127.0.0.1` or a private network only. Otherwise a client can
  reach the port directly and forge its address and the HTTPS decision.
- `2`: for instance a tunnel or CDN in front of your own proxy.
- `0`: browsers connect to the backend directly (plain HTTP, LAN only).

Only a whole number is accepted (`true`, `-1`, `1.5`, `loopback` stop the process). Unset or empty means `1`.

When the port has to stay open to other machines (the proxy runs on another host of the LAN), set
`TRUST_PROXY_FROM` to the proxy's address or range (`192.168.1.10`, `10.0.0.0/8`, comma separated): the
backend then reads `X-Forwarded-For` only on connections from there, and counts anyone else by their own
address.

Example, Caddy:

```
mail.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

## Backups

### From the admin settings

Settings > Admin > Backup downloads a `plimail-backup` file of the setup: users and their preferences, mail
accounts, signatures, rules, calendars, contacts, PGP keys, scheduled messages and system settings. The
mail itself is not in it: it syncs again from the IMAP servers. Passwords and keys are encrypted with a
passphrase you choose (at least 12 characters), not with `ENCRYPTION_KEY`, so the file restores on another
instance. Passkeys are not carried: users add them again. A restore replaces the whole setup of the
instance after a dry run that shows what it will do. Uploads are limited to `BACKUP_MAX_BYTES` (50 MiB by
default). Format and rules: `specs/api/admin.md#backup-format`.

### The database

All state is in PostgreSQL (accounts, cached mail headers and bodies, sessions, settings). Back up the
database and your `.env` (the `ENCRYPTION_KEY` in particular: a dump is useless without it).

```bash
docker compose exec -T postgres pg_dump -U mailflow -Fc mailflow > backup-$(date +%Y%m%d).dump
```

Restore into an empty database with `pg_restore` (stop `plimail` first):

```bash
docker compose exec -T postgres pg_restore -U mailflow -d mailflow --no-owner < backup.dump
```

The mail itself stays on your IMAP servers; the database is a cache plus your settings.
TODO: document restoring over a non-empty database (no script in this repository covers it).

## Updating

```bash
docker compose pull plimail
docker compose up -d plimail
docker compose logs -f plimail
```

Take a dump first (migrations run at start and are not reversible in practice). Check
`curl -fsS http://127.0.0.1:3000/api/health` afterwards. Going back means pinning the previous image tag
again; do not `pg_restore` over data newer than the dump.

Coming from the old plimail/MailFlow backend: see [`migrating.md`](migrating.md).
On such a database the start checks the old backend's `schema_migrations` first and refuses a database older than
the one it was built against, naming the missing migrations: upgrade the old backend and start it once, then
switch. `--check-config=schema` runs that check alone (read only).

## `stop_grace_period`

Set `stop_grace_period: 30s` on `plimail`. On SIGTERM the backend delivers held ("undo send") messages at
once, lets scheduled sends finish, closes the HTTP server and the database pool, and exits after 28 seconds
at the latest. Docker's default of 10 seconds would kill the process in the middle of that and could lose a
send that was still being held.

A stop during the first search index build (minutes on a large mailbox) cancels the build at once
(`pg_cancel_backend` on its connection) and logs `search index build stopped: the next start resumes it`; the
index it left unfinished is dropped and built again at the next start.

A crash (an uncaught exception or an unhandled promise rejection) is logged at `fatal` and runs the same
stop, then the process exits with code 1, so the restart policy brings it back.

## Troubleshooting

### New mail shows up late although the account is "idle"

plimail keeps one IMAP IDLE connection per account, so new mail should appear within a second or two. If it
appears only after up to 30 seconds (or at the next sync interval) while the account health still says
`idle`, the mail server is not pushing it. plimail checks for this: every `IMAP_IDLE_PROBE_SECONDS` (30 by
default) it compares `STATUS INBOX` on a pooled connection that is already open and idle with what IDLE
announced. The check never opens a connection and never keeps one open by itself: when the account has no
idle pooled connection (nothing used it for about 4 minutes), that check is skipped. A miss logs a warning
with `"signal":"idle_deaf"` ("IDLE missed new mail"), counts in the account's engine health (`idleProbe.misses`)
and fetches the mail at once.

With Dovecot the usual cause is the inotify limit. Dovecot watches each mailbox with an inotify instance per
IMAP process; when the user it runs as (often uid 1000, shared with every other process of that uid on the
host, containers included) has used up `fs.inotify.max_user_instances` (128 on many distributions), it logs

```
Warning: Inotify instance limit for user 1000 (UID vmail) exceeded, disabling. Increase /proc/sys/fs/inotify/max_user_instances
```

and falls back to looking at the mailbox on its own every 30 seconds. Raise the limits on the host that runs
Dovecot (they are per host, not per container):

```bash
sysctl fs.inotify.max_user_instances fs.inotify.max_user_watches   # current values
sudo sysctl -w fs.inotify.max_user_instances=1024
sudo sysctl -w fs.inotify.max_user_watches=524288
# keep them across reboots
printf 'fs.inotify.max_user_instances = 1024\nfs.inotify.max_user_watches = 524288\n' | sudo tee /etc/sysctl.d/60-inotify.conf
```

Then restart Dovecot (new IMAP processes pick up an instance). Each idling IMAP session needs one instance,
so count at least one per connected plimail account plus your other mail clients. Other servers that never
push new mail show the same warning; plimail still gets the mail through this check and the sync interval.

### No notification on the Android app

A phone gets new mail only when every link below is in place; the API logs which push it does at start
(`push off`, `push to browsers only`, or `push to browsers and to the native apps through the relay`).

1. **A Firebase project.** Create one, add an Android app with the package `io.selfhostr.plimail`, and keep
   its four client values (project id, application id `1:...:android:...`, API key, sender id). They are not
   secrets (every APK carries them).
2. **An app built with it.** Without `plimail.fcm.*` the APK has no push at all and Réglages > Notifications
   says "Cette version de l'app ne reçoit pas de notifications push". Locally, put the four values in
   `~/.gradle/gradle.properties` (`apps/android/README.md`, Push). The CI APK (`android-debug-apk`) carries
   them when the repository variables `PLIMAIL_FCM_PROJECT_ID`, `PLIMAIL_FCM_APPLICATION_ID`,
   `PLIMAIL_FCM_API_KEY` and `PLIMAIL_FCM_SENDER_ID` are set.
3. **The push relay**, reachable over HTTPS on port 443 at a public address (the instance refuses to push to
   a private one): `docker build --target push-relay .`, configured from
   [`apps/push-relay/relay.env.example`](../apps/push-relay/relay.env.example), with the service account JSON
   of the same Firebase project (`FCM_SERVICE_ACCOUNT_FILE`) and this instance's token hash in
   `RELAY_INSTANCES`.
4. **The instance**: `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (`npx web-push generate-vapid-keys`), then
   `PUSH_RELAY_URL` (the relay's origin) and `PUSH_RELAY_TOKEN` (the token whose hash the relay lists). Without
   them the app says "Le serveur n'envoie pas encore de notifications push".
5. **On the phone**: Réglages > Notifications > "Sur ce téléphone" (off by default), and allow notifications
   when Android asks. The account must not be muted on the same screen, and only INBOX notifies unless the
   account's notified folders say otherwise.
