#!/usr/bin/env bash
# Put the saved pre-cutover override back and restart plimail. See USAGE.txt.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"

SAVED=
KEEP_PREFS=0
for a in "$@"; do
  case $a in
    --dry-run) DRY=1 ;;
    --keep-preferences) KEEP_PREFS=1 ;;
    -*) die "unknown flag $a" ;;
    *) [ -z "$SAVED" ] || die "one file only"; SAVED=$a ;;
  esac
done
# Default: the most recent saved override.
[ -n "$SAVED" ] || SAVED=$(ls -1 "$DIR"/backups/override-pre-cutover-*.yml 2>/dev/null | sort | tail -n1 || true)
[ -n "$SAVED" ] && [ -f "$SAVED" ] || die "no saved override found (backups/override-pre-cutover-*.yml)"

say "restoring $SAVED"
# The data step of cutover.sh converted some preferences to the new shapes, which the old frontend does not
# read (hiddenFolders as a list, for one): with the new backend stopped, put back the original of every value
# the user has not changed since (migrate-data.sh --revert; a value changed since stays). A failure here does
# not stop the rollback: run `migrate-data.sh --revert` again later. --keep-preferences skips it.
if [ "$KEEP_PREFS" = 0 ]; then
  run docker compose --project-directory "$DIR" stop plimail
  if [ "$DRY" = 1 ]; then
    printf '+ %s/migrate-data.sh --revert\n' "$here"
  else
    "$here/migrate-data.sh" --revert \
      || say "WARNING: the preferences were not put back; run $here/migrate-data.sh --revert by hand" >&2
  fi
fi
run cp -p "$SAVED" "$DIR/docker-compose.override.yml"
run docker compose --project-directory "$DIR" up -d --no-deps plimail
wait_health || die "rolled back but $HEALTH_URL is still not healthy: check the logs"
say "healthy after rollback"
