#!/usr/bin/env bash
# Exercises cutover.sh and rollback.sh against a throwaway stack (fake plimail + postgres:16).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
W=$(mktemp -d "$here/.test.XXXXXX")
export COMPOSE_PROJECT_NAME=cutovertest$$
# CUTOVER_TEST_PORT: the host port of the fake plimail (127.0.0.1 only), to run beside another stack.
PORT=${CUTOVER_TEST_PORT:-18097}
# Tags of this run only, so two runs do not share or delete each other's images.
F=cutover-fake-$$
export PLIMAIL_DIR=$W/prod HEALTH_URL=http://127.0.0.1:$PORT/api/health HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-8}
trap 'docker compose -f "$PLIMAIL_DIR/docker-compose.yml" down -v >/dev/null 2>&1 || true; docker rmi -f $F:good $F:good2 $F:bad $F:badenv $F:guards $F:oldschema >/dev/null 2>&1 || true; rm -rf "$W"' EXIT
trap 'exit 130' INT TERM
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

# The fakes follow the real image's --check-config contract (docs/CONFIG.md): `config ok` as the last line
# with exit 0, or the problems with exit 1, and an unknown mode refused. badenv refuses its configuration,
# as on a bad .env. guards has a shadow guard left on: plain --check-config only warns, the cutover mode
# refuses it, so a preflight that forgot `=cutover` lets it through. The schema mode needs postgres on the
# network and a read-only session (PGOPTIONS), and oldschema refuses its database as a too old schema.
mkdir -p "$W/fake"
cat > "$W/fake/entry.sh" <<'E'
#!/bin/sh
mode=
for a in "$@"; do
  case $a in
    --check-config) mode=start ;;
    --check-config=cutover) mode=cutover ;;
    --check-config=schema) mode=schema ;;
    --check-config=*) echo 'Unknown --check-config mode: use --check-config, --check-config=cutover, --check-config=shadow or --check-config=schema' >&2; exit 1 ;;
  esac
done
if [ -n "$mode" ]; then
  if [ "$FAKE" = badenv ]; then
    printf 'Invalid configuration:\n  - APP_URL must be set in production\n' >&2; exit 1
  fi
  guard='SMTP_DISABLED: every send is refused and no SMTP server is contacted (shadow guard, unset it before the switch)'
  if [ "$FAKE" = guards ]; then
    [ $mode = cutover ] && { printf 'Not ready for the cutover:\n  - %s\n' "$guard" >&2; exit 1; }
    echo "warning: $guard" >&2
  fi
  echo 'config ok'
  [ $mode = schema ] || exit 0
  case "$PGOPTIONS" in *default_transaction_read_only=on*) ;; *) echo 'schema check without a read-only session' >&2; exit 1 ;; esac
  nc -z -w 2 postgres 5432 || { echo 'the database could not be read: postgres unreachable' >&2; exit 1; }
  if [ "$FAKE" = oldschema ]; then
    echo 'the database of the old backend is older than this backend: 1 migration(s) missing (0106_calendar_invitations).' >&2; exit 1
  fi
  echo 'schema ok'; exit 0
fi
exec nginx -g 'daemon off;'
E
for v in good bad badenv guards oldschema; do
  code=200; [ $v = bad ] && code=500
  cat > "$W/fake/Dockerfile" <<D
FROM nginx:alpine
RUN printf 'server { listen 80; location /api/health { return $code "x"; } }' > /etc/nginx/conf.d/default.conf
ENV FAKE=$v
COPY --chmod=755 entry.sh /entry.sh
ENTRYPOINT ["/entry.sh"]
D
  docker build -q -t $F:$v "$W/fake" >/dev/null
done
mkdir -p "$PLIMAIL_DIR"
cat > "$PLIMAIL_DIR/docker-compose.yml" <<Y
services:
  postgres:
    image: postgres:16
    environment: {POSTGRES_USER: mailflow, POSTGRES_PASSWORD: x, POSTGRES_DB: mailflow}
  plimail:
    image: $F:good
    ports: ["127.0.0.1:$PORT:80"]
