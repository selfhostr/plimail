#!/usr/bin/env bash
# Switch the production stack to a new Plimail image. See USAGE.txt.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"

ALLOW_DIRTY=0
SKIP_DATA=0
IMAGE=
for a in "$@"; do
  case $a in
    --dry-run) DRY=1 ;;
    --allow-dirty) ALLOW_DIRTY=1 ;;
    --skip-data-step) SKIP_DATA=1 ;;
    -*) die "unknown flag $a" ;;
    *) [ -z "$IMAGE" ] || die "one image only"; IMAGE=$a ;;
  esac
done
[ -n "$IMAGE" ] || die "usage: cutover.sh [--dry-run] [--allow-dirty] [--skip-data-step] <new-image>"

OVERRIDE=$DIR/docker-compose.override.yml
[ -f "$DIR/docker-compose.yml" ] || die "no docker-compose.yml in $DIR"
[ -f "$OVERRIDE" ] || die "no docker-compose.override.yml in $DIR"

# Current pin; an override without one is not the layout this script knows.
CURRENT=$(awk '
  /^services:/ {s=1; next}
  s && /^  plimail:/ {p=1; next}
  p && /^  [^ ]/ {p=0}
  p && /^    image:/ {sub(/^    image:[ \t]*/, ""); gsub(/["'\'']/, ""); print; exit}
' "$OVERRIDE")
[ -n "$CURRENT" ] || die "services.plimail.image not found in the override; refusing to guess"

if [ "$CURRENT" = "$IMAGE" ]; then
  say "already on $IMAGE, nothing to do (re-checking health)"
  wait_health || die "already pinned to $IMAGE but $HEALTH_URL is not healthy"
  say "healthy"; exit 0
fi

# An unclear tree could mix unreviewed edits into the cutover.
if git -C "$DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 && [ "$ALLOW_DIRTY" = 0 ]; then
  # Only the compose directory: in production it is a git-excluded folder of a whole checkout.
  dirty=$(git -C "$DIR" status --porcelain --untracked-files=no -- .)
  [ -z "$dirty" ] || die "uncommitted changes in $DIR (commit, or pass --allow-dirty):
$dirty"
fi
compose ps --status running --services 2>/dev/null | grep -qx postgres \
  || [ "$DRY" = 1 ] || die "postgres is not running; refusing to cut over without a dump"

# The new image must accept this configuration before the old one stops: --check-config=cutover validates
# the whole startup configuration without opening the database or the network (the run has none anyway),
# and also refuses a shadow guard left on or a missing HEALTH_TOKEN. Exit 0 and `config ok` last, or nothing
# is touched.
# `timeout --foreground`: without it timeout moves docker into a background process group, which a terminal (screen,
# tmux) stops on its first read, so the step hung or failed there.
if [ "$DRY" = 1 ]; then
  printf '+ preflight: %s --check-config=cutover with the service environment and no network\n' "$IMAGE"
else
  say "preflight: $IMAGE against this configuration"
  pre=$(mktemp "$DIR/.preflight.XXXXXX")
  printf 'services:\n  plimail:\n    image: %s\n    network_mode: none\n    restart: "no"\n' "$IMAGE" > "$pre"
  out=$(cd "$DIR" && timeout --foreground 120 docker compose -f docker-compose.yml -f docker-compose.override.yml -f "$pre" \
    run --rm --no-deps -T plimail node dist/server.mjs --check-config=cutover 2>&1) && ok=1 || ok=0
  rm -f "$pre"
  [ "$ok" = 1 ] && [ "$(printf '%s\n' "$out" | tail -n 1)" = 'config ok' ] \
    || die "$IMAGE refuses this configuration (nothing changed):
$out"
fi

# Then the database: --check-config=schema reads the production database (read only, applies nothing) and
# refuses what the start would refuse, such as an old backend schema missing migrations. Only now, after the
# preflight above proved the image has the check modes (an image without them would start instead), does it
# run with the compose network, to reach postgres; PGOPTIONS makes every transaction of the session read only.
# Exit 0 and `schema ok` last, or nothing is touched.
if [ "$DRY" = 1 ]; then
  printf '+ schema check: %s --check-config=schema against the database, read only\n' "$IMAGE"
else
  say "schema check: $IMAGE against the database (read only)"
  pre=$(mktemp "$DIR/.schemacheck.XXXXXX")
  printf 'services:\n  plimail:\n    image: %s\n    restart: "no"\n' "$IMAGE" > "$pre"
  out=$(cd "$DIR" && timeout --foreground 120 docker compose -f docker-compose.yml -f docker-compose.override.yml -f "$pre" \
    run --rm --no-deps -T -e 'PGOPTIONS=-c default_transaction_read_only=on' plimail \
    node dist/server.mjs --check-config=schema 2>&1) && ok=1 || ok=0
  rm -f "$pre"
  [ "$ok" = 1 ] && [ "$(printf '%s\n' "$out" | tail -n 1)" = 'schema ok' ] \
    || die "$IMAGE refuses this database (nothing changed):
$out"
  printf '%s\n' "$out" | grep '^warning:' || true
fi

STAMP=$(date +%Y%m%d-%H%M%S)
BACKUPS=$DIR/backups
DUMP=$BACKUPS/pre-cutover-$STAMP.dump
SAVED=$BACKUPS/override-pre-cutover-$STAMP.yml

umask 077
run mkdir -p "$BACKUPS"
if [ "$DRY" = 1 ]; then
  printf '+ docker compose exec -T postgres pg_dump -U mailflow -Fc mailflow > %s\n' "$DUMP"
else
  compose exec -T postgres pg_dump -U mailflow -Fc mailflow > "$DUMP" || { rm -f "$DUMP"; die "pg_dump failed"; }
  [ -s "$DUMP" ] || { rm -f "$DUMP"; die "pg_dump produced an empty file"; }
  say "dump: $DUMP ($(du -h "$DUMP" | cut -f1))"
fi
run cp -p "$OVERRIDE" "$SAVED"

# Point of no return: from the stop of the old backend below (from the switch with --skip-data-step), a
# failure must not leave production down. Under `set -e` a failing step (the stop, the data step, mktemp, awk,
# the switch) would end the script with plimail stopped and nothing started; Ctrl-C, a TERM or a hangup (an SSH
# session that drops) would do the same. So a failure, a signal or a health timeout from here on runs
# rollback.sh: the data revert (migrate-data.sh --revert, a no-op when nothing was converted), the saved
# override back and the old backend started again. Once only: the traps are cleared first, and INT, TERM, HUP
# and PIPE (a `| tee` whose tee died with the session) are ignored meanwhile. rollback.sh runs in its own
# session (setsid), so that a second Ctrl-C or the hangup of the terminal never reaches it or its docker
# commands (the docker CLI takes SIGINT back even when it is ignored), with its output in backups/rollback-<stamp>.log: the terminal may be gone. Logging is best
# effort and `set -e` is off in there, so that a dead terminal cannot stop the rollback.
ROLLED_BACK=0
STAGE="old backend stopped"
ROLLBACK_LOG=$BACKUPS/rollback-$STAMP.log
note() { say "$*" >&2 2>/dev/null || true; say "$*" >> "$ROLLBACK_LOG" 2>/dev/null || true; }
roll_back() {
  set +e
  local why=$1 code=$2
  # errtrace also runs the trap in a command substitution: there it only fails, so that its caller rolls back.
  [ "$BASHPID" = "$$" ] || exit "$code"
  [ "$ROLLED_BACK" = 0 ] || return 0
  ROLLED_BACK=1
  trap - ERR
  # PIPE too: with `cutover.sh 2>&1 | tee log` over SSH, tee dies on the hangup and the next write would kill us.
  trap '' INT TERM HUP PIPE
  note "CUTOVER FAILED after the point of no return ($STAGE): $why"
  note "rolling back to $CURRENT with $here/rollback.sh $SAVED (data revert included); log: $ROLLBACK_LOG"
  local rc from
  from=$(wc -l < "$ROLLBACK_LOG" 2>/dev/null || echo 0)
  if command -v setsid >/dev/null 2>&1; then
    setsid -w "$here/rollback.sh" "$SAVED" >> "$ROLLBACK_LOG" 2>&1 < /dev/null; rc=$?
  else
    "$here/rollback.sh" "$SAVED" >> "$ROLLBACK_LOG" 2>&1 < /dev/null; rc=$?
  fi
  tail -n "+$((from + 1))" "$ROLLBACK_LOG" >&2 2>/dev/null
  if [ "$rc" = 0 ]; then
    note "rolled back: $CURRENT is running again (dump: $DUMP)"
    note "error: cutover to $IMAGE failed ($why), rolled back to $CURRENT"
  else
    note "error: ROLLBACK FAILED too: act by hand (saved override: $SAVED, dump: $DUMP, then $here/migrate-data.sh --revert)"
  fi
  exit "$code"
}
arm_rollback() {
  [ "$DRY" = 0 ] || return 0
  # errtrace (-E): a failure inside a function, such as `run docker compose stop`, runs the trap too.
  set -E
  trap 'roll_back "exit $? from: $BASH_COMMAND" 1' ERR
  trap 'roll_back "interrupted (SIGINT)" 130' INT
  trap 'roll_back "terminated (SIGTERM)" 143' TERM
  trap 'roll_back "hangup (SIGHUP: the terminal or the SSH session went away)" 129' HUP
}

# Data step (migrate-data.sh, docs/GATES.md G4): with the old backend stopped, so that nothing writes
# meanwhile and the old frontend never reads a converted preference, convert the preferences (originals kept in
# cutover_preferences_backup), move every sequence past its rows and check the volumes before and after, in one
# transaction. Any difference rolls it back: the old backend is started again on its unchanged image.
# --skip-data-step leaves it out (a database the step already ran on is fine too: it is idempotent).
if [ "$SKIP_DATA" = 1 ]; then
  say "data step skipped (--skip-data-step)"
else
  arm_rollback
  run docker compose --project-directory "$DIR" stop plimail
  if [ "$DRY" = 1 ]; then
    printf '+ %s/migrate-data.sh --report %s\n' "$here" "$BACKUPS/migrate-data-$STAMP.tsv"
  elif ! "$here/migrate-data.sh" --report "$BACKUPS/migrate-data-$STAMP.tsv"; then
    # Its transaction rolled back as a rule; the revert of the rollback also covers a failure after its COMMIT.
    roll_back "the data step failed" 1
  fi
  STAGE="data step done"
fi

if [ "$DRY" = 1 ]; then
  printf '+ set services.plimail.image: %s -> %s in %s\n' "$CURRENT" "$IMAGE" "$OVERRIDE"
else
  [ "$SKIP_DATA" = 0 ] || { arm_rollback; STAGE="switch (--skip-data-step)"; }
  tmp=$(mktemp "$DIR/.override.XXXXXX")
  awk -v img="$IMAGE" '
    /^services:/ {s=1}
    s && /^  plimail:/ {p=1; print; next}
    p && /^  [^ ]/ {p=0}
    p && /^    image:/ {print "    image: " img; next}
    {print}
  ' "$OVERRIDE" > "$tmp"
  cat "$tmp" > "$OVERRIDE"; rm -f "$tmp"
  STAGE="override set to $IMAGE"
fi
# --no-deps: postgres and redis stay as they run, even when their definition drifted from the file.
say "switching plimail to $IMAGE"
run docker compose --project-directory "$DIR" up -d --no-deps plimail
STAGE="$IMAGE started"
say "started, waiting for $HEALTH_URL"

if wait_health; then
  trap - ERR INT TERM HUP PIPE
  say "healthy on $IMAGE"
  say "next: log in, open a mailbox, send and receive a test mail, watch the logs"
  say "  (docker compose logs -f plimail) for an hour. Dump: $DUMP"
  say "rollback: $here/rollback.sh $SAVED (puts the original preferences back too)"
  exit 0
fi

roll_back "$IMAGE NOT healthy after ${HEALTH_TIMEOUT}s" 1
