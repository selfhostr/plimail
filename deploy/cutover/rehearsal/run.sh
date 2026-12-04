#!/usr/bin/env bash
# Dress rehearsal of the production cutover (G4, #26) on a throwaway copy of the production layout:
# the production compose file as is, an override pinning the old image, an .env with the production
# variable names (throwaway values), and the lab (lab.yml). Drives the real cutover.sh and rollback.sh
# and checks the data between them with `pnpm --filter @plimail/e2e-cutover rehearsal`. See ../USAGE.txt.
#
#   run.sh <copy of the production docker-compose.yml> <old image> <new image>
#
# Needs docker, curl and a `pnpm install` of this checkout. REHEARSAL_KEEP=1 leaves everything up.
# REHEARSAL_HAR=1 also replays the browser journey (e2e/har) on a fresh database with the new image.
#
# Isolated: its own compose projects (REHEARSAL_PROJECT, REHEARSAL_LAB_PROJECT) and host ports, all on
# 127.0.0.1 or the bridge gateway, each overridable to run beside another stack:
#   REHEARSAL_HTTP_PORT 8097, REHEARSAL_HTTPS_PORT 18443, REHEARSAL_IMAP_PORT 41143,
#   REHEARSAL_SMTP_PORT 41025, REHEARSAL_MAILPIT_PORT 48025, REHEARSAL_CALDAV_PORT 45232,
#   REHEARSAL_PG_PORT 45433.
# The production compose file must publish the API on ${HTTP_PORT} and HTTPS on ${HTTPS_PORT} (as it does)
# and set no container_name. Everything is removed on exit, Ctrl-C included, except the reports.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
[ $# = 3 ] || { echo "usage: run.sh <production docker-compose.yml> <old image> <new image>" >&2; exit 2; }
SRC=$(realpath "$1") OLD=$2 NEW=$3
[ -d "$repo/node_modules" ] || { echo "run pnpm install in $repo first" >&2; exit 2; }

export REHEARSAL_PROJECT=${REHEARSAL_PROJECT:-rehearsal-mailflow}
LAB_PROJECT=${REHEARSAL_LAB_PROJECT:-rehearsal-lab}
export REHEARSAL_HTTP_PORT=${REHEARSAL_HTTP_PORT:-8097} REHEARSAL_HTTPS_PORT=${REHEARSAL_HTTPS_PORT:-18443}
export REHEARSAL_IMAP_PORT=${REHEARSAL_IMAP_PORT:-41143} REHEARSAL_SMTP_PORT=${REHEARSAL_SMTP_PORT:-41025}
export REHEARSAL_MAILPIT_PORT=${REHEARSAL_MAILPIT_PORT:-48025} REHEARSAL_CALDAV_PORT=${REHEARSAL_CALDAV_PORT:-45232}
export REHEARSAL_PG_PORT=${REHEARSAL_PG_PORT:-45433}
# A port already taken would mix this run with another stack: stop before creating anything.
for port in "$REHEARSAL_HTTP_PORT" "$REHEARSAL_HTTPS_PORT" "$REHEARSAL_IMAP_PORT" "$REHEARSAL_SMTP_PORT" \
  "$REHEARSAL_MAILPIT_PORT" "$REHEARSAL_CALDAV_PORT" "$REHEARSAL_PG_PORT"; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    echo "port $port is in use: set the REHEARSAL_*_PORT variables (see the header of run.sh)" >&2; exit 2
  fi
done
for project in "$REHEARSAL_PROJECT" "$LAB_PROJECT"; do
  [ -z "$(docker compose -p "$project" ps -aq 2>/dev/null)" ] \
    || { echo "compose project $project already exists: set REHEARSAL_PROJECT / REHEARSAL_LAB_PROJECT" >&2; exit 2; }
done
REHEARSAL_GW=$(docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}')
export REHEARSAL_GW
W=$(mktemp -d "${TMPDIR:-/tmp}/rehearsal.XXXXXX")
P=$W/prod OUT=$W/out
URL=http://localhost:$REHEARSAL_HTTP_PORT
export PLIMAIL_DIR=$P HEALTH_URL=http://127.0.0.1:$REHEARSAL_HTTP_PORT/api/health
mkdir -p "$P" "$OUT"
lab() { docker compose -p "$LAB_PROJECT" -f "$here/lab.yml" "$@"; }
prod() { (cd "$P" && docker compose "$@"); }
cleanup() {
  [ "${REHEARSAL_KEEP:-0}" = 1 ] && { echo "left up: $P, lab.yml (REHEARSAL_KEEP)"; return; }
  lab down -v >/dev/null 2>&1 || true
  prod down -v >/dev/null 2>&1 || true
  rm -rf "$P"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

nodec() {
  docker run --rm --network host -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$repo:/w" -v "$OUT:/out" "$@"
}

# Production layout: the compose file untouched, the override as production writes it, the .env with
# the production names. The values are throwaway, except IMAP_MAX_PERSISTENT_PER_HOST (production's).
cp "$SRC" "$P/docker-compose.yml"
printf 'name: %s\nservices:\n  plimail:\n    image: %s\n    build: !reset null\n' "$REHEARSAL_PROJECT" "$OLD" \
  > "$P/docker-compose.override.yml"
KEY=$(openssl rand -hex 32) DBPW=$(openssl rand -hex 16)
read -r VPUB VPRIV < <(nodec node:22 node -e \
  "const c=require('crypto').createECDH('prime256v1');c.generateKeys();console.log(c.getPublicKey('base64url'),c.getPrivateKey('base64url'))")
umask 077
cat > "$P/.env" <<E
APP_PORT=
APP_HTTP_PORT=
NGINX_TLS=
TRUST_PROXY_HOPS=1
APP_URL=$URL
SESSION_SECRET=$(openssl rand -hex 32)
HEALTH_TOKEN=$(openssl rand -hex 32)
DB_PASSWORD=$DBPW
ENCRYPTION_KEY=$KEY
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=
VAPID_PUBLIC_KEY=$VPUB
VAPID_PRIVATE_KEY=$VPRIV
VAPID_SUBJECT=mailto:admin@lab.test
DOMAIN=
ACME_EMAIL=
IMAP_MAX_PERSISTENT_PER_HOST=5
VITE_EMAIL_DIV_RENDER=false
HTTP_PORT=127.0.0.1:$REHEARSAL_HTTP_PORT
HTTPS_PORT=127.0.0.1:$REHEARSAL_HTTPS_PORT
# Lab only: the lab's mail servers are on private addresses and ports.
ALLOW_PRIVATE_IMAP_HOSTS=true
ALLOW_NONSTANDARD_PORTS=true
E
umask 022

echo "== stack: $OLD, lab"
prod up -d --wait >/dev/null
lab up -d --wait >/dev/null

drv() {
  nodec -w /w/e2e/cutover \
    -e REHEARSAL_URL="$URL" -e REHEARSAL_OUT=/out \
    -e CUTOVER_PG_PORT="$REHEARSAL_PG_PORT" -e CUTOVER_DB_PASSWORD="$DBPW" -e CUTOVER_ENCRYPTION_KEY="$KEY" \
    -e CUTOVER_IMAP_PORT="$REHEARSAL_IMAP_PORT" -e CUTOVER_SMTP_PORT="$REHEARSAL_SMTP_PORT" \
    -e LEGACY_CALDAV_PORT="$REHEARSAL_CALDAV_PORT" \
    -e CUTOVER_MAILPIT_API="http://127.0.0.1:$REHEARSAL_MAILPIT_PORT" -e CUTOVER_MAIL_HOST="$REHEARSAL_GW" -e CUTOVER_SERVER_HOST="$REHEARSAL_GW" \
    node:22 node src/rehearsal.ts "$@"
}

# IMAP sessions per lab user, as Dovecot counts them (a provider caps these per user and address).
sessions() {
  printf '%s: ' "$1" >> "$OUT/imap-sessions.txt"
  lab exec -T dovecot doveadm who 2>/dev/null | awk 'NR>1 {printf "%s=%s ", $1, $2}' >> "$OUT/imap-sessions.txt"
  echo >> "$OUT/imap-sessions.txt"
}

# The old image also served HTTPS (HTTPS_PORT, production publishes 443); the new one has no TLS listener.
https() {
  printf '%-10s HTTPS_PORT answers %s\n' "$1" \
    "$(curl -sk -o /dev/null -m 3 -w '%{http_code}' https://127.0.0.1:$REHEARSAL_HTTPS_PORT/api/health || true)" | tee -a "$OUT/https.txt"
}

# Polls the health URL every 0.2 s while the command runs; downtime = first to last non-200 answer.
timed() {
  local name=$1 t0 t1 rc=0 pp
  shift
  (while :; do
    printf '%s %s\n' "$(date +%s.%N)" "$(curl -s -o /dev/null -m 1 -w '%{http_code}' "$HEALTH_URL")"
    sleep 0.2
  done) > "$OUT/poll-$name.log" &
  pp=$!
  t0=$(date +%s.%N)
  "$@" 2>&1 | tee "$OUT/$name.log" || rc=$?
  t1=$(date +%s.%N)
  sleep 1; kill "$pp"; wait "$pp" 2>/dev/null || true
  awk -v n="$name" -v t0="$t0" -v t1="$t1" -v rc="$rc" '
    $2 != 200 { if (!s) s = $1; e = $1 }
    END { printf "%-10s script %5.1f s  unavailable %5.1f s  exit %s\n", n, t1 - t0, s ? e - s + 0.2 : 0, rc }
  ' "$OUT/poll-$name.log" | tee -a "$OUT/timings.txt"
  return "$rc"
}

status=0
step() { echo "== $*"; "$@" || { status=1; echo "!! failed: $*"; }; }

echo "== seed: the old backend writes (3 accounts, flags, scheduled send, CalDAV, rules, TOTP)"
drv seed
sleep 20; sessions old; https old
drv snapshot old
timed cutover "$here/../cutover.sh" "$NEW"
step drv forward
sleep 20; sessions new; https new
step drv write-new
timed rollback "$here/../rollback.sh"
step drv reverse
sleep 20; sessions old-again
timed cutover2 "$here/../cutover.sh" "$NEW"
step drv again
sessions new-again

if [ "${REHEARSAL_HAR:-0}" = 1 ]; then
  echo "== browser journey on a fresh database, new image, same layout"
  # The new backend runs on the old one's schema and does not create it: a fresh database starts on the
  # old image, then switches.
  lab rm -sf pg >/dev/null 2>&1
  prod down -v >/dev/null 2>&1
  printf 'name: %s\nservices:\n  plimail:\n    image: %s\n    build: !reset null\n' "$REHEARSAL_PROJECT" "$OLD" \
    > "$P/docker-compose.override.yml"
  rm -rf "$P/backups"
  prod up -d --wait >/dev/null 2>&1
  timed fresh "$here/../cutover.sh" "$NEW"
  step nodec -w /w/e2e/har -e BASE_URL="$URL" -e LAB_USER=u3 \
    -e LAB_IMAP_PORT="$REHEARSAL_IMAP_PORT" -e LAB_MAILPIT_URL="http://127.0.0.1:$REHEARSAL_MAILPIT_PORT" \
    -e LAB_BACKEND_IMAP_HOST="$REHEARSAL_GW" -e LAB_BACKEND_IMAP_PORT="$REHEARSAL_IMAP_PORT" \
    -e LAB_BACKEND_SMTP_HOST="$REHEARSAL_GW" -e LAB_BACKEND_SMTP_PORT="$REHEARSAL_SMTP_PORT" \
    -e LAB_CALDAV_URL="http://$REHEARSAL_GW:$REHEARSAL_CALDAV_PORT/u3/lab/" \
    -e LAB_CALDAV_HOST_URL="http://127.0.0.1:$REHEARSAL_CALDAV_PORT/u3/lab/" \
    -e HAR_RAW_DIR=/out/har -e PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    "${REHEARSAL_PW_IMAGE:-mcr.microsoft.com/playwright:v1.65.1-noble}" npx playwright test
fi

echo; echo "== timings"; cat "$OUT/timings.txt"
echo "== IMAP sessions"; cat "$OUT/imap-sessions.txt"
cat "$OUT/https.txt"
echo "reports and logs: $OUT"
exit "$status"