Y
printf 'services:\n  plimail:\n    image: %s:good\n' "$F" > "$PLIMAIL_DIR/docker-compose.override.yml"
cd "$PLIMAIL_DIR"; docker compose up -d >/dev/null
# pg_isready also answers for the temporary server of initdb: wait for the database itself.
for _ in $(seq 30); do
  docker compose exec -T postgres psql -U mailflow -d mailflow -Atc 'SELECT 1' >/dev/null 2>&1 && break; sleep 1
done
curl -fsS "$HEALTH_URL" >/dev/null 2>&1 || sleep 2
pin() { awk '/image:/{print $2}' docker-compose.override.yml; }
sql() { docker compose exec -T postgres psql -U mailflow -d mailflow -XAtq -v ON_ERROR_STOP=1 -c "$1"; }
# What the data step works on: a user with preferences in MailFlow's shapes, and rows loaded without their
# sequence values (ids 1-41 while the sequence is still at 1).
LEGACY='{"hiddenFolders": {"acc": ["Junk"]}, "autoLockMinutes": 5, "theme": "selfhostr"}'
sql "CREATE TABLE users (id uuid PRIMARY KEY, preferences jsonb NOT NULL DEFAULT '{}');
     INSERT INTO users VALUES ('00000000-0000-0000-0000-000000000001', '$LEGACY'),
       ('00000000-0000-0000-0000-000000000002', '\"a JSON scalar\"');
     CREATE TABLE auth_events (id serial PRIMARY KEY);
     INSERT INTO auth_events (id) SELECT generate_series(1, 41);" >/dev/null
prefs() { sql "SELECT preferences FROM users ORDER BY id"; }
ORIG=$(prefs)

# dry run changes nothing
out=$("$here/cutover.sh" --dry-run $F:good2 2>&1)
echo "$out" | grep -q 'pg_dump' || fail "dry-run did not print pg_dump"
echo "$out" | grep -q -- '--check-config=schema' || fail "dry-run did not print the schema check"
echo "$out" | grep -q 'migrate-data.sh' || fail "dry-run did not print the data step"
[ "$(pin)" = $F:good ] && [ ! -d backups ] || fail "dry-run touched state"
[ "$(prefs)" = "$ORIG" ] || fail "dry-run changed the preferences"
ok dry-run prints and changes nothing

# the data step on its own, dry run: everything checked, nothing written, no sequence moved
"$here/migrate-data.sh" --dry-run --report "$W/dry.tsv" >"$W/out" 2>&1 || fail "data step dry run: $(cat "$W/out")"
grep -q 'preferences to convert (dry run, nothing written): 1 user(s), 2 value(s)' "$W/out" && grep -q 'would be set past 41' "$W/out" \
  || fail "data step dry run did not report: $(cat "$W/out")"
[ "$(prefs)" = "$ORIG" ] && [ "$(sql "SELECT nextval('auth_events_id_seq')")" = 1 ] \
  && [ -z "$(sql "SELECT to_regclass('cutover_preferences_backup')")" ] || fail "data step dry run wrote"
sql "SELECT setval('auth_events_id_seq', 1, false)" >/dev/null
grep -q "^rows	users	2	2$" "$W/dry.tsv" || fail "volumes report: $(head "$W/dry.tsv")"
ok data step dry run reports and writes nothing

# a dry run while the old backend writes a user row: it locks and writes nothing, so it neither waits for that
# write nor fails on it (REPEATABLE READ would refuse a FOR UPDATE or UPDATE of a row changed meanwhile)
docker compose exec -T postgres psql -U mailflow -d mailflow -XAtq -c \
  "BEGIN; UPDATE users SET preferences = preferences; SELECT pg_sleep(4); COMMIT;" >/dev/null &
writer=$!; sleep 1
"$here/migrate-data.sh" --dry-run --report "$W/dry2.tsv" >"$W/out" 2>&1 || fail "dry run beside a writer: $(cat "$W/out")"
wait $writer
[ "$(prefs)" = "$ORIG" ] || fail "dry run beside a writer changed the preferences"
ok data step dry run beside a concurrent write

