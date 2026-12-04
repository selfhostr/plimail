#!/usr/bin/env bash
# Full G4 cutover rehearsal on a COPY of the production database (docs/GATES.md G4, "Rehearsal on a copy of
# production"). Never touches production: it only reads the dump file it is given.
#
#   rehearse.sh [--old-image IMG] [--new-image IMG] <dump-file> <report.md>
#
# 1. a throwaway compose project (rehearsal/copy.yml: its own name, its own internal network with no way out,
#    a fresh random ENCRYPTION_KEY), the dump restored into its postgres, the old image started on it;
# 2. the real path of this directory: migrate-data.sh --dry-run, cutover.sh --dry-run, cutover.sh (data step,
#    switch, health), a second cutover.sh and data step dry run (idempotency), rollback.sh, then the roll
#    forward (TRUNCATE sessions, cutover.sh);
# 3. migrate-data.sh --counts at each stage, the start-up migrations and index builds timed from the
#    postgres log, the differences explained against the expected list of docs/GATES.md G4;
# 4. a markdown report (mode 600) of counts and timings only, no name, address, folder or id;
# 5. everything removed at the end, volumes and work directory included (Ctrl-C too).
#
# The dump: `pg_dump -Fc` (as cutover.sh writes it), or plain SQL, optionally gzipped. It must stay outside any
# git checkout. The production ENCRYPTION_KEY is never needed and is refused: the copy's stored passwords and
# tokens stay undecryptable, and the stack has no network to use them on anyway.
#
# Images: --old-image (default ghcr.io/laupernoe/plimail:1.4.0 pinned by digest, as production) and --new-image
# (default: built from this checkout as plimail-ts:rehearse-<commit>, removed at the end).
# Env: REHEARSE_PROJECT (plimail-g4-rehearse), REHEARSE_HTTP_PORT (18197), REHEARSE_PG_IMAGE
# (postgres:16-alpine), REHEARSE_TMP (/var/tmp, where the copy and its dumps live while it runs),
# HEALTH_TIMEOUT (120, as cutover.sh), REHEARSE_INDEX_WAIT (900 s for the background search index build),
# REHEARSE_KEEP=1 (leave it all up, for debugging only: the copy stays on disk), REHEARSE_DISK_FACTOR (5: free
# space needed in the Docker root and in REHEARSE_TMP, as a multiple of the dump size).
set -euo pipefail
export LC_ALL=C
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)

die() { printf 'rehearse: %s\n' "$*" >&2; exit 2; }
say() { printf '[%s] %s\n' "$(date +%T)" "$*"; }

# The production version, by digest: `:latest` can move under a rehearsal (checked 2026-12-04, same digest).
OLD=ghcr.io/laupernoe/plimail:1.4.0@sha256:b2cc04a3679beeb76146f3950b548f70a507b1f28e9a56d781f6b066fa4b671a
NEW=
args=()
while [ $# -gt 0 ]; do
  case $1 in
    --old-image) [ $# -ge 2 ] || die "--old-image needs an image"; OLD=$2; shift ;;
    --new-image) [ $# -ge 2 ] || die "--new-image needs an image"; NEW=$2; shift ;;
    -h|--help) sed -n '2,27p' "$0"; exit 0 ;;
    -*) die "unknown flag $1" ;;
    *) args+=("$1") ;;
  esac
  shift
