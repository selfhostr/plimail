#!/usr/bin/env bash
# Put the saved pre-cutover override back and restart plimail. See USAGE.txt.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"

SAVED=
for a in "$@"; do
  case $a in
    --dry-run) DRY=1 ;;
    -*) die "unknown flag $a" ;;
    *) [ -z "$SAVED" ] || die "one file only"; SAVED=$a ;;
  esac
done
# Default: the most recent saved override.
[ -n "$SAVED" ] || SAVED=$(ls -1 "$DIR"/backups/override-pre-cutover-*.yml 2>/dev/null | sort | tail -n1 || true)
[ -n "$SAVED" ] && [ -f "$SAVED" ] || die "no saved override found (backups/override-pre-cutover-*.yml)"

say "restoring $SAVED"
run cp -p "$SAVED" "$DIR/docker-compose.override.yml"
run docker compose --project-directory "$DIR" up -d --no-deps plimail
wait_health || die "rolled back but $HEALTH_URL is still not healthy: check the logs"
say "healthy after rollback"
