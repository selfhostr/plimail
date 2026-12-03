# shellcheck shell=bash
# Shared by start.sh, stop.sh, compare.sh and test.sh. Sourced, not run.
# Settings come from the environment, then from deploy/shadow/.env (the environment wins).

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# The switches of a shadow run. Each must be exactly "1" in the running process.
GUARDS=(IMAP_READ_ONLY SMTP_DISABLED CALDAV_READ_ONLY PUSH_DISABLED OAUTH_REFRESH_DISABLED SIEVE_READ_ONLY CARDDAV_READ_ONLY)
# What the image prints at boot when it honours each switch, so an image that ignores one is caught:
# IMAP_READ_ONLY_BOOT_LINE (packages/imap; readOnlyEnv.test.ts keeps this copy equal), and
# SMTP_DISABLED_BOOT_LINE, CALDAV_READ_ONLY_BOOT_LINE, PUSH_DISABLED_BOOT_LINE,
# OAUTH_REFRESH_DISABLED_BOOT_LINE, SIEVE_READ_ONLY_BOOT_LINE and CARDDAV_READ_ONLY_BOOT_LINE (apps/api
# bootGuards.test.ts keeps these copies equal). All seven are mandatory: an image that does not print one
# is too old for a shadow run.
# shellcheck disable=SC2034 # used by the scripts that source this file
GUARD_LOG_IMAP='IMAP_READ_ONLY: the mail engine will not change any mailbox'
# shellcheck disable=SC2034
GUARD_LOG_SMTP='SMTP_DISABLED: every send is refused and no SMTP server is contacted'
# shellcheck disable=SC2034
GUARD_LOG_CALDAV='CALDAV_READ_ONLY: no calendar write is sent to any CalDAV server'
# shellcheck disable=SC2034
GUARD_LOG_PUSH='PUSH_DISABLED: no Web Push notification is sent to any browser'
# shellcheck disable=SC2034
GUARD_LOG_OAUTH='OAUTH_REFRESH_DISABLED: no OAuth token is refreshed and Google or Microsoft is never contacted'
# shellcheck disable=SC2034
GUARD_LOG_SIEVE='SIEVE_READ_ONLY: no Sieve script is written to any ManageSieve server'
# shellcheck disable=SC2034
GUARD_LOG_CARDDAV='CARDDAV_READ_ONLY: no address book write is sent to any CardDAV server'
# shellcheck disable=SC2034
GUARD_LOGS=("$GUARD_LOG_IMAP" "$GUARD_LOG_SMTP" "$GUARD_LOG_CALDAV" "$GUARD_LOG_PUSH" "$GUARD_LOG_OAUTH"
  "$GUARD_LOG_SIEVE" "$GUARD_LOG_CARDDAV")

say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# The compose project, and so what stop.sh runs `down -v --remove-orphans` on. Never COMPOSE_PROJECT_NAME:
# it beats compose.yml's `name:`, so a value left in a shell or in .env would point stop.sh at another
# project on the same host (prod's included). SHADOW_PROJECT comes from the environment only, and is
# plimail-shadow or test.sh's shadowtest<pid>.
if [ -n "${COMPOSE_PROJECT_NAME:-}" ]; then
  printf 'note: COMPOSE_PROJECT_NAME=%s ignored, the shadow project is fixed\n' "$COMPOSE_PROJECT_NAME" >&2
fi
unset COMPOSE_PROJECT_NAME
SHADOW_PROJECT=${SHADOW_PROJECT:-plimail-shadow}
[[ $SHADOW_PROJECT == plimail-shadow || $SHADOW_PROJECT =~ ^shadowtest[0-9]+$ ]] ||
  die "SHADOW_PROJECT=$SHADOW_PROJECT refused: plimail-shadow, or shadowtest<digits> for test.sh"