done
[ ${#args[@]} = 2 ] || die "usage: rehearse.sh [--old-image IMG] [--new-image IMG] <dump-file> <report.md>"
DUMP=$(realpath "${args[0]}")
REPORT=$(realpath -m "${args[1]}")

# --- Refusals, before anything is created -------------------------------------------------------------------
for v in ENCRYPTION_KEY ENCRYPTION_KEY_PREVIOUS REHEARSE_ENCRYPTION_KEY; do
  [ -z "${!v:-}" ] || die "$v is set: the rehearsal never takes a key (it generates its own, so the copied credentials stay undecryptable). Unset it."
done
[ -f "$DUMP" ] && [ -r "$DUMP" ] || die "cannot read the dump $DUMP"
[ -s "$DUMP" ] || die "the dump $DUMP is empty"
if git -C "$(dirname "$DUMP")" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  die "the dump $DUMP is inside a git checkout: move it out (e.g. ~/g4-copy/), it must never be committed"
fi
case $REPORT in "$repo"/*) die "write the report outside this checkout (it is posted by hand, not committed)" ;; esac
[ -d "$(dirname "$REPORT")" ] || die "no directory $(dirname "$REPORT") for the report"
[ -f "$here/migrate-data.sh" ] || die "deploy/cutover/migrate-data.sh is missing: this checkout predates the data step (#432)"
dmode=$(stat -c %a "$DUMP")
[ "$dmode" = 600 ] || [ "$dmode" = 400 ] || say "warning: the dump is mode $dmode, chmod 600 it"
command -v docker >/dev/null || die "docker is needed"
command -v curl >/dev/null || die "curl is needed"
# Disk: the restored copy, its dumps and the image layers need several times the dump. Refuse before anything is
# created rather than fill the host half way (the dev VM runs near 80 %).
factor=${REHEARSE_DISK_FACTOR:-5}
[[ $factor =~ ^[0-9]+$ ]] || die "REHEARSE_DISK_FACTOR must be a whole number"
need=$(( $(stat -c %s "$DUMP") * factor ))
docker_root=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null) || docker_root=/var/lib/docker
for dir in "$docker_root" "${REHEARSE_TMP:-/var/tmp}"; do
  free=$(df -P -B1 "$dir" 2>/dev/null | awk 'NR == 2 { print $4 }')
  [ -n "$free" ] || die "cannot read the free space of $dir"
  [ "$free" -ge "$need" ] || die "not enough free space in $dir: $((free / 1048576)) MiB free, $((need / 1048576)) MiB needed (${factor}x the dump; REHEARSE_DISK_FACTOR)"
done
unset COMPOSE_PROJECT_NAME COMPOSE_FILE PLIMAIL_DIR

PROJECT=${REHEARSE_PROJECT:-plimail-g4-rehearse}
PORT=${REHEARSE_HTTP_PORT:-18197}
INDEX_WAIT=${REHEARSE_INDEX_WAIT:-900}
export HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-120}
[ -z "$(docker compose -p "$PROJECT" ps -aq 2>/dev/null)" ] \
  || die "compose project $PROJECT already exists: set REHEARSE_PROJECT, or remove it (docker compose -p $PROJECT down -v)"
if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then die "port $PORT is in use: set REHEARSE_HTTP_PORT"; fi

W=$(mktemp -d "${REHEARSE_TMP:-/var/tmp}/plimail-rehearse.XXXXXX")
chmod 700 "$W"
P=$W/prod L=$W/logs
mkdir -p "$P" "$L"
BUILT=
POLLER=
cleanup() {
  local rc=$?
  [ -n "$POLLER" ] && kill "$POLLER" 2>/dev/null || true
  if [ "${REHEARSE_KEEP:-0}" = 1 ]; then
    echo "REHEARSE_KEEP=1: left up: project $PROJECT, $W (it holds a copy of production data: remove it)"
    return
  fi
  (cd "$P" && docker compose down -v --remove-orphans >/dev/null 2>&1) || true
  [ -n "$BUILT" ] && docker rmi -f "$BUILT" >/dev/null 2>&1 || true
  rm -rf "$W"
  echo "removed: compose project $PROJECT with its volumes, $W"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# --- New image ------------------------------------------------------------------------------------------------
if [ -z "$NEW" ]; then
  NEW=plimail-ts:rehearse-$(git -C "$repo" rev-parse --short HEAD)
  if ! docker image inspect "$NEW" >/dev/null 2>&1; then
    say "building $NEW from $repo"
    docker build -q -t "$NEW" "$repo" >"$L/build.log" 2>&1 || { tail -n 30 "$L/build.log" >&2; die "build failed"; }
    BUILT=$NEW
  fi
fi
for img in "$OLD" "$NEW"; do
  docker image inspect "$img" >/dev/null 2>&1 || docker pull -q "$img" >/dev/null || die "image $img not found"
done
digest() { docker image inspect -f '{{.Id}}' "$1" | cut -c1-19; }
version() { docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$1" 2>/dev/null || true; }

# --- Layout: copy.yml + override (as production) + throwaway .env ---------------------------------------------
cp "$here/rehearsal/copy.yml" "$P/docker-compose.yml"
printf 'name: %s\nservices:\n  plimail:\n    image: %s\n' "$PROJECT" "$OLD" > "$P/docker-compose.override.yml"
umask 077
cat > "$P/.env" <<E
REHEARSE_OLD_IMAGE=$OLD
REHEARSE_PG_IMAGE=${REHEARSE_PG_IMAGE:-postgres:16-alpine}
REHEARSE_HTTP_PORT=$PORT
DB_PASSWORD=$(openssl rand -hex 16)
SESSION_SECRET=$(openssl rand -hex 32)
ENCRYPTION_KEY=$(openssl rand -hex 32)
HEALTH_TOKEN=$(openssl rand -hex 32)
E
export PLIMAIL_DIR=$P HEALTH_URL=http://127.0.0.1:$PORT/api/health
dc() { (cd "$P" && docker compose "$@"); }
psqlc() { dc exec -T postgres psql -U mailflow -d mailflow -X -q -At -v ON_ERROR_STOP=1 "$@"; }

# Timings: one poller of the health URL for the whole run (0.2 s), and named marks.
now() { date +%s.%N; }
(while :; do printf '%s %s\n' "$(now)" "$(curl -s -o /dev/null -m 1 -w '%{http_code}' "$HEALTH_URL" || true)"; sleep 0.2; done) \
  > "$L/poll.log" 2>/dev/null &
POLLER=$!
declare -A T
mark() { T[$1]=$(now); }
secs() { awk -v a="${T[$1]}" -v b="${T[$2]}" 'BEGIN { printf "%.1f", b - a }'; }
# Seconds the API answered something else than 200 between two marks.
down_between() {
  awk -v a="${T[$1]}" -v b="${T[$2]}" '$1 >= a && $1 <= b && $2 != 200 { if (!s) s = $1; e = $1 }
    END { printf "%.1f", s ? e - s + 0.2 : 0 }' "$L/poll.log"
}
# From the plimail container's start to its first 200 on the health URL.
start_to_health() {
  local id started
  id=$(dc ps -q plimail)
  started=$(date -d "$(docker inspect -f '{{.State.StartedAt}}' "$id")" +%s.%N)
  awk -v s="$started" '$1 >= s && $2 == 200 { printf "%.1f", $1 - s; f = 1; exit } END { if (!f) printf "n/a" }' "$L/poll.log"
}
wait_health() {
  local end=$((SECONDS + HEALTH_TIMEOUT))
  while [ "$SECONDS" -lt "$end" ]; do curl -fsS -m 5 -o /dev/null "$HEALTH_URL" 2>/dev/null && return 0; sleep 1; done
  return 1
}

FAILS=()
fail() { FAILS+=("$*"); say "FAIL: $*" >&2; }
# Runs a step, its output to the console and to logs/<name>.log; a failure is recorded, the run goes on.
step() {
  local name=$1 rc=0
  shift
  say "== $name"
  mark "$name-start"
  "$@" 2>&1 | tee "$L/$name.log" || rc=$?
  mark "$name-end"
  echo "$rc" > "$L/$name.rc"
  [ "$rc" = 0 ] || fail "$name exited $rc"
  return 0
}
counts() { "$here/migrate-data.sh" --counts --report "$W/counts-$1.tsv" >"$L/counts-$1.log" 2>&1 || fail "counts $1"; }

# --- 1. Restore -----------------------------------------------------------------------------------------------
say "== stack $PROJECT in $W"
dc up -d --wait postgres redis >/dev/null
# The network has no way out: the postgres container (same network as plimail) must reach nothing outside.
egress=$(dc exec -T postgres sh -c '
  r=blocked
  wget -q -T 3 -O /dev/null http://1.1.1.1/ 2>/dev/null && r=open
  wget -q -T 3 -O /dev/null http://example.com/ 2>/dev/null && r=open
  gw=$(ip route 2>/dev/null | awk "/default/ {print \$3}")
  [ -n "$gw" ] && r=open
  echo $r')
[ "$egress" = blocked ] || die "the rehearsal network is not closed (egress $egress): stopping before the restore"
say "network closed: no route out of the stack"

head=$(head -c 5 "$DUMP" | od -An -c | tr -d ' \n')
mark restore-start
if [ "$head" = PGDMP ]; then
  dc exec -T postgres pg_restore -U mailflow -d mailflow --no-owner --no-privileges --exit-on-error < "$DUMP" \
    > "$L/restore.log" 2>&1 || { tail -n 20 "$L/restore.log" >&2; die "pg_restore failed"; }
  fmt=custom
elif gzip -t "$DUMP" 2>/dev/null; then
  gzip -dc "$DUMP" | dc exec -T postgres psql -U mailflow -d mailflow -X -q -v ON_ERROR_STOP=1 \
    > "$L/restore.log" 2>&1 || { tail -n 20 "$L/restore.log" >&2; die "restore (gzip SQL) failed"; }
  fmt=sql.gz
else
  dc exec -T postgres psql -U mailflow -d mailflow -X -q -v ON_ERROR_STOP=1 < "$DUMP" \
    > "$L/restore.log" 2>&1 || { tail -n 20 "$L/restore.log" >&2; die "restore (SQL) failed"; }
  fmt=sql
fi
mark restore-end
# Production has planner statistics; a fresh restore has none, which would skew the index timings.
mark analyze-start
dc exec -T postgres vacuumdb -U mailflow -d mailflow --analyze-only -q >/dev/null 2>&1 || fail "vacuumdb --analyze-only"
mark analyze-end
DBSIZE=$(psqlc -c "SELECT pg_size_pretty(pg_database_size('mailflow'))")
MSGSIZE=$(psqlc -c "SELECT coalesce(pg_size_pretty(pg_total_relation_size(to_regclass('public.messages'))), 'n/a')")
say "restored ($fmt) in $(secs restore-start restore-end) s, database $DBSIZE"
counts 0-restored

# --- 2. Old backend on the copy ----------------------------------------------------------------------------
mark old-start
dc up -d >/dev/null
wait_health || die "the old image $OLD is not healthy on the copy after ${HEALTH_TIMEOUT}s (dc logs plimail)"
mark old-end
OLD_START=$(start_to_health)
sleep 5
counts 1-old

# Every statement is logged with its duration from here on (container log only, removed at the end): the
# start-up migrations and index builds are timed from it.
psqlc -c "ALTER SYSTEM SET log_min_duration_statement = 0" -c "SELECT pg_reload_conf()" >/dev/null

# --- 3. Cutover, as on the night -------------------------------------------------------------------------------
step data-dry-run "$here/migrate-data.sh" --dry-run --report "$W/data-dry-run.tsv"
step cutover-dry-run "$here/cutover.sh" --dry-run "$NEW"
LOGSINCE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
step cutover "$here/cutover.sh" "$NEW"
CUT_START=n/a
if wait_health; then CUT_START=$(start_to_health); fi

# The search indexes build in the background after the start: wait for their log line.
say "== waiting up to ${INDEX_WAIT}s for the search index build"
INDEX_LINE=
for _ in $(seq 1 "$((INDEX_WAIT / 5))"); do
  INDEX_LINE=$(dc logs --no-color plimail 2>/dev/null | grep -E '"msg":"search index(es built| build stopped|es not built)' | tail -n1 || true)
  [ -n "$INDEX_LINE" ] && break
  sleep 5
done
INDEX_MS=$(printf '%s' "$INDEX_LINE" | grep -o '"ms":[0-9]*' | cut -d: -f2 || true)
INDEX_MSG=$(printf '%s' "$INDEX_LINE" | grep -o '"msg":"[^"]*"' | cut -d'"' -f4 || true)
dc logs --no-color --no-log-prefix --since "$LOGSINCE" postgres > "$L/pg-cutover.log" 2>&1 || true
counts 2-new

# --- 4. Idempotency ---------------------------------------------------------------------------------------------
step cutover-again "$here/cutover.sh" "$NEW"
grep -q 'already on' "$L/cutover-again.log" || fail "second cutover.sh did not see it was already on $NEW"
step data-rerun-dry-run "$here/migrate-data.sh" --dry-run --report "$W/data-rerun.tsv"
grep -q 'preferences to convert (dry run, nothing written): 0 user(s), 0 value(s)' "$L/data-rerun-dry-run.log" \
  || fail "data step rerun would still convert preferences"
grep -q 'dry run, 0 sequence(s) would be moved' "$L/data-rerun-dry-run.log" \
  || fail "data step rerun would still move sequences"

# --- 5. Rollback, then roll forward ----------------------------------------------------------------------------
step rollback "$here/rollback.sh"
RB_START=n/a
if wait_health; then RB_START=$(start_to_health); fi
sleep 5
counts 3-rollback
# docs/GATES.md G4 Rollback: the old backend never touches `sessions`; empty it before the new one starts again.
psqlc -c "TRUNCATE sessions" >/dev/null 2>&1 || fail "TRUNCATE sessions before the roll forward"
LOGSINCE2=$(date -u +%Y-%m-%dT%H:%M:%SZ)
step rollforward "$here/cutover.sh" "$NEW"
RF_START=n/a
if wait_health; then RF_START=$(start_to_health); fi
dc logs --no-color --no-log-prefix --since "$LOGSINCE2" postgres > "$L/pg-rollforward.log" 2>&1 || true
sleep 5
counts 4-rollforward
NEW_HEALTH=$(curl -s -m 5 -H "Authorization: Bearer $(grep '^HEALTH_TOKEN=' "$P/.env" | cut -d= -f2)" "$HEALTH_URL" \
  | grep -o '"status":"[a-z]*"' | head -n1 | cut -d'"' -f4 || true)

# --- 6. Report ----------------------------------------------------------------------------------------------
# Start-up statements of the new image (migrations): CREATE INDEX, the is_deleted backfill and other DDL on
# existing tables, with their duration. Only the index or table name goes to the report, never the text.
startup_sql() {
  awk '
    function flush() { if (d != "" && lbl != "") printf "%s\t%.0f\n", lbl, d; d = ""; lbl = "" }
    /^[0-9]{4}-[0-9]{2}-[0-9]{2} / {
      flush()
      if (match($0, /duration: [0-9.]+ ms/)) { d = substr($0, RSTART + 10, RLENGTH - 13) + 0 }
    }
    d != "" && lbl == "" {
      line = toupper($0)
      if (match(line, /CREATE (UNIQUE )?INDEX (CONCURRENTLY )?(IF NOT EXISTS )?[A-Z0-9_]+/)) {
        n = split(substr(line, RSTART, RLENGTH), w, " "); lbl = "CREATE INDEX " tolower(w[n])
      } else if (match(line, /UPDATE MESSAGES SET IS_DELETED/)) { lbl = "UPDATE messages SET is_deleted (0003)" }
      else if (match(line, /ALTER TABLE (IF EXISTS )?(ONLY )?[A-Z0-9_]+ /)) {
        n = split(substr(line, RSTART, RLENGTH - 1), w, " "); lbl = "ALTER TABLE " tolower(w[n])
      }
    }
    END { flush() }
  ' "$1" | awk -F'\t' '{ t[$1] += $2; c[$1]++ } END { for (k in t) printf "%s\t%d\t%d\n", k, t[k], c[k] }' | sort -t$'\t' -k2,2nr
}

# Expected differences, from the block of docs/GATES.md G4 (kind, table glob, reason).
EXPECTED=$W/expected.txt
awk '/<!-- rehearse-expected:begin -->/ {on=1; next} /<!-- rehearse-expected:end -->/ {on=0} on && /^(new|grow|shrink) / {print}' \
  "$repo/docs/GATES.md" > "$EXPECTED"
[ -s "$EXPECTED" ] || fail "no expected list (rehearse-expected block) in docs/GATES.md"

# rows per table and sequences of one counts file: "kind<TAB>name<TAB>n".
volumes() { awk -F'\t' '$1 == "rows" || $1 == "sequence" { print $1 "\t" $2 "\t" $3 }' "$W/counts-$1.tsv" 2>/dev/null; }

# Compares two counts files and explains each table that moved. Prints markdown rows; FAIL/WARN lines to $W/verdict.
explain() {
  local a=$1 b=$2 label=$3
  awk -F'\t' -v label="$label" -v verdict="$W/verdict" '
    function expected(kind, t,   i) {
      for (i = 1; i <= ne; i++) if (ek[i] == kind && match(t, "^" eg[i] "$")) return er[i]
      return ""
    }
    FILENAME == ARGV[1] { n = split($0, f, /[ \t]+/); ne++; ek[ne] = f[1]
      g = f[2]; gsub(/\*/, "[a-z0-9_]*", g); eg[ne] = g
      r = ""; for (i = 3; i <= n; i++) r = r (i > 3 ? " " : "") f[i]; er[ne] = r; next }
    FILENAME == ARGV[2] { if ($1 == "rows") A[$2] = $3; else SA[$2] = $3; next }
    { if ($1 == "rows") B[$2] = $3; else SB[$2] = $3 }
    END {
      for (t in B) if (!(t in A)) {
        why = expected("new", t)
        if (why != "") printf "| %s | new | %d | expected: %s |\n", t, B[t], why
        else { printf "| %s | new | %d | **not in the expected list** |\n", t, B[t]; print "WARN " label ": new table " t " not in the expected list" >> verdict }
      }
      for (t in A) {
        if (!(t in B)) { printf "| %s | %d | gone | **table removed** |\n", t, A[t]; print "FAIL " label ": table " t " removed" >> verdict; continue }
        if (B[t] == A[t]) continue
        d = B[t] - A[t]
        if (d > 0) {
          why = expected("grow", t)
          if (why != "") printf "| %s | %d | %d | +%d, expected: %s |\n", t, A[t], B[t], d, why
          else { printf "| %s | %d | %d | +%d, **not in the expected list** |\n", t, A[t], B[t], d; print "WARN " label ": " t " grew by " d >> verdict }
        } else {
          why = expected("shrink", t)
          if (why != "") printf "| %s | %d | %d | %d, expected: %s |\n", t, A[t], B[t], d, why
          else { printf "| %s | %d | %d | %d, **rows lost** |\n", t, A[t], B[t], d; print "FAIL " label ": " t " lost " (-d) " row(s)" >> verdict }
        }
      }
      for (s in SA) if ((s in SB) && SB[s] < SA[s]) print "FAIL " label ": sequence " s " went back" >> verdict
    }
  ' "$EXPECTED" <(volumes "$a") <(volumes "$b") | sort
}

