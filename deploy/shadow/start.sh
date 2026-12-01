#!/usr/bin/env bash
# Starts the shadow run: a fresh read-only pg_dump of the old database restored into the shadow's own
# postgres, the new backend on it (loopback only), then the 15-minute compare loop. Refuses, and tears
# everything down, unless IMAP_READ_ONLY, SMTP_DISABLED and CALDAV_READ_ONLY are 1:
#   1. in the created api container, before anything runs or any dump is taken;
#   2. in the running process (/proc/1/environ), with the boot lines the image prints for IMAP and SMTP.
# Settings: env.example. Usage: USAGE.txt.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
load_env
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-120}
IMAGE=plimail-ts:${PLIMAIL_TAG:-shadow}

source_db
if [ -n "${KEYS_FROM_CONTAINER:-}" ]; then
  [ -n "${ENCRYPTION_KEY:-}" ] || ENCRYPTION_KEY=$(container_env "$KEYS_FROM_CONTAINER" ENCRYPTION_KEY)
  [ -n "${SESSION_SECRET:-}" ] || SESSION_SECRET=$(container_env "$KEYS_FROM_CONTAINER" SESSION_SECRET)
fi
[ -n "${ENCRYPTION_KEY:-}" ] && [ -n "${SESSION_SECRET:-}" ] ||
  die "ENCRYPTION_KEY and SESSION_SECRET are needed (prod's values, or KEYS_FROM_CONTAINER)"
export ENCRYPTION_KEY SESSION_SECRET
old_database_url
docker image inspect "$IMAGE" >/dev/null 2>&1 || die "image $IMAGE not found: docker build -t $IMAGE . (repo root)"
[ -z "$(compose ps -a -q)" ] || die "a shadow run is already there: ./stop.sh first"

ok=0
teardown() {
  [ "$ok" = 1 ] && return
  say "tearing the shadow down (its copy of the database included)"
  compose down -v --remove-orphans >/dev/null 2>&1 || true
}
trap teardown EXIT

say "1/5 creating the containers (nothing runs yet)"
out=$(compose create db api 2>&1) || die "docker compose create failed: $(tail -n 3 <<<"$out")"
api=$(compose ps -a -q api)
bad=$(missing_guards "$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$api")")
[ -z "$bad" ] || die "REFUSED, in the api container's configuration: $(oneline <<<"$bad")"
bind=$(docker inspect -f '{{range $p, $b := .HostConfig.PortBindings}}{{range $b}}{{.HostIp}} {{end}}{{end}}' "$api")
for ip in $bind; do [ "$ip" = 127.0.0.1 ] || die "REFUSED, the api is published on $ip, not loopback only"; done

say "2/5 copying $SRC_DB from $SOURCE_CONTAINER (pg_dump, read-only session)"
compose --progress quiet start db
# Over TCP: the first-boot init server answers on the socket only, then restarts.
for _ in $(seq 60); do compose exec -T db pg_isready -h 127.0.0.1 -U plimail -d plimail >/dev/null 2>&1 && break; sleep 1; done
docker exec -e PGOPTIONS='-c default_transaction_read_only=on' "$SOURCE_CONTAINER" \
  pg_dump -Fc --no-owner --no-acl -U "$SRC_USER" -d "$SRC_DB" |
  compose exec -T db pg_restore -U plimail -d plimail --no-owner --no-acl --exit-on-error --single-transaction ||
  die "dump or restore failed"
# No SMTP server left in the copy: nothing can be sent even by mistake.
compose exec -T db psql -q -U plimail -d plimail -v ON_ERROR_STOP=1 -c 'UPDATE email_accounts SET smtp_host = NULL' >/dev/null
counts=$(compose exec -T db psql -At -U plimail -d plimail -c \
  "SELECT (SELECT count(*) FROM email_accounts) || ' accounts, ' || (SELECT count(*) FROM messages) || ' messages'")
say "    copied: $counts"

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
bad=$(missing_guards "$(docker exec "$api" cat /proc/1/environ | tr '\0' '\n')")
logs=$(docker logs "$api" 2>&1)
grep -qF "$GUARD_LOG_IMAP" <<<"$logs" || bad+=$'\n'"the api did not log \"$GUARD_LOG_IMAP\""
grep -qF "$GUARD_LOG_SMTP" <<<"$logs" || bad+=$'\n'"the api did not log \"$GUARD_LOG_SMTP\""
bad=$(sed '/^$/d' <<<"$bad")
[ -z "$bad" ] || die "REFUSED, in the running api: $(oneline <<<"$bad")"

say "5/5 starting the compare loop (every 15 min into $HERE/compare.log)"
out=$(compose up -d compare 2>&1) || die "compare loop not started: $(tail -n 3 <<<"$out")"

ok=1
say "shadow running: api http://127.0.0.1:$SHADOW_PORT, copy 127.0.0.1:$SHADOW_DB_PORT"
say "guards: IMAP_READ_ONLY=1 SMTP_DISABLED=1 CALDAV_READ_ONLY=1 (checked in the running process)"
say "next: ./compare.sh (one comparison now), tail -f compare.log, ./stop.sh when done"