# apply and --revert refuse to run while the plimail service runs (cutover.sh and rollback.sh stop it first)
for m in "" --revert; do
  if "$here/migrate-data.sh" $m --report "$W/run.tsv" >"$W/out" 2>&1; then fail "data step $m ran beside plimail"; fi
  grep -q 'plimail service is running' "$W/out" || fail "data step $m refusal: $(cat "$W/out")"
done
[ "$(prefs)" = "$ORIG" ] && [ -z "$(sql "SELECT to_regclass('cutover_preferences_backup')")" ] \
  || fail "a refused data step wrote"
ok data step refuses apply and revert while plimail runs

# an image that refuses the configuration is stopped by the preflight, before the dump and the switch
app=$(docker compose ps -q plimail)
if "$here/cutover.sh" $F:badenv >"$W/out" 2>&1; then fail "badenv cutover returned 0"; fi
grep -q 'APP_URL must be set' "$W/out" || fail "preflight did not show the image's message: $(cat "$W/out")"
[ "$(pin)" = $F:good ] && [ ! -d backups ] && [ "$(docker compose ps -q plimail)" = "$app" ] \
  || fail "preflight refusal touched state"
ok preflight refuses an image that rejects the configuration, nothing touched

# a shadow guard left on passes plain --check-config with a warning: the preflight must use the cutover mode
if "$here/cutover.sh" $F:guards >"$W/out" 2>&1; then fail "guards cutover returned 0"; fi
grep -q 'Not ready for the cutover' "$W/out" && grep -q SMTP_DISABLED "$W/out" \
  || fail "preflight did not refuse a shadow guard: $(cat "$W/out")"
[ "$(pin)" = $F:good ] && [ ! -d backups ] && [ "$(docker compose ps -q plimail)" = "$app" ] \
  || fail "preflight refusal touched state"
ok preflight runs --check-config=cutover: a shadow guard left on stops it, nothing touched

# a database the new image refuses (old backend schema too old) stops the cutover before the dump and the switch
if "$here/cutover.sh" $F:oldschema >"$W/out" 2>&1; then fail "oldschema cutover returned 0"; fi
grep -q 'refuses this database' "$W/out" && grep -q 0106_calendar_invitations "$W/out" \
  || fail "schema check did not stop the cutover: $(cat "$W/out")"
[ "$(pin)" = $F:good ] && [ ! -d backups ] && [ "$(docker compose ps -q plimail)" = "$app" ] \
  || fail "schema check refusal touched state"
ok schema check runs --check-config=schema on the network, read only: a refused database stops it, nothing touched

# run from a terminal (screen, tmux, ssh -t): the preflight and the schema check must behave as without one.
# oldschema passes the preflight and is refused by the schema check, so reaching that message proves both ran.
if command -v script >/dev/null; then
  script -qec "$here/cutover.sh $F:oldschema" /dev/null >"$W/out" 2>&1 </dev/null || true
  grep -q 'refuses this database' "$W/out" && ! grep -q 'refuses this configuration' "$W/out" \
    || fail "cutover from a terminal: $(cat "$W/out")"
  [ "$(pin)" = $F:good ] && [ ! -d backups ] && [ "$(docker compose ps -q plimail)" = "$app" ] \
    || fail "cutover from a terminal touched state"
  ok preflight and schema check behave the same with a controlling terminal
else
  echo "skip: no script(1), terminal case not run"
fi

# a data step that fails (here a broken SQL file) stops the cutover after the dump: the old backend runs again,
# the pin and the preferences are unchanged
docker tag $F:good $F:good2
mkdir -p "$W/badsql"; cp "$here/../../apps/api/scripts/"*.sql "$W/badsql/"
printf 'SELECT 1/0;\n' >> "$W/badsql/migrate-legacy-data.sql"
if MIGRATE_SQL_DIR=$W/badsql "$here/cutover.sh" $F:good2 >"$W/out" 2>&1; then fail "failing data step returned 0"; fi
grep -q 'CUTOVER FAILED after the point of no return (old backend stopped): the data step failed' "$W/out" \
  || fail "data step failure not reported: $(cat "$W/out")"
