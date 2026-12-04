#!/usr/bin/env bash
# A synthetic stand-in for the production dump, to test rehearse.sh without any real data: the old image on
# the stack of copy.yml (with its network opened to the lab), the seed of cutover-check written through the
# old backend's API (`pnpm --filter @plimail/e2e-cutover rehearsal seed`: users, TOTP, 3 lab mail accounts,
# flags, rules, signatures, CalDAV, contacts, a scheduled send), then `pg_dump -Fc` as cutover.sh takes it.
#
#   sample-dump.sh <out.dump> [old image]
#
# Lab only (lab.yml: Dovecot, Mailpit, Radicale). Everything is removed on exit. Needs docker, curl and a
# `pnpm install` of this checkout. Ports: SAMPLE_HTTP_PORT (18297) and the REHEARSAL_*_PORT of lab.yml
# (defaults + 100: 41243, 41125, 48125, 45332, 45533).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
[ $# -ge 1 ] || { echo "usage: sample-dump.sh <out.dump> [old image]" >&2; exit 2; }
OUTF=$(realpath -m "$1") OLD=${2:-ghcr.io/laupernoe/plimail:1.4.0@sha256:b2cc04a3679beeb76146f3950b548f70a507b1f28e9a56d781f6b066fa4b671a}
[ -d "$repo/node_modules" ] || { echo "run pnpm install in $repo first" >&2; exit 2; }
unset COMPOSE_PROJECT_NAME COMPOSE_FILE

PROJECT=plimail-g4-sample-$$ LAB=plimail-g4-sample-lab-$$
PORT=${SAMPLE_HTTP_PORT:-18297}
export REHEARSAL_PROJECT=$PROJECT
export REHEARSAL_IMAP_PORT=${REHEARSAL_IMAP_PORT:-41243} REHEARSAL_SMTP_PORT=${REHEARSAL_SMTP_PORT:-41125}
export REHEARSAL_MAILPIT_PORT=${REHEARSAL_MAILPIT_PORT:-48125} REHEARSAL_CALDAV_PORT=${REHEARSAL_CALDAV_PORT:-45332}
export REHEARSAL_PG_PORT=${REHEARSAL_PG_PORT:-45533}
REHEARSAL_GW=$(docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}')
export REHEARSAL_GW
W=$(mktemp -d "${TMPDIR:-/tmp}/sample-dump.XXXXXX")
P=$W/prod
mkdir -p "$P" "$W/out"
dc() { (cd "$P" && docker compose "$@"); }
lab() { docker compose -p "$LAB" -f "$here/lab.yml" "$@"; }
cleanup() {
  lab down -v >/dev/null 2>&1 || true
  dc down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$W"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

cp "$here/copy.yml" "$P/docker-compose.yml"
# The sample needs the lab: the network is opened (rehearse.sh never does this) and private hosts allowed.
printf 'name: %s\nservices:\n  plimail:\n    image: %s\n    environment:\n      ALLOW_PRIVATE_IMAP_HOSTS: "true"\nnetworks:\n  default:\n    internal: false\n' \
  "$PROJECT" "$OLD" > "$P/docker-compose.override.yml"
KEY=$(openssl rand -hex 32) DBPW=$(openssl rand -hex 16)
umask 077
cat > "$P/.env" <<E
REHEARSE_OLD_IMAGE=$OLD
REHEARSE_HTTP_PORT=$PORT
DB_PASSWORD=$DBPW
SESSION_SECRET=$(openssl rand -hex 32)
ENCRYPTION_KEY=$KEY
HEALTH_TOKEN=$(openssl rand -hex 32)
E
umask 022

echo "== old image $OLD and the lab"
dc up -d --wait postgres redis >/dev/null
dc up -d >/dev/null
lab up -d --wait >/dev/null
for _ in $(seq 1 120); do curl -fsS -m 2 -o /dev/null "http://127.0.0.1:$PORT/api/health" && break; sleep 1; done

echo "== seed (cutover-check data, written by the old backend)"
docker run --rm --network host -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$repo:/w" -v "$W/out:/out" \
  -w /w/e2e/cutover -e REHEARSAL_URL="http://127.0.0.1:$PORT" -e REHEARSAL_OUT=/out \
  -e CUTOVER_PG_PORT="$REHEARSAL_PG_PORT" -e CUTOVER_DB_PASSWORD="$DBPW" -e CUTOVER_ENCRYPTION_KEY="$KEY" \
  -e CUTOVER_IMAP_PORT="$REHEARSAL_IMAP_PORT" -e CUTOVER_SMTP_PORT="$REHEARSAL_SMTP_PORT" \
  -e LEGACY_CALDAV_PORT="$REHEARSAL_CALDAV_PORT" \
  -e CUTOVER_MAILPIT_API="http://127.0.0.1:$REHEARSAL_MAILPIT_PORT" -e CUTOVER_MAIL_HOST="$REHEARSAL_GW" -e CUTOVER_SERVER_HOST="$REHEARSAL_GW" \
  node:22 node src/rehearsal.ts seed
sleep 10

echo "== pg_dump -Fc"
umask 077
dc exec -T postgres pg_dump -U mailflow -Fc mailflow > "$OUTF"
echo "sample dump: $OUTF ($(du -h "$OUTF" | cut -f1)); synthetic data, encrypted with a key that is now gone"
