#!/usr/bin/env bash
# Exercises start.sh, compare.sh and stop.sh against a throwaway source database (the schema of
# packages/core/test/schema.sql, one OAuth account that stays off, no mail account: nothing connects to
# any mail server). Needs docker and the shadow image: PLIMAIL_TAG=<tag> (plimail-ts:<tag>, default
# shadow). NOGUARD_TAG=<tag> adds the case of an image that does not print every guard line.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
W=$(mktemp -d)
src=shadowtest-src-$$
export SHADOW_PROJECT=shadowtest$$ SHADOW_PORT=${SHADOW_PORT:-28098} SHADOW_DB_PORT=${SHADOW_DB_PORT:-25498}
export SOURCE_CONTAINER=$src ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000
export COMPARE_DB_USER=shadow_ro COMPARE_DB_PASSWORD=ro-pass
export PLIMAIL_TAG=${PLIMAIL_TAG:-shadow} SHADOW_LOG_DIR=$W
# Whatever a local .env says, these are the test's (an empty value keeps the .env one out).
export OLD_DATABASE_URL='' SOURCE_DB_USER='' SOURCE_DB_NAME='' KEYS_FROM_CONTAINER=''
cleanup() {
  # the stand-in prod stacks first: stop.sh refuses while one sits in the shadow project
  for p in "shadowprod$$" "$SHADOW_PROJECT"; do
    [ ! -f "$W/prod/compose.yml" ] || docker compose -p "$p" -f "$W/prod/compose.yml" down >/dev/null 2>&1 || true
  done
  SHADOW_OVERRIDE='' "$here/stop.sh" >/dev/null 2>&1 || true
  docker rm -f "$src" >/dev/null 2>&1 || true
  rm -rf "$W/prod"
  rm -f "$W"/*.yml "$W"/compare.log "$W"/compare-manual.log && rmdir "$W"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }
left() { docker ps -a -q -f "label=com.docker.compose.project=$SHADOW_PROJECT" | wc -l; }
volume() { docker volume ls -q -f "name=${SHADOW_PROJECT}_shadow-db" | wc -l; }

# The project name is what stop.sh deletes: never another stack's. A "prod" stack created by compose from
# another compose file (created, never run), then stop.sh with its project in COMPOSE_PROJECT_NAME, in
# SHADOW_PROJECT and in .env; then a container of that other file inside the shadow project itself.
mkdir "$W/prod" && printf 'services:\n  postgres:\n    image: postgres:16-alpine\n' >"$W/prod/compose.yml"
docker pull -q postgres:16-alpine >/dev/null
prod() { docker compose -p "$1" -f "$W/prod/compose.yml" "${@:2}" >/dev/null 2>&1; }
in_project() { docker ps -a -q -f "label=com.docker.compose.project=$1" | wc -l; }
prod "shadowprod$$" create
[ "$(in_project "shadowprod$$")" = 1 ] || fail "the stand-in prod stack was not created"
COMPOSE_PROJECT_NAME=shadowprod$$ "$here/stop.sh" >/dev/null 2>&1 || true
[ "$(in_project "shadowprod$$")" = 1 ] || fail "stop.sh with COMPOSE_PROJECT_NAME removed another project"
if SHADOW_PROJECT=shadowprod$$ "$here/stop.sh" >/dev/null 2>&1; then fail "stop.sh took SHADOW_PROJECT=shadowprod$$"; fi
[ "$(in_project "shadowprod$$")" = 1 ] || fail "stop.sh with SHADOW_PROJECT removed another project"
got=$(
  # shellcheck source=lib.sh
  . "$here/lib.sh" 2>/dev/null
  HERE=$W
  printf 'COMPOSE_PROJECT_NAME=shadowprod1\nSHADOW_PROJECT=shadowprod1\n' >"$W/.env" && chmod 600 "$W/.env"
  load_env
  echo "${COMPOSE_PROJECT_NAME:-unset} $SHADOW_PROJECT"
)
rm -f "$W/.env"
[ "$got" = "unset $SHADOW_PROJECT" ] || fail "the project name was taken from .env: $got"
prod "$SHADOW_PROJECT" create
if out=$("$here/stop.sh" 2>&1); then fail "stop.sh removed a container of another compose file: $out"; fi
grep -q 'REFUSED' <<<"$out" && [ "$(in_project "$SHADOW_PROJECT")" = 1 ] || fail "foreign container: $out"
prod "$SHADOW_PROJECT" down
prod "shadowprod$$" down
ok "stop.sh never leaves its project: COMPOSE_PROJECT_NAME ignored, other names refused, .env cannot set it, foreign containers kept"

docker run -d --name "$src" -e POSTGRES_USER=mailflow -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=mailflow postgres:16-alpine >/dev/null
for _ in $(seq 60); do docker exec "$src" pg_isready -h 127.0.0.1 -U mailflow -d mailflow >/dev/null 2>&1 && break; sleep 1; done
docker exec -i "$src" psql -q -U mailflow -d mailflow -v ON_ERROR_STOP=1 <"$repo/packages/core/test/schema.sql" >/dev/null
docker exec -i "$src" psql -q -U mailflow -d mailflow -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE ROLE shadow_ro LOGIN PASSWORD 'ro-pass';
GRANT pg_read_all_data TO shadow_ro;
CREATE ROLE shadow_rw LOGIN PASSWORD 'rw-pass';
GRANT pg_read_all_data, pg_write_all_data TO shadow_rw;
CREATE ROLE shadow_schema LOGIN PASSWORD 'p';
GRANT pg_read_all_data TO shadow_schema;
GRANT CREATE ON SCHEMA public TO shadow_schema;
CREATE ROLE shadow_seq LOGIN PASSWORD 'p';
GRANT pg_read_all_data TO shadow_seq;
GRANT UPDATE ON ALL SEQUENCES IN SCHEMA public TO shadow_seq;
CREATE ROLE shadow_files LOGIN PASSWORD 'p';
GRANT pg_read_all_data, pg_write_server_files TO shadow_files;
CREATE ROLE shadow_prog LOGIN PASSWORD 'p';
GRANT pg_read_all_data, pg_execute_server_program TO shadow_prog;
INSERT INTO users (username, password_hash) VALUES ('t', 'x');
INSERT INTO email_accounts (user_id, name, email_address, imap_host, imap_port, auth_user, oauth_provider)
  SELECT id, 'o', 'o@example.test', 'imap.example.test', 993, 'o', 'google' FROM users;
INSERT INTO system_settings (key, value) VALUES ('system_email_config', '{}');
SQL

# Runs start.sh with an extra compose file (or none); prints its output, returns its status.
start_with() {
  local body=$1 f=''
  if [ -n "$body" ]; then f=$W/override-$RANDOM.yml; printf '%s\n' "$body" >"$f"; fi
  SHADOW_OVERRIDE=$f "$here/start.sh" 2>&1
}
refused() { # name, expected step (role | config | running), override
  local out
  if out=$(start_with "$3"); then fail "$1: started"; fi
  grep -q 'REFUSED' <<<"$out" || fail "$1: no refusal: $out"
  case $2 in
    role) ! grep -q '1/5' <<<"$out" && ! grep -q 'cannot connect' <<<"$out" || fail "$1: not refused for its role" ;;
    config) grep -q '1/5' <<<"$out" && ! grep -q '2/5' <<<"$out" || fail "$1: not refused at the config check" ;;
    running) grep -q '4/5' <<<"$out" || fail "$1: refused before the running check" ;;
  esac
  [ "$(left)" = 0 ] && [ "$(volume)" = 0 ] || fail "$1: not torn down"
  ok "$1: $(grep -o 'REFUSED.*' <<<"$out")"
}

COMPARE_DB_USER=mailflow COMPARE_DB_PASSWORD=pw refused "compare as prod's superuser" role ''
COMPARE_DB_USER=shadow_rw COMPARE_DB_PASSWORD=rw-pass refused "compare role that can write" role ''
COMPARE_DB_USER=shadow_schema COMPARE_DB_PASSWORD=p refused "compare role that can create in a schema" role ''
COMPARE_DB_USER=shadow_seq COMPARE_DB_PASSWORD=p refused "compare role that can change sequences" role ''
COMPARE_DB_USER=shadow_files COMPARE_DB_PASSWORD=p refused "compare role in pg_write_server_files" role ''
COMPARE_DB_USER=shadow_prog COMPARE_DB_PASSWORD=p refused "compare role in pg_execute_server_program" role ''
for g in IMAP_READ_ONLY SMTP_DISABLED CALDAV_READ_ONLY PUSH_DISABLED OAUTH_REFRESH_DISABLED SIEVE_READ_ONLY CARDDAV_READ_ONLY; do
  refused "$g removed" config "services: {api: {environment: {$g: !reset null}}}"
  refused "$g=0" config "services: {api: {environment: {$g: \"0\"}}}"
done
refused "api on 0.0.0.0" config "services: {api: {ports: !override [\"0.0.0.0:$SHADOW_PORT:3000\"]}}"
refused "api published without an address" config "services: {api: {ports: !override [\"$SHADOW_PORT:3000\"]}}"
refused "api in host network mode" config "services: {api: {network_mode: host, ports: !reset []}}"
refused "api publishing nothing" config "services: {api: {ports: !reset []}}"
refused "api on a second network" config \
  "{services: {api: {networks: [default, other]}}, networks: {other: {}}}"
refused "db published without an address" config "services: {db: {ports: !override [\"$SHADOW_DB_PORT:5432\"]}}"
refused "db in host network mode" config "services: {db: {network_mode: host, ports: !reset []}}"
refused "api DATABASE_URL elsewhere" config \
  "services: {api: {environment: {DATABASE_URL: \"postgres://mailflow:pw@$src:5432/mailflow\"}}}"
refused "process started without IMAP_READ_ONLY" running \
  'services: {api: {entrypoint: ["env", "-u", "IMAP_READ_ONLY", "node", "dist/server.mjs"]}}'
if [ -n "${NOGUARD_TAG:-}" ]; then
  refused "image $NOGUARD_TAG without every guard line" config "services: {api: {image: \"plimail-ts:$NOGUARD_TAG\"}}"
fi
# An image with no shadow check at all (a plain node image): refused offline, before any copy.
docker pull -q node:22-alpine >/dev/null
refused "image without --check-config=shadow" config "services: {api: {image: node:22-alpine}}"

out=$(start_with '') || fail "clean start refused: $out"
grep -q 'shadow running' <<<"$out" || fail "no running line: $out"
grep -q '1 OAuth account(s) left off' <<<"$out" || fail "OAuth account not counted: $out"
db=$(docker ps -q -f "label=com.docker.compose.project=$SHADOW_PROJECT" -f label=com.docker.compose.service=db)
q() { docker exec "$db" psql -XAtq -U plimail -d plimail -c "$1"; }
[ "$(q "SELECT count(*) FROM system_settings WHERE key = 'system_email_config'")" = 0 ] || fail "system mail settings kept"
[ "$(q "SELECT count(*) FROM email_accounts WHERE enabled IS NOT FALSE")" = 0 ] || fail "OAuth account left on"
api=$(docker ps -q -f "label=com.docker.compose.project=$SHADOW_PROJECT" -f label=com.docker.compose.service=api)
[ "$(docker inspect -f '{{.HostConfig.Memory}}' "$api")" -gt 0 ] || fail "no memory limit on the api"
ok "all guards set: started, OAuth account off and counted, system mail settings gone, memory limit set"
if out=$(start_with ''); then fail "second start: $out"; fi
grep -q 'already there' <<<"$out" && [ "$(left)" -ge 3 ] || fail "second start: $out"
ok "second start refused, the running shadow kept"
# Compose v5.8.1 refuses even `ps` while a required variable of compose.yml is unset: the values of the
# run must be read back without it.
got=$(
  # shellcheck source=lib.sh
  . "$here/lib.sh"
  compose() { echo 'required variable SHADOW_DB_PASSWORD is missing a value' >&2; return 1; }
  unset SHADOW_DB_PASSWORD HEALTH_TOKEN SESSION_SECRET
  run_values
  echo "$SHADOW_DB_PASSWORD $HEALTH_TOKEN"
)
want="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$db" | sed -n 's/^POSTGRES_PASSWORD=//p') \
$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$api" | sed -n 's/^HEALTH_TOKEN=//p')"
[ "$got" = "$want" ] || fail "run_values without compose: got [$got]"
ok "run values read back from the containers, without compose"
out=$("$here/compare.sh" 2>&1) || fail "compare: $out"
[ "$(docker ps -q -f "label=com.docker.compose.project=$SHADOW_PROJECT" -f label=com.docker.compose.service=api)" = "$api" ] &&
  [ "$(docker inspect -f '{{.RestartCount}}' "$api")" = 0 ] || fail "compare.sh recreated or restarted the api"
{ grep -q 'RESULT: SAME' <<<"$out" && grep -q 'rss_kb=[0-9]' <<<"$out"; } || fail "compare: $out"
grep -q ' shadow-compare: ' "$W/compare-manual.log" || fail "manual run not in compare-manual.log"
for _ in $(seq 60); do grep -q 'rss_kb=[0-9]' "$W/compare.log" 2>/dev/null && break; sleep 2; done
grep -q 'rss_kb=[0-9]' "$W/compare.log" || fail "the loop wrote no api line: $(cat "$W/compare.log" 2>&1)"
ok "compare: same, api untouched, api memory in the report and in the loop's compare.log, manual run kept apart"
"$here/stop.sh" >/dev/null 2>&1
[ "$(left)" = 0 ] && [ "$(volume)" = 0 ] || fail "stop left something"
ok "stop: containers and copy removed"
