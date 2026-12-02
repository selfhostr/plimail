#!/usr/bin/env bash
# Starts the shadow run: a fresh read-only pg_dump of the old database restored into the shadow's own
# postgres, the new backend on it (loopback only), then the 15-minute compare loop. Refuses, and tears
# everything down, unless:
#   0. OLD_DATABASE_URL's role cannot write (no superuser: a pg_read_all_data role);
#   1. in the created containers, before anything runs or any dump is taken: IMAP_READ_ONLY,
#      SMTP_DISABLED, CALDAV_READ_ONLY, PUSH_DISABLED, OAUTH_REFRESH_DISABLED, SIEVE_READ_ONLY and
#      CARDDAV_READ_ONLY are 1, api and db sit
#      on the project network alone and publish on [127.0.0.1] only, and the api's DATABASE_URL is the
#      copy's; and, still before anything runs, the image itself, offline (--network none, under a
#      timeout): `node dist/server.mjs --check-config=shadow` with the created api's environment prints
#      `config ok`, and its bundle holds the boot line of each switch;
#   4. in the running process: the same switches in the environ of `node dist/server.mjs`, the boot
#      line of each, and `--check-config=shadow` again, in the api container, under a timeout.
# Settings: env.example. Usage: USAGE.txt.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
load_env
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-120}
PROBE_TIMEOUT=${PROBE_TIMEOUT:-30}
IMAGE=plimail-ts:${PLIMAIL_TAG:-shadow}

source_db
if [ -z "${ENCRYPTION_KEY:-}" ] && [ -n "${KEYS_FROM_CONTAINER:-}" ]; then
  ENCRYPTION_KEY=$(container_env "$KEYS_FROM_CONTAINER" ENCRYPTION_KEY)
fi
[ -n "${ENCRYPTION_KEY:-}" ] || die "ENCRYPTION_KEY is needed (prod's value, or KEYS_FROM_CONTAINER)"
# Generated for this run: nothing of prod's but the encryption key.
SESSION_SECRET=$(random_hex) SHADOW_DB_PASSWORD=$(random_hex) HEALTH_TOKEN=$(random_hex)
export ENCRYPTION_KEY SESSION_SECRET SHADOW_DB_PASSWORD HEALTH_TOKEN SKIP_ACCOUNTS=''
old_database_url
docker image inspect "$IMAGE" >/dev/null 2>&1 || die "image $IMAGE not found: docker build -t $IMAGE . (repo root)"
[ -z "$(compose ps -a -q)" ] || die "a shadow run is already there: ./stop.sh first"
bad=$(compare_role_problems)
[ -z "$bad" ] || die "REFUSED, the compare role could write to the old database: $(oneline <<<"$bad")"

[ -z "${SHADOW_OVERRIDE:-}" ] ||
  say "WARNING: SHADOW_OVERRIDE=$SHADOW_OVERRIDE adds a compose file; meant for test.sh and the lab only, never a real run"

ok=0
teardown() {
  [ "$ok" = 1 ] && return
  say "tearing the shadow down (its copy of the database included)"
  compose down -v --remove-orphans >/dev/null 2>&1 || true
}
trap teardown EXIT

say "1/5 creating the containers and checking the image offline (nothing runs yet)"
out=$(compose create db api 2>&1) || die "docker compose create failed: $(tail -n 3 <<<"$out")"
api=$(compose ps -a -q api)
db=$(compose ps -a -q db)
env=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$api")
bad=$(missing_guards "$env"; network_problems "$api" api; network_problems "$db" db)
want="postgres://plimail:$SHADOW_DB_PASSWORD@db:5432/plimail"
grep -qxF "DATABASE_URL=$want" <<<"$env" ||
  bad+=$'\n'"the api's DATABASE_URL is not the copy's [$(sed -n 's/^DATABASE_URL=//p' <<<"$env" | sed 's#//[^@]*@#//***@#')]"
[ -z "$(sed '/^$/d' <<<"$bad")" ] || die "REFUSED, in the created containers: $(oneline <<<"$bad")"

# The image's own verdict, before anything runs: no network, so an image without the shadow mode (which
# would start a full server) can reach nothing, and a timeout, so it cannot hang start.sh.
# The created api's own image (by id), whatever compose resolved it to.
image=$(docker inspect -f '{{.Image}}' "$api")
probe="${COMPOSE_PROJECT_NAME:-plimail-shadow}-probe-$$"
offline() {
  local rc=0
  timeout "$PROBE_TIMEOUT" docker run --rm --name "$probe" --network none "$@" || rc=$?
  docker rm -f "$probe" >/dev/null 2>&1 || true
  return "$rc"
}
# Exit 0 and `config ok` as the last line: an image without the shadow mode gives neither.
if ! check=$(offline --env-file <(printf '%s\n' "$env") --entrypoint node "$image" dist/server.mjs --check-config=shadow 2>&1) ||
  [ "$(sed '/^$/d' <<<"$check" | tail -n 1)" != 'config ok' ]; then
  bad+=$'\n'"node dist/server.mjs --check-config=shadow failed offline in the api image: $(tail -n 3 <<<"$check")"
fi
# shellcheck disable=SC2016 # expanded by the image's sh
missing=$(offline --entrypoint sh "$image" -c 'for l; do grep -qsF "$l" dist/*.mjs || printf "%s\n" "$l"; done' sh \
  "${GUARD_LOGS[@]}" 2>&1) || bad+=$'\n'"could not read the bundle of the api image: $(tail -n 1 <<<"$missing")"