summary_lines() {
  grep -hoE '(migrate-data|resync-sequences): (preferences [^:]*: .*|volumes checked: .*|dry run, [0-9]+ sequence\(s\) would be moved|done, [0-9]+ sequence\(s\) moved|[0-9]+ user\(s\) with preferences that are not a JSON object.*|[0-9]+ value\(s\) .*|[0-9]+ hiddenFolders .*)' "$@" 2>/dev/null \
    | sed 's/^/    /' || true
}

: > "$W/verdict"
D01=$(explain 0-restored 1-old "old image start")
D12=$(explain 1-old 2-new "cutover")
D23=$(explain 2-new 3-rollback "rollback")
D34=$(explain 3-rollback 4-rollforward "roll forward")
for f in "${FAILS[@]}"; do echo "FAIL run: $f" >> "$W/verdict"; done
if grep -q '^FAIL' "$W/verdict"; then VERDICT=FAIL; elif grep -q '^WARN' "$W/verdict"; then VERDICT=WARN; else VERDICT=PASS; fi

total() { awk -F'\t' -v t="$2" '$1 == "rows" && $2 == t { print $3; f = 1 } END { if (!f) print "n/a" }' "$W/counts-$1.tsv" 2>/dev/null; }
ntables() { awk -F'\t' '$1 == "rows"' "$W/counts-$1.tsv" 2>/dev/null | wc -l; }
nrows() { awk -F'\t' '$1 == "rows" { s += $3 } END { print s + 0 }' "$W/counts-$1.tsv" 2>/dev/null; }
ngroups() { awk -F'\t' -v m="$2" '$1 == m' "$W/counts-$1.tsv" 2>/dev/null | wc -l; }
rc() { cat "$L/$1.rc" 2>/dev/null || echo n/a; }

