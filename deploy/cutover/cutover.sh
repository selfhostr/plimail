#!/usr/bin/env bash
# Switch the production stack to a new Plimail image. See USAGE.txt.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"

ALLOW_DIRTY=0
IMAGE=
for a in "$@"; do
  case $a in
    --dry-run) DRY=1 ;;
    --allow-dirty) ALLOW_DIRTY=1 ;;
    -*) die "unknown flag $a" ;;
    *) [ -z "$IMAGE" ] || die "one image only"; IMAGE=$a ;;
  esac
done
[ -n "$IMAGE" ] || die "usage: cutover.sh [--dry-run] [--allow-dirty] <new-image>"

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
  dirty=$(git -C "$DIR" status --porcelain --untracked-files=no)
  [ -z "$dirty" ] || die "uncommitted changes in $DIR (commit, or pass --allow-dirty):
$dirty"
fi
compose ps --status running --services 2>/dev/null | grep -qx postgres \
  || [ "$DRY" = 1 ] || die "postgres is not running; refusing to cut over without a dump"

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
fi
run cp -p "$OVERRIDE" "$SAVED"

if [ "$DRY" = 1 ]; then
  printf '+ set services.plimail.image: %s -> %s in %s\n' "$CURRENT" "$IMAGE" "$OVERRIDE"
else
  tmp=$(mktemp "$DIR/.override.XXXXXX")
  awk -v img="$IMAGE" '
    /^services:/ {s=1}
    s && /^  plimail:/ {p=1; print; next}
    p && /^  [^ ]/ {p=0}
    p && /^    image:/ {print "    image: " img; next}
    {print}
  ' "$OVERRIDE" > "$tmp"
  cat "$tmp" > "$OVERRIDE"; rm -f "$tmp"
fi
run docker compose --project-directory "$DIR" up -d plimail

if wait_health; then
  say "healthy on $IMAGE"
  say "next: log in, open a mailbox, send and receive a test mail, watch the logs"
  say "  (docker compose logs -f plimail) for an hour. Dump: $DUMP"
  say "rollback: $here/rollback.sh $SAVED"
  exit 0
fi

say "NOT healthy after ${HEALTH_TIMEOUT}s: rolling back" >&2
"$here/rollback.sh" "$SAVED" || die "ROLLBACK FAILED too: act by hand (saved override: $SAVED, dump: $DUMP)"
die "cutover to $IMAGE failed, rolled back to $CURRENT"
