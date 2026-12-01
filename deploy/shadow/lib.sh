# shellcheck shell=bash
# Shared by start.sh, stop.sh, compare.sh and test.sh. Sourced, not run.
# Settings come from the environment, then from deploy/shadow/.env (the environment wins).

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# The three switches of a shadow run. Each must be exactly "1" in the running process.
GUARDS=(IMAP_READ_ONLY SMTP_DISABLED CALDAV_READ_ONLY)
# What the image prints at boot when it honours a switch, so an image that ignores one is caught
# (packages/imap/src/engine/index.ts, apps/api/src/main.ts). CALDAV_READ_ONLY prints nothing: only its
# value in the process environment is checked.
# shellcheck disable=SC2034 # used by the scripts that source this file
GUARD_LOG_IMAP='IMAP_READ_ONLY: the mail engine will not change any mailbox'
# shellcheck disable=SC2034
GUARD_LOG_SMTP='SMTP_DISABLED: every send is refused and no SMTP server is contacted'

say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

load_env() {
  local line key
  if [ -f "$HERE/.env" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      case $line in '' | '#'*) continue ;; esac
      key=${line%%=*}
      [[ $key =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
      [ -n "${!key+x}" ] || export "$key=${line#*=}"
    done <"$HERE/.env"
  fi
  export SHADOW_PORT=${SHADOW_PORT:-8098} SHADOW_DB_PORT=${SHADOW_DB_PORT:-5498}
  export SHADOW_UID=${SHADOW_UID:-$(id -u)} SHADOW_GID=${SHADOW_GID:-$(id -g)}
}

# SHADOW_OVERRIDE: an extra compose file (the lab rehearsal and test.sh use one).
compose() {
  docker compose --project-directory "$HERE" -f "$HERE/compose.yml" \
    ${SHADOW_OVERRIDE:+-f "$SHADOW_OVERRIDE"} "$@"
}

# compose needs every required variable even to stop; placeholders are enough for that.
placeholders() {
  export ENCRYPTION_KEY=${ENCRYPTION_KEY:-unused} SESSION_SECRET=${SESSION_SECRET:-unused}
  export OLD_DATABASE_URL=${OLD_DATABASE_URL:-unused}
}

# One variable from a container's configured environment, empty when unset.
container_env() {
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" | sed -n "s/^$2=//p" | head -n 1
}

urlencode() {
  local s=$1 out='' c i
  for ((i = 0; i < ${#s}; i++)); do
    c=${s:i:1}
    case $c in [A-Za-z0-9._~-]) out+=$c ;; *) out+=$(printf '%%%02X' "'$c") ;; esac
  done
  printf '%s' "$out"
}

# The old database as seen from SOURCE_CONTAINER (a running postgres container). SOURCE_DB_USER and
# SOURCE_DB_NAME override what the container was created with.
source_db() {
  [ -n "${SOURCE_CONTAINER:-}" ] || die "SOURCE_CONTAINER is not set (the old backend's postgres container)"
  [ "$(docker inspect -f '{{.State.Running}}' "$SOURCE_CONTAINER" 2>/dev/null)" = true ] ||
    die "source container $SOURCE_CONTAINER is not running"
  SRC_USER=${SOURCE_DB_USER:-$(container_env "$SOURCE_CONTAINER" POSTGRES_USER)}
  SRC_USER=${SRC_USER:-postgres}
  SRC_DB=${SOURCE_DB_NAME:-$(container_env "$SOURCE_CONTAINER" POSTGRES_DB)}
  SRC_DB=${SRC_DB:-$SRC_USER}
}

# OLD_DATABASE_URL for the comparison, unless given: the source container's address, which the
# host (and so the host-network compare container) can reach, and its POSTGRES_PASSWORD.
old_database_url() {
  [ -n "${OLD_DATABASE_URL:-}" ] && return 0
  source_db
  local ip pass
  ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$SOURCE_CONTAINER" | awk '{print $1}')
  pass=$(container_env "$SOURCE_CONTAINER" POSTGRES_PASSWORD)
  [ -n "$ip" ] || die "no address for $SOURCE_CONTAINER: set OLD_DATABASE_URL"
  [ -n "$pass" ] || die "no POSTGRES_PASSWORD on $SOURCE_CONTAINER: set OLD_DATABASE_URL"
  OLD_DATABASE_URL="postgres://$(urlencode "$SRC_USER"):$(urlencode "$pass")@$ip:5432/$(urlencode "$SRC_DB")"
  export OLD_DATABASE_URL
}

oneline() { awk 'NF { printf "%s%s", (n++ ? "; " : ""), $0 } END { print "" }'; }

# Prints one line per switch that is not exactly 1 in the given NAME=VALUE lines.
missing_guards() {
  local env=$1 g
  for g in "${GUARDS[@]}"; do
    if grep -qx "$g=1" <<<"$env"; then continue; fi
    if grep -q "^$g=" <<<"$env"; then say "$g=$(sed -n "s/^$g=//p" <<<"$env" | head -n 1), must be 1"; else say "$g is not set"; fi
  done
}