[ "$(pin)" = $F:good ] && [ "$(prefs)" = "$ORIG" ] || fail "failed data step changed state"
docker compose ps --status running --services | grep -qx plimail && curl -fsS "$HEALTH_URL" >/dev/null \
  || fail "old backend not running again after the failed data step"
rm -rf backups
ok a failed data step rolls back and starts the old backend again

# Past the point of no return (the old backend stopped), any failure or interrupt rolls back through the trap:
# rollback.sh with the data revert, the saved override back, the old backend healthy again, once. Shims on PATH
# inject it at each step: the docker command of a step fails, or signals cutover.sh right after it ran (it is
# their parent: `run` calls docker directly), and mktemp fails on the override rewrite.
mkdir -p "$W/shim"
cat > "$W/shim/docker" <<S
#!/bin/sh
case "\$*" in
  *'stop plimail') step=stop ;;
  *'up -d --no-deps plimail') step=up ;;
  *) step= ;;
esac
if [ -n "\$step" ] && [ "\$step" = "\$INJECT_STEP" ] && [ ! -e "\$INJECT_MARK" ]; then
  ps -o pgid= -p \$PPID | tr -d ' ' > "\$INJECT_MARK"
  if [ "\$INJECT_HOW" = fail ]; then echo "injected: docker \$step fails" >&2; exit 1; fi
  how=\${INJECT_HOW%2}
  "$(command -v docker)" "\$@"; s=\$?; kill -"\$how" \$PPID; exit \$s
fi
# INT2: a second Ctrl-C to the process group of cutover.sh while a docker command of rollback.sh runs (a
# 1.5 s compose events before its up): the docker CLI takes SIGINT back even when it is ignored on entry.
if [ "\$INJECT_HOW" = INT2 ] && [ "\$step" = up ] && [ -s "\$INJECT_MARK" ] && [ ! -e "\$INJECT_MARK.2" ]; then
  : > "\$INJECT_MARK.2"
  "$(command -v docker)" compose --project-directory "\$PLIMAIL_DIR" events >/dev/null 2>&1 &
  lp=\$!; sleep 0.5; /bin/kill -s INT -- "-\$(cat "\$INJECT_MARK")"; sleep 1
  if kill -0 \$lp 2>/dev/null; then kill \$lp; wait \$lp
  else echo 'injected: the second Ctrl-C killed a docker command of the rollback' >&2; exit 130; fi