table_rows() {
  join -t$'\t' -a1 -a2 -e - -o '0,1.2,2.2' \
    <(awk -F'\t' '$1 == "rows" { print $2 "\t" $3 }' "$W/counts-0-restored.tsv" | sort) \
    <(awk -F'\t' '$1 == "rows" { print $2 "\t" $3 }' "$W/counts-2-new.tsv" | sort) \
  | join -t$'\t' -a1 -e - -o '0,1.2,1.3,2.2' - \
    <(awk -F'\t' '$1 == "rows" { print $2 "\t" $3 }' "$W/counts-3-rollback.tsv" | sort) \
  | join -t$'\t' -a1 -e - -o '0,1.2,1.3,1.4,2.2' - \
    <(awk -F'\t' '$1 == "rows" { print $2 "\t" $3 }' "$W/counts-4-rollforward.tsv" | sort) \
  | awk -F'\t' '{ printf "| %s | %s | %s | %s | %s |\n", $1, $2, $3, $4, $5 }'
}

diff_block() {
  if [ -z "$2" ]; then echo "No table changed."; else
    printf '| table | before | after | explanation |\n| --- | --- | --- | --- |\n%s\n' "$2"; fi
}

umask 077
{
  echo "# G4 rehearsal on a copy of production"
  echo
  echo "Verdict: **$VERDICT**. $(date -u '+%Y-%m-%d %H:%M UTC'), on $(hostname), checkout $(git -C "$repo" rev-parse --short HEAD)."
  echo "Counts and timings only: no name, address, folder, id or message content."
  echo
  echo "- old image: \`$OLD\` (version $(version "$OLD"), $(digest "$OLD")), new image: \`$NEW\` ($(digest "$NEW"))"
  echo "- dump: $fmt, $(du -h "$DUMP" | cut -f1); restored database $DBSIZE, \`messages\` with indexes $MSGSIZE"
  echo "- copy isolated: internal network (egress checked: $egress), fresh ENCRYPTION_KEY, no OAuth client, no VAPID"
  echo "- $(ntables 0-restored) tables, $(nrows 0-restored) rows; users $(total 0-restored users), mail accounts $(total 0-restored email_accounts), messages $(total 0-restored messages), folders with messages $(ngroups 0-restored 'messages per folder')"
  echo "- HEALTH_TIMEOUT $HEALTH_TIMEOUT s; health after the roll forward: ${NEW_HEALTH:-n/a}"
  echo
  echo "## Timings (s)"
  echo
  echo "| step | script | API unavailable | start to healthy | exit |"
  echo "| --- | --- | --- | --- | --- |"
  echo "| restore ($fmt) | $(secs restore-start restore-end) | | | 0 |"
  echo "| analyze | $(secs analyze-start analyze-end) | | | |"
  echo "| old image start on the copy | $(secs old-start old-end) | | $OLD_START | 0 |"
  echo "| data step dry run (old running) | $(secs data-dry-run-start data-dry-run-end) | $(down_between data-dry-run-start data-dry-run-end) | | $(rc data-dry-run) |"
  echo "| cutover.sh --dry-run | $(secs cutover-dry-run-start cutover-dry-run-end) | | | $(rc cutover-dry-run) |"
  echo "| **cutover.sh** | $(secs cutover-start cutover-end) | $(down_between cutover-start cutover-end) | $CUT_START | $(rc cutover) |"
  echo "| cutover.sh again (idempotent) | $(secs cutover-again-start cutover-again-end) | $(down_between cutover-again-start cutover-again-end) | | $(rc cutover-again) |"
  echo "| data step rerun, dry run | $(secs data-rerun-dry-run-start data-rerun-dry-run-end) | | | $(rc data-rerun-dry-run) |"
  echo "| **rollback.sh** | $(secs rollback-start rollback-end) | $(down_between rollback-start rollback-end) | $RB_START | $(rc rollback) |"
  echo "| roll forward (cutover.sh) | $(secs rollforward-start rollforward-end) | $(down_between rollforward-start rollforward-end) | $RF_START | $(rc rollforward) |"
  echo
  echo "Search indexes (background, after health): ${INDEX_MSG:-no log line within ${INDEX_WAIT}s}${INDEX_MS:+, $INDEX_MS ms}."
  echo
  echo "### Start-up migrations of the new image (from the postgres log, ms)"
  echo
  echo "| statement | first cutover (start, then background search indexes) | roll forward |"
  echo "| --- | --- | --- |"
  join -t$'\t' -a1 -a2 -e - -o '0,1.2,2.2' <(startup_sql "$L/pg-cutover.log" | cut -f1,2 | sort) \
    <(startup_sql "$L/pg-rollforward.log" | cut -f1,2 | sort) | sort -t$'\t' -k2,2nr \
    | awk -F'\t' '{ printf "| %s | %s | %s |\n", $1, $2, $3 }'
  echo
  echo "0012 (\`idx_messages_thread_page\`, \`idx_messages_account_message_id_lower\`), 0020 if present, and 0003 run"
  echo "in the start-up transaction before the server listens: their sum counts against HEALTH_TIMEOUT."
  echo
  echo "## Data step"
  echo
  echo "Dry run, old backend running:"; summary_lines "$L/data-dry-run.log"
  echo; echo "Cutover (apply):"; summary_lines "$L/cutover.log"
  echo; echo "Rerun, dry run (must convert nothing and move nothing):"; summary_lines "$L/data-rerun-dry-run.log"
  echo; echo "Rollback (revert):"; summary_lines "$L/rollback.log"
  echo; echo "Roll forward (apply again):"; summary_lines "$L/rollforward.log"
  echo
  echo "## Volumes"
  echo
  echo "| table | restored | after cutover | after rollback | after roll forward |"
  echo "| --- | --- | --- | --- | --- |"
  table_rows
  echo
  moved=$(join -t$'\t' <(awk -F'\t' '$1 == "sequence" { print $2 "\t" $3 }' "$W/counts-1-old.tsv" | sort) \
    <(awk -F'\t' '$1 == "sequence" { print $2 "\t" $3 }' "$W/counts-2-new.tsv" | sort) | awk -F'\t' '$3 != $2' | wc -l)
  echo "Sequences: $(awk -F'\t' '$1 == "sequence"' "$W/counts-0-restored.tsv" | wc -l) after the restore, $moved moved by the cutover."
  echo
  echo "### Differences, explained against docs/GATES.md G4 (rehearse-expected)"
  echo
  echo "Old image start on the restored copy:"; echo; diff_block x "$D01"; echo
  echo "Cutover (old running, then new healthy and the search indexes built):"; echo; diff_block x "$D12"; echo
  echo "Rollback:"; echo; diff_block x "$D23"; echo
  echo "Roll forward:"; echo; diff_block x "$D34"; echo
  echo "## Findings"
  echo
  if [ -s "$W/verdict" ]; then sed 's/^/- /' "$W/verdict"; else echo "None."; fi
} > "$REPORT"
chmod 600 "$REPORT"
echo
say "report: $REPORT (verdict $VERDICT)"
[ "$VERDICT" != FAIL ]
