# Migrating from the old backend

The old backend (Node/Express with Redis) and the new one share the same PostgreSQL schema, the same
`ENCRYPTION_KEY` format and the same cookie name, so the switch is an image change on the same database.
The scripts are in [`deploy/cutover/`](../deploy/cutover) and expect this layout, run from the compose
directory (or with `PLIMAIL_DIR` set):

- `docker-compose.yml` plus `docker-compose.override.yml`, whose `services.plimail.image` is the pin the
  scripts change;
- a service `postgres` with user and database `mailflow`;
- health at `http://127.0.0.1:8097/api/health` (`HEALTH_URL` overrides it).

If your layout differs, the scripts refuse to guess and stop. The steps below can be done by hand.

## Before

1. Pull the new image on the host ahead of time (`docker pull <image>`) and note its digest.
2. Check `.env`:
   - `APP_URL` is set. The new image exits at start without it when `NODE_ENV=production`.
   - `TRUST_PROXY_HOPS` is empty or a whole number (`true` and the like stop the process).
   - `ENCRYPTION_KEY` is the old one, unchanged, or stored passwords and tokens become unreadable.
   - `SESSION_SECRET` is at least 32 characters. It may differ from the old one (sessions are dropped anyway).
   - `LOG_LEVEL`, if set, is lowercase.
   - Variables the new backend no longer reads (`REDIS_URL`, `TLS_PORT`, `TLS_CERT_DIR`, `HTTP_PORT`,
     `HTTPS_PORT`) are harmless. See [`CONFIG.md`](CONFIG.md#differences-from-the-old-backend).
3. Tell users what changes (below).
4. Rehearse: `deploy/cutover/cutover.sh --dry-run <new-image>` and read every line.

## Cutover

```bash
cd <compose directory>
/path/to/plimail/deploy/cutover/cutover.sh <new-image>
```

The script:

1. refuses when the compose directory has uncommitted changes (`--allow-dirty` overrides), when
   `services.plimail.image` is missing from the override, or when `postgres` is not running;
2. runs a preflight: the new image is started once with the service's environment and no network, and must
   get past its configuration checks (it then stops on the database). A bad `.env` stops here with the
   image's message and nothing has changed;
3. dumps the database: `pg_dump -U mailflow -Fc mailflow` into `backups/pre-cutover-<stamp>.dump`
   (mode 600);
4. saves the override as `backups/override-pre-cutover-<stamp>.yml`;
5. sets the image and runs `docker compose up -d --no-deps plimail` (postgres and redis stay as they are);
6. waits up to `HEALTH_TIMEOUT` seconds (default 120) for the health URL, and rolls back by itself if it
   never answers.

Once the old backend is stopped, any failure (a failing command, Ctrl-C, SIGTERM, or SIGHUP when the SSH
session drops) also rolls back by itself with `rollback.sh` (preferences included), so production is never
left stopped. The rollback runs in its own session and writes `backups/rollback-<stamp>.log`. Run the cutover
inside `tmux` or `screen` anyway, so that a dropped connection interrupts nothing.

Already on that image, it only re-checks health. After a good cutover: sign in, open each account, check
the folder counts, send yourself a test mail and receive it, open the calendar, and watch
`docker compose logs -f plimail` for a while (fatal errors, authentication failures, reconnect loops).

The old backend keeps serving while the dump runs, so downtime is a few seconds.

TODO: the preflight and `--no-deps` described above are on `origin/noe/cutover-rehearsal`, not yet on
`main`; check `deploy/cutover/USAGE.txt` on the branch you deploy from.

## Everyone signs in again

The old backend kept sessions in Redis, the new one keeps them in PostgreSQL. Existing sessions are not
carried over: every user is signed out once and signs in again (password, then TOTP if enabled). Stored
mail accounts are not affected. Sessions then last 7 days without use.

## Port 443 on the LAN

The old backend could also serve HTTPS itself (`TLS_PORT`, `TLS_CERT_DIR`, published as `HTTPS_PORT`). The
new one serves plain HTTP only. After the cutover anything that used `https://<host>:443` directly on the
LAN no longer answers. Use the URL of your reverse proxy or tunnel instead (it still reaches the same HTTP
port), or terminate TLS in a proxy. See [`self-hosting.md`](self-hosting.md#reverse-proxy-and-trust_proxy_hops).

## Rollback

```bash
/path/to/plimail/deploy/cutover/rollback.sh            # newest saved override
/path/to/plimail/deploy/cutover/rollback.sh backups/override-pre-cutover-<stamp>.yml
```

It puts the saved override back, runs `docker compose up -d` (with `--no-deps` on the branch above) and
waits for health. `--dry-run` prints the commands.

- The data is not restored: the old backend reads what the new one wrote, and the rehearsal checked both
  directions. Users sign in again (USAGE.txt: "sign in again").
- Before starting the new backend again after a rollback, run `TRUNCATE sessions;` in its database: the old
  backend keeps sessions in Redis and never touches the `sessions` table, so a password changed or reset
  meanwhile would not have ended the new backend's old sessions (see `docs/GATES.md`, rollback notes).
- The dump is for a manual `pg_restore` in a real disaster. Never restore it over newer data.
- Keep `backups/` for at least a week after the switch.
- The old backend ignores the search functions and the four search indexes the new one adds; they only
  cost on writes. Once you stay on the old backend for good, drop the indexes (the functions and the
  `unaccent` extension are harmless):

  ```sql
  DROP INDEX CONCURRENTLY IF EXISTS idx_messages_search_trgm;
  DROP INDEX CONCURRENTLY IF EXISTS idx_messages_search_order;
  DROP INDEX CONCURRENTLY IF EXISTS idx_messages_search_subject;
  DROP INDEX CONCURRENTLY IF EXISTS idx_messages_search_from;
  ```

  The other way round, keep the old backend's search indexes (`idx_messages_search_vector` and the
  `*_trgm` indexes on sender and subject) for as long as a return to it is possible.

## Rehearsal

`deploy/cutover/test.sh` exercises both scripts against a throwaway stack (needs Docker).
`deploy/cutover/rehearsal/run.sh <copy of the production docker-compose.yml> <old image> <new image>`
(branch `origin/noe/cutover-rehearsal`) rehearses the whole thing on the production layout with the lab.