while IFS= read -r line; do
  [ -z "$line" ] || bad+=$'\n'"the api image does not have the boot line \"$line\""
done <<<"$missing"
[ -z "$(sed '/^$/d' <<<"$bad")" ] || die "REFUSED, the image: $(oneline <<<"$bad")"

say "2/5 copying $SRC_DB from $SOURCE_CONTAINER (pg_dump, read-only session)"
compose --progress quiet start db
# Over TCP: the first-boot init server answers on the socket only, then restarts.
for _ in $(seq 60); do compose exec -T db pg_isready -h 127.0.0.1 -U plimail -d plimail >/dev/null 2>&1 && break; sleep 1; done
docker exec -e PGOPTIONS='-c default_transaction_read_only=on' "$SOURCE_CONTAINER" \
  pg_dump -Fc --no-owner --no-acl -U "$SRC_USER" -d "$SRC_DB" |
  compose exec -T db pg_restore -U plimail -d plimail --no-owner --no-acl --exit-on-error --single-transaction ||
  die "dump or restore failed"
sql() { compose exec -T db psql -XAtq -U plimail -d plimail -v ON_ERROR_STOP=1 -c "$1"; }
# Nothing can be sent from the copy, even by mistake: no SMTP server, no system mail settings.
sql 'UPDATE email_accounts SET smtp_host = NULL' >/dev/null
sql "DELETE FROM system_settings WHERE key = 'system_email_config'" >/dev/null
# OAuth accounts: the copy's access tokens expire within the hour and the shadow does not refresh them,
# so they would only show up as errors. Left off, and out of the comparison.
SKIP_ACCOUNTS=$(sql "SELECT string_agg(id::text, ',') FROM email_accounts WHERE oauth_provider IS NOT NULL AND enabled IS NOT FALSE")
sql 'UPDATE email_accounts SET enabled = false WHERE oauth_provider IS NOT NULL' >/dev/null
export SKIP_ACCOUNTS
say "    copied: $(sql "SELECT (SELECT count(*) FROM email_accounts) || ' accounts, ' || (SELECT count(*) FROM messages) || ' messages'")"
[ -z "$SKIP_ACCOUNTS" ] ||
  say "    $(tr ',' '\n' <<<"$SKIP_ACCOUNTS" | grep -c .) OAuth account(s) left off and not compared: $SKIP_ACCOUNTS"

say "3/5 starting the api ($IMAGE)"
compose --progress quiet start api
[ "$(compose ps -q api)" = "$api" ] || die "the api container is not the one that was checked"
end=$((SECONDS + HEALTH_TIMEOUT))
until curl -fsS -m 5 -o /dev/null "http://127.0.0.1:$SHADOW_PORT/api/health" 2>/dev/null; do
  [ "$(docker inspect -f '{{.State.Running}}' "$api")" = true ] || die "the api stopped: $(docker logs --tail 5 "$api" 2>&1)"
  [ "$SECONDS" -lt "$end" ] || die "no health on :$SHADOW_PORT after ${HEALTH_TIMEOUT}s"
  sleep 2
done

say "4/5 checking the guards in the running api"
# The environ of the server itself, not of tini at PID 1: `tini -- env -u X node ...` must not pass.
# shellcheck disable=SC2016 # expanded by the container's sh
if environ=$(timeout "$PROBE_TIMEOUT" docker exec "$api" sh -c '
  for d in /proc/[0-9]*; do
    [ "$(tr "\0" " " <"$d/cmdline" 2>/dev/null)" = "node dist/server.mjs " ] && { tr "\0" "\n" <"$d/environ"; exit 0; }
  done
  exit 1' 2>/dev/null); then
  bad=$(missing_guards "$environ")
else
  bad="no node dist/server.mjs process in the api container"
fi
logs=$(docker logs "$api" 2>&1)
for line in "${GUARD_LOGS[@]}"; do
  grep -qF "$line" <<<"$logs" || bad+=$'\n'"the api did not log \"$line\""
done
# Defence in depth: the same verdict in the running container (the image passed it offline in step 1).
if ! check=$(timeout "$PROBE_TIMEOUT" docker exec "$api" node dist/server.mjs --check-config=shadow 2>&1) ||
  [ "$(sed '/^$/d' <<<"$check" | tail -n 1)" != 'config ok' ]; then
  bad+=$'\n'"node dist/server.mjs --check-config=shadow failed in the api: $(tail -n 3 <<<"$check")"
fi
[ -z "$(sed '/^$/d' <<<"$bad")" ] || die "REFUSED, in the running api: $(oneline <<<"$bad")"

say "5/5 starting the compare loop (every 15 min into ${SHADOW_LOG_DIR:-$HERE}/compare.log)"
out=$(compose up -d --no-recreate compare 2>&1) || die "compare loop not started: $(tail -n 3 <<<"$out")"
[ "$(compose ps -q api)" = "$api" ] || die "the api container was replaced"

ok=1
say "shadow running: api http://127.0.0.1:$SHADOW_PORT, copy 127.0.0.1:$SHADOW_DB_PORT"
say "checked in the running process: $(printf '%s=1 ' "${GUARDS[@]}")with their boot lines, --check-config=shadow ok"
say "next: ./compare.sh (one comparison now), tail -f compare.log, ./stop.sh when done"
