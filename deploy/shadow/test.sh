#!/usr/bin/env bash
# Exercises start.sh, compare.sh and stop.sh against a throwaway source database (the schema of
# packages/core/test/schema.sql, no account: nothing connects to any mail server). Needs docker and the
# shadow image: PLIMAIL_TAG=<tag> (plimail-ts:<tag>, default shadow). NOGUARD_TAG=<tag> adds the case of
# an image that does not print the guard lines (an image without the real mail engine).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
W=$(mktemp -d)
src=shadowtest-src-$$
export COMPOSE_PROJECT_NAME=shadowtest$$ SHADOW_PORT=${SHADOW_PORT:-28098} SHADOW_DB_PORT=${SHADOW_DB_PORT:-25498}
export SOURCE_CONTAINER=$src ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000
export SESSION_SECRET=shadow-test-session-secret-0123456789
export PLIMAIL_TAG=${PLIMAIL_TAG:-shadow} SHADOW_LOG_DIR=$W
# Whatever a local .env says, these are the test's (an empty value keeps the .env one out).
export OLD_DATABASE_URL='' SOURCE_DB_USER='' SOURCE_DB_NAME='' KEYS_FROM_CONTAINER=''
cleanup() {
  SHADOW_OVERRIDE='' "$here/stop.sh" >/dev/null 2>&1 || true
  docker rm -f "$src" >/dev/null 2>&1 || true
  rm -f "$W"/*.yml "$W"/compare.log && rmdir "$W"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }
left() { docker ps -a -q -f "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" | wc -l; }
volume() { docker volume ls -q -f "name=${COMPOSE_PROJECT_NAME}_shadow-db" | wc -l; }

docker run -d --name "$src" -e POSTGRES_USER=mailflow -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=mailflow postgres:16-alpine >/dev/null
for _ in $(seq 60); do docker exec "$src" pg_isready -h 127.0.0.1 -U mailflow -d mailflow >/dev/null 2>&1 && break; sleep 1; done
docker exec -i "$src" psql -q -U mailflow -d mailflow -v ON_ERROR_STOP=1 <"$repo/packages/core/test/schema.sql" >/dev/null

# Runs start.sh with an extra compose file (or none); prints its output, returns its status.
start_with() {
  local body=$1 f=''
  if [ -n "$body" ]; then f=$W/override-$RANDOM.yml; printf '%s\n' "$body" >"$f"; fi
  SHADOW_OVERRIDE=$f "$here/start.sh" 2>&1
}
refused() { # name, expected step, override
  local out
  if out=$(start_with "$3"); then fail "$1: started"; fi
  grep -q 'REFUSED' <<<"$out" || fail "$1: no refusal: $out"
  [ "$2" != config ] || ! grep -q '2/5' <<<"$out" || fail "$1: dumped before refusing"
  [ "$2" != running ] || grep -q '4/5' <<<"$out" || fail "$1: refused before the running check"
  [ "$(left)" = 0 ] && [ "$(volume)" = 0 ] || fail "$1: not torn down"
  ok "$1: $(grep -o 'REFUSED.*' <<<"$out")"
}

for g in IMAP_READ_ONLY SMTP_DISABLED CALDAV_READ_ONLY; do
  refused "$g removed" config "services: {api: {environment: {$g: !reset null}}}"
  refused "$g=0" config "services: {api: {environment: {$g: \"0\"}}}"
done
refused "api on 0.0.0.0" config "services: {api: {ports: !override [\"0.0.0.0:$SHADOW_PORT:3000\"]}}"
refused "process started without IMAP_READ_ONLY" running \
  'services: {api: {entrypoint: ["env", "-u", "IMAP_READ_ONLY", "node", "dist/server.mjs"]}}'
if [ -n "${NOGUARD_TAG:-}" ]; then
  refused "image $NOGUARD_TAG that ignores the guards" running "services: {api: {image: \"plimail-ts:$NOGUARD_TAG\"}}"
fi

out=$(start_with '') || fail "clean start refused: $out"
grep -q 'shadow running' <<<"$out" || fail "no running line: $out"
ok "all guards set: started"
if out=$(start_with ''); then fail "second start: $out"; fi
grep -q 'already there' <<<"$out" && [ "$(left)" -ge 3 ] || fail "second start: $out"
ok "second start refused, the running shadow kept"
out=$("$here/compare.sh" 2>&1) || fail "compare: $out"
grep -q 'RESULT: SAME' <<<"$out" || fail "compare: $out"
ok "compare: same"
"$here/stop.sh" >/dev/null 2>&1
[ "$(left)" = 0 ] && [ "$(volume)" = 0 ] || fail "stop left something"
ok "stop: containers and copy removed"