fi
exec "$(command -v docker)" "\$@"
S
cat > "$W/shim/mktemp" <<S
#!/bin/sh
case "\$*" in *.override.*) [ "\$INJECT_STEP" = mktemp ] && { echo 'injected: mktemp fails' >&2; exit 1; } ;; esac
exec "$(command -v mktemp)" "\$@"
S
chmod +x "$W/shim/docker" "$W/shim/mktemp"
inject() { # <step> <fail|INT|TERM> <expected exit code> [converted: the data step ran, so the revert restores]
  rm -f "$W/mark" "$W/mark.2"
  # INT2 signals the process group: cutover.sh gets its own (setsid) so that this script is not in it.
  local wrap=; [ "$2" = INT2 ] && wrap="setsid -w"
  set +e
  PATH=$W/shim:$PATH INJECT_STEP=$1 INJECT_HOW=$2 INJECT_MARK=$W/mark $wrap "$here/cutover.sh" $F:good2 >"$W/out" 2>&1
  rc=$?
  set -e
  [ -z "${CUTOVER_TEST_VERBOSE:-}" ] || sed "s|^|  $1/$2: |" "$W/out"
  [ "$rc" = "$3" ] || fail "$1/$2: exit $rc, not $3: $(cat "$W/out")"
  [ "$(grep -c 'CUTOVER FAILED after the point of no return' "$W/out")" = 1 ] && grep -q 'restoring' "$W/out" \
    && grep -q "rolled back: $F:good is running again" "$W/out" || fail "$1/$2: no single rollback: $(cat "$W/out")"
  [ "$(pin)" = $F:good ] && [ "$(prefs)" = "$ORIG" ] || fail "$1/$2: pin $(pin) or preferences not restored: $(prefs)"
  docker compose ps --status running --services | grep -qx plimail && curl -fsS "$HEALTH_URL" >/dev/null \
    || fail "$1/$2: old backend not running again"
  if [ "${4:-}" = converted ]; then
    grep -q 'preferences restored: 1 user(s), 2 value(s)' "$W/out" || fail "$1/$2: the revert did not restore: $(cat "$W/out")"
  fi
  rm -rf backups
}
inject stop fail 1; ok failed stop of the old backend rolls back
inject stop TERM 143; ok SIGTERM once the old backend is stopped rolls back
inject mktemp fail 1 converted; ok failed override rewrite after the data step rolls back, preferences reverted
inject up fail 1 converted; ok failed switch rolls back, preferences reverted
inject up INT 130 converted; ok SIGINT after the switch rolls back, preferences reverted
inject stop HUP 129; ok SIGHUP once the old backend is stopped rolls back
inject up INT2 130 converted; [ -e "$W/mark.2" ] || fail "the second Ctrl-C was not sent"
ok a second Ctrl-C to the process group during the rollback does not reach it

# A dead terminal (stderr fails every write, as after a hangup): the rollback still runs, its log is in
# backups/. Here the data step itself fails after its COMMIT (its summary cannot be written), so the revert
# of the rollback is what puts the preferences back.
set +e
"$here/cutover.sh" $F:good2 >"$W/out" 2>/dev/full
rc=$?
set -e
[ "$rc" = 1 ] || fail "dead stderr: exit $rc: $(cat "$W/out")"
log=$(ls backups/rollback-*.log)
grep -q 'CUTOVER FAILED after the point of no return' "$log" && grep -q 'healthy after rollback' "$log" \
  && grep -q 'preferences restored: 1 user(s), 2 value(s)' "$log" || fail "dead stderr: rollback log: $(cat "$log")"
[ "$(pin)" = $F:good ] && [ "$(prefs)" = "$ORIG" ] || fail "dead stderr: pin $(pin) or preferences: $(prefs)"
docker compose ps --status running --services | grep -qx plimail && curl -fsS "$HEALTH_URL" >/dev/null \
  || fail "dead stderr: old backend not running again"
rm -rf backups
ok a dead terminal does not stop the rollback, a data step failing after its commit is reverted

# The same behind a pipe whose reader is gone (`cutover.sh 2>&1 | tee log` after an SSH drop killed tee):
# every write to stderr raises SIGPIPE, and the rollback still runs to the end.
exec 3> >(:); sleep 0.5
set +e
"$here/cutover.sh" $F:good2 >"$W/out" 2>&3
rc=$?
set -e
exec 3>&-
[ "$rc" = 1 ] || fail "closed pipe: exit $rc: $(cat "$W/out")"
log=$(ls backups/rollback-*.log)
grep -q 'CUTOVER FAILED after the point of no return' "$log" && grep -q 'healthy after rollback' "$log" \
  || fail "closed pipe: rollback log: $(cat "$log")"
[ "$(pin)" = $F:good ] && [ "$(prefs)" = "$ORIG" ] || fail "closed pipe: pin $(pin) or preferences: $(prefs)"
docker compose ps --status running --services | grep -qx plimail && curl -fsS "$HEALTH_URL" >/dev/null \
  || fail "closed pipe: old backend not running again"
rm -rf backups
ok stderr on a pipe whose reader is gone, SIGPIPE, does not stop the rollback