load_env() {
  local line key value
  if [ -f "$HERE/.env" ]; then
    # It holds prod's ENCRYPTION_KEY: readable by its owner only.
    [ $((8#$(stat -c %a "$HERE/.env") & 8#077)) = 0 ] || die "$HERE/.env is readable by others: chmod 600 it"
    while IFS= read -r line || [ -n "$line" ]; do
      case $line in '' | '#'*) continue ;; esac
      key=${line%%=*}
      value=${line#*=}
      [[ $key =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
      # An extra compose file can change the api's entrypoint, and the project name is what stop.sh
      # deletes: never from .env (see compose() below and SHADOW_PROJECT above).
      case $key in SHADOW_OVERRIDE | SHADOW_PROJECT | COMPOSE_PROJECT_NAME) continue ;; esac
      # As compose reads .env: one pair of surrounding quotes is not part of the value.
      if [[ $value =~ ^\"(.*)\"$ || $value =~ ^\'(.*)\'$ ]]; then value=${BASH_REMATCH[1]}; fi
      [ -n "${!key+x}" ] || export "$key=$value"
    done <"$HERE/.env"
  fi
  export SHADOW_PORT=${SHADOW_PORT:-8098} SHADOW_DB_PORT=${SHADOW_DB_PORT:-5498}
  export SHADOW_UID=${SHADOW_UID:-$(id -u)} SHADOW_GID=${SHADOW_GID:-$(id -g)}
}

# SHADOW_OVERRIDE: an extra compose file, for test.sh and the lab rehearsal only. Taken from the
# environment, never from .env; start.sh says so loudly when it is set.
compose() {
  docker compose -p "$SHADOW_PROJECT" --project-directory "$HERE" -f "$HERE/compose.yml" \
    ${SHADOW_OVERRIDE:+-f "$SHADOW_OVERRIDE"} "$@"
}

# Containers of the project that this compose.yml did not create (their first compose file is another
# one): another stack under the same name. One line each, empty when there is none.
foreign_containers() {
  local id files
  for id in $(docker ps -a -q --filter "label=com.docker.compose.project=$SHADOW_PROJECT"); do
    files=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$id")
    [ "${files%%,*}" = "$HERE/compose.yml" ] || printf '%s (%s)\n' "$id" "${files:-no compose file}"
  done
}

# `down -v --remove-orphans` on the shadow project, refused (status 1, nothing removed) when the project
# holds a container this compose.yml did not create.
shadow_down() {
  local bad
  bad=$(foreign_containers)
  if [ -n "$bad" ]; then
    printf 'error: REFUSED, project %s holds containers not created from %s, nothing removed: %s\n' \
      "$SHADOW_PROJECT" "$HERE/compose.yml" "$(tr '\n' ' ' <<<"$bad")" >&2
    return 1
  fi
  compose down -v --remove-orphans
}

random_hex() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

# One variable from a container's configured environment, empty when unset.
container_env() {
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" | sed -n "s/^$2=//p" | head -n 1
}

# A service's container in this project, found by its compose labels. Not through compose: compose
# interpolates compose.yml first and refuses even `ps` while a required variable is unset.
service_container() {
  docker ps -a -q --filter "label=com.docker.compose.project=$SHADOW_PROJECT" \
    --filter "label=com.docker.compose.service=$1" | head -n 1
}

# The values start.sh generated for this run, read back from its containers; placeholders when
# nothing runs (compose wants every required variable, even to stop).
run_values() {
  local c
  c=$(service_container db)
  SHADOW_DB_PASSWORD=${c:+$(container_env "$c" POSTGRES_PASSWORD)}
  # All of the api's, so that no compose call can see a changed api and recreate it.
  c=$(service_container api)
  HEALTH_TOKEN=${c:+$(container_env "$c" HEALTH_TOKEN)}
  SESSION_SECRET=${c:+$(container_env "$c" SESSION_SECRET)}
  ENCRYPTION_KEY=${c:+$(container_env "$c" ENCRYPTION_KEY)}
  c=$(service_container compare)
  SKIP_ACCOUNTS=${c:+$(container_env "$c" SKIP_ACCOUNTS)}
  [ -n "${OLD_DATABASE_URL:-}" ] || OLD_DATABASE_URL=${c:+$(container_env "$c" OLD_DATABASE_URL)}
  export SHADOW_DB_PASSWORD=${SHADOW_DB_PASSWORD:-unused} HEALTH_TOKEN=${HEALTH_TOKEN:-unused} SKIP_ACCOUNTS
  export ENCRYPTION_KEY=${ENCRYPTION_KEY:-unused} SESSION_SECRET=${SESSION_SECRET:-unused}
  export OLD_DATABASE_URL=${OLD_DATABASE_URL:-unused}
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

# OLD_DATABASE_URL for the comparison, unless given: the read-only role COMPARE_DB_USER /
# COMPARE_DB_PASSWORD (USAGE.txt) at the source container's address, which the host, and so the
# host-network compare container, can reach. Never the container's own superuser.
old_database_url() {
  [ -n "${OLD_DATABASE_URL:-}" ] && return 0
  source_db
  [ -n "${COMPARE_DB_USER:-}" ] && [ -n "${COMPARE_DB_PASSWORD:-}" ] ||
    die "set COMPARE_DB_USER and COMPARE_DB_PASSWORD (a pg_read_all_data role, USAGE.txt) or OLD_DATABASE_URL"
  local ip
  ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$SOURCE_CONTAINER" | awk '{print $1}')
  [ -n "$ip" ] || die "no address for $SOURCE_CONTAINER: set OLD_DATABASE_URL"
  OLD_DATABASE_URL="postgres://$(urlencode "$COMPARE_DB_USER"):$(urlencode "$COMPARE_DB_PASSWORD")@$ip:5432/$(urlencode "$SRC_DB")"
  export OLD_DATABASE_URL
}

# Prints why the role of OLD_DATABASE_URL could change the old database; nothing when it cannot.
COMPARE_ROLE_SQL="
SELECT current_user || ' is a superuser or has CREATEROLE/CREATEDB/REPLICATION/BYPASSRLS'
  FROM pg_roles WHERE rolname = current_user
   AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
UNION ALL
SELECT current_user || ' can write to ' || count(*) || ' table(s)'
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
   AND has_table_privilege(c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')
HAVING count(*) > 0
UNION ALL
SELECT current_user || ' can change ' || count(*) || ' sequence(s)'
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind = 'S' AND n.nspname NOT IN ('pg_catalog', 'information_schema')
   -- CASE: the planner may test the privilege before relkind, and it errors on a non-sequence.
   AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(c.oid, 'UPDATE') ELSE false END
HAVING count(*) > 0
UNION ALL
SELECT current_user || ' can create in schema ' || nspname
  FROM pg_namespace
 WHERE nspname NOT IN ('pg_catalog', 'information_schema') AND nspname !~ '^pg_(toast|temp)'
   AND has_schema_privilege(oid, 'CREATE')
UNION ALL
SELECT current_user || ' can create schemas in ' || current_database()
 WHERE has_database_privilege(current_database(), 'CREATE')
UNION ALL
SELECT current_user || ' is a member of ' || r
  FROM unnest(ARRAY['pg_write_all_data', 'pg_write_server_files', 'pg_execute_server_program']) AS r
 WHERE pg_has_role(current_user, r, 'MEMBER')"
compare_role_problems() {
  local out
  # By name: the values come from the environment, so the role's password is never on docker's argv.
  out=$(URL=$OLD_DATABASE_URL SQL=$COMPARE_ROLE_SQL docker run --rm --network host -e URL -e SQL postgres:16 \
    sh -c 'psql "$URL" -XAtq -v ON_ERROR_STOP=1 -c "$SQL"' 2>&1) ||
    { say "cannot connect with OLD_DATABASE_URL: $(tail -n 1 <<<"$out")"; return; }
  sed '/^$/d' <<<"$out"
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

# Prints what is wrong with a created container's network: it must be on the project's own network
# alone and publish at least one port, every one on [127.0.0.1].
network_problems() {
  local c=$1 name=$2 net mode nets binds b
  net="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$c")_default"
  mode=$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$c")
  nets=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}[{{$k}}]{{end}}' "$c")
  binds=$(docker inspect -f '{{range $p, $b := .HostConfig.PortBindings}}{{range $b}}[{{.HostIp}}] {{end}}{{end}}' "$c")
  [ "$mode" = "$net" ] || say "$name network mode is [$mode], not [$net]"
  [ "$nets" = "[$net]" ] || say "$name is on networks ${nets:-none}, not [$net] alone"
  [ -n "$binds" ] || say "$name publishes no port on [127.0.0.1] (bindings: none)"
  for b in $binds; do [ "$b" = '[127.0.0.1]' ] || say "$name is published on $b, not [127.0.0.1] only"; done
}
