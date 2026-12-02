# Shared by cutover.sh and rollback.sh. Sourced, not run.
# Environment: PLIMAIL_DIR (compose directory, default: current), HEALTH_URL, HEALTH_TIMEOUT (s).

DRY=0
DIR=${PLIMAIL_DIR:-$PWD}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:8097/api/health}
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-120}

say() { printf '[%s] %s\n' "$(date +%T)" "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# Runs a command, or only prints it under --dry-run.
run() {
  if [ "$DRY" = 1 ]; then printf '+ %s\n' "$*"; else "$@"; fi
}

compose() { (cd "$DIR" && docker compose "$@"); }

# Polls HEALTH_URL until it answers 2xx; false after HEALTH_TIMEOUT seconds.
wait_health() {
  if [ "$DRY" = 1 ]; then
    printf '+ wait up to %ss for %s\n' "$HEALTH_TIMEOUT" "$HEALTH_URL"; return 0
  fi
  local end=$((SECONDS + HEALTH_TIMEOUT))
  while [ "$SECONDS" -lt "$end" ]; do
    if curl -fsS -m 5 -o /dev/null "$HEALTH_URL" 2>/dev/null; then return 0; fi
    sleep 2
  done
  return 1
}