# the compose directory inside a larger repository (prod is a git-excluded folder of a checkout):
# only changes in the compose directory block, not the rest of the checkout
g() { git -C "$W" -c user.name=t -c user.email=t@t "$@"; }
printf 'backups/\nfake/\nout\n' > "$W/.gitignore"; printf 'a\n' > "$W/other.txt"
g init -q; g add .gitignore other.txt prod/docker-compose.yml; g commit -qm init
printf 'b\n' >> "$W/other.txt"
"$here/cutover.sh" --dry-run $F:good2 >"$W/out" 2>&1 || fail "a change outside the compose directory blocked: $(cat "$W/out")"
printf '# edit\n' >> docker-compose.yml
if "$here/cutover.sh" --dry-run $F:good2 >/dev/null 2>&1; then fail "a change in the compose directory was not refused"; fi
g checkout -q prod/docker-compose.yml
ok dirty check looks at the compose directory only

# postgres whose definition drifted from the running container must not be recreated by the switch
pg=$(docker compose ps -q postgres)
sed -i 's/POSTGRES_DB: mailflow}/POSTGRES_DB: mailflow, TZ: UTC}/' docker-compose.yml; g commit -qam drift

# healthy cutover (same fake, new tag)
docker tag $F:good $F:good2
"$here/cutover.sh" $F:good2 >/dev/null
[ "$(pin)" = $F:good2 ] || fail "image not set"
d=$(ls backups/pre-cutover-*.dump); [ -s "$d" ] || fail "empty dump"
[ "$(stat -c %a "$d")" = 600 ] || fail "dump mode $(stat -c %a "$d")"
grep -q $F:good$ backups/override-pre-cutover-*.yml || fail "override not saved"
[ "$(docker compose ps -q postgres)" = "$pg" ] || fail "postgres was recreated by the cutover"
[ "$(sql "SELECT preferences->'hiddenFolders' FROM users WHERE jsonb_typeof(preferences) = 'object'")" = '["acc:Junk"]' ] \
  && [ "$(sql "SELECT preferences->>'autoLockMinutes' FROM users WHERE jsonb_typeof(preferences) = 'object'")" = 5 ] \
  && [ "$(sql "SELECT jsonb_typeof(preferences->'autoLockMinutes') FROM users WHERE jsonb_typeof(preferences) = 'object'")" = string ] \
  || fail "preferences not converted: $(prefs)"
[ "$(sql "SELECT count(*) FROM cutover_preferences_backup")" = 2 ] || fail "no backup of the original values"
[ "$(sql "SELECT nextval('auth_events_id_seq')")" = 42 ] || fail "sequence not moved past its rows"
[ "$(stat -c %a backups/migrate-data-*.tsv)" = 600 ] || fail "volumes report missing or not 600"
ok healthy cutover, dump 600, override saved, postgres untouched, data step applied

# idempotent: same image again keeps the saved override
n=$(ls backups | wc -l); "$here/cutover.sh" $F:good2 >/dev/null
[ "$(ls backups | wc -l)" = "$n" ] || fail "rerun wrote backups"
ok rerun is a no-op

# unhealthy image -> automatic rollback
sleep 1
if "$here/cutover.sh" $F:bad >/dev/null 2>&1; then fail "bad cutover returned 0"; fi
[ "$(pin)" = $F:good2 ] || fail "not rolled back: $(pin)"
curl -fsS "$HEALTH_URL" >/dev/null || fail "unhealthy after auto rollback"
[ "$(prefs)" = "$ORIG" ] || fail "rollback did not put the original preferences back: $(prefs)"
ok health timeout rolled back automatically, original preferences back

# manual rollback to the very first override
"$here/rollback.sh" "$(ls backups/override-pre-cutover-*.yml | sort | head -n1)" >/dev/null
[ "$(pin)" = $F:good ] || fail "manual rollback"
out=$("$here/rollback.sh" --dry-run) || fail "rollback dry-run failed"
echo "$out" | grep -q 'up -d --no-deps plimail' && echo "$out" | grep -q 'migrate-data.sh --revert' \
  || fail "rollback dry-run: $out"
[ "$(docker compose ps -q postgres)" = "$pg" ] || fail "postgres was recreated by the rollback"
ok manual rollback and its dry-run, postgres untouched
echo ALL PASS
