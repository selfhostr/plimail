#!/usr/bin/env bash
# G4 data step: makes the old backend's database ready for the new one and checks its volumes. See USAGE.txt.
#
#   migrate-data.sh [--dry-run] [--report FILE]           apply (run by cutover.sh, old backend stopped)
#   migrate-data.sh --revert [--dry-run] [--report FILE]  put the original preferences back (run by rollback.sh)
#   migrate-data.sh --counts [--report FILE]              the volumes only, read only
#
# One transaction (REPEATABLE READ) on the postgres service of the compose directory: volumes before, the
# preferences converted (originals kept in cutover_preferences_backup), every sequence moved past its rows
# (apps/api/scripts/resync-sequences.sql), volumes after. Any difference raises and nothing is written.
# --dry-run runs all of it, prints what it would do and rolls back (no sequence is moved: setval is not
# undone by a rollback, so the resync only reports). The volumes go to the report (TSV, mode 600; default
# backups/migrate-data-<mode>-<stamp>.tsv). Env: PLIMAIL_DIR, PG_USER, PG_DB (default mailflow), MIGRATE_PSQL
# (a psql command line to use instead of the compose service, e.g. for a copy of the database elsewhere).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"

SQL_DIR=${MIGRATE_SQL_DIR:-$here/../../apps/api/scripts}
MODE=apply
REPORT=
FORCE=0
while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) DRY=1 ;;
    --revert) MODE=revert ;;
    --counts) MODE=counts ;;
    --force) FORCE=1 ;;
    --report) [ $# -ge 2 ] || die "--report needs a file"; REPORT=$2; shift ;;
    *) die "unknown argument $1 (usage: migrate-data.sh [--dry-run] [--revert|--counts] [--force] [--report FILE])" ;;
  esac
  shift
done
for f in migrate-legacy-data.sql resync-sequences.sql; do
  [ -f "$SQL_DIR/$f" ] || die "$SQL_DIR/$f not found (run from a checkout of plimail, or set MIGRATE_SQL_DIR)"
done

if [ -z "$REPORT" ]; then
  tag=$MODE; [ "$DRY" = 1 ] && tag=$MODE-dry-run
  REPORT=$DIR/backups/migrate-data-$tag-$(date +%Y%m%d-%H%M%S).tsv
fi
umask 077
mkdir -p "$(dirname "$REPORT")"

psql_run() {
  if [ -n "${MIGRATE_PSQL:-}" ]; then
    # shellcheck disable=SC2086 # a command line on purpose
    $MIGRATE_PSQL -X -q -At -F "$(printf '\t')" -v ON_ERROR_STOP=1
  else
    compose exec -T postgres psql -U "${PG_USER:-mailflow}" -d "${PG_DB:-mailflow}" \
      -X -q -At -F "$(printf '\t')" -v ON_ERROR_STOP=1
  fi
}

# A write (apply or --revert) only with no backend on the database: the old frontend would read converted
# values meanwhile, and the old backend's writes would race the step. cutover.sh and rollback.sh stop plimail
# first. --dry-run and --counts write nothing and run beside it. --force skips the check.
if [ "$DRY" = 0 ] && [ "$MODE" != counts ] && [ "$FORCE" = 0 ]; then
  if [ -n "${MIGRATE_PSQL:-}" ]; then
    # shellcheck disable=SC2086
    others=$(printf '%s\n' "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend';" \
      | $MIGRATE_PSQL -X -q -At -v ON_ERROR_STOP=1) || die "could not read pg_stat_activity"
    [ "$others" = 0 ] || die "$others other connection(s) to this database: stop the backend first (or --force)"
  elif compose ps --status running --services 2>/dev/null | grep -qx plimail; then
    die "the plimail service is running: stop it first (docker compose stop plimail), or pass --force"
  fi
fi

{
  echo 'BEGIN ISOLATION LEVEL REPEATABLE READ;'
  echo "SET LOCAL plimail.migrate_mode = '$MODE';"
  if [ "$DRY" = 1 ] || [ "$MODE" = counts ]; then echo "SET LOCAL plimail.dry_run = 'on';"
  else echo "SET LOCAL plimail.dry_run = 'off';"; fi
  cat "$SQL_DIR/migrate-legacy-data.sql"
  if [ "$MODE" = apply ]; then cat "$SQL_DIR/resync-sequences.sql"; fi
  if [ "$MODE" = counts ]; then echo 'SELECT * FROM pg_temp.plimail_volumes() ORDER BY 1, 2;'
  else echo 'SELECT * FROM pg_temp.plimail_migrate_finish();'; fi
  if [ "$DRY" = 1 ] || [ "$MODE" = counts ]; then echo 'ROLLBACK;'; else echo 'COMMIT;'; fi
} > "$REPORT.sql"

what=$MODE; [ "$DRY" = 1 ] && what="$MODE (dry run, rolled back)"
say "data step: $what"
if psql_run < "$REPORT.sql" > "$REPORT" 2> "$REPORT.log"; then ok=1; else ok=0; fi
rm -f "$REPORT.sql"
# The NOTICE lines are the summary; psql prefixes them with its input position.
sed -e 's/^psql:[^ ]* //' -e 's/^\(NOTICE\|WARNING\|ERROR\): */\1: /' "$REPORT.log" >&2
rm -f "$REPORT.log"
if [ "$ok" = 0 ]; then
  die "data step ($what) FAILED: the transaction was rolled back, no preference was changed (a sequence the resync already moved forward stays moved, which is harmless)"
fi
say "data step: $what done; volumes in $REPORT"
