#!/usr/bin/env bash
# Exercises cutover.sh and rollback.sh against a throwaway stack (fake plimail + postgres:16).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
W=$(mktemp -d "$here/.test.XXXXXX")
export COMPOSE_PROJECT_NAME=cutovertest$$
export PLIMAIL_DIR=$W/prod HEALTH_URL=http://127.0.0.1:18097/api/health HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-8}
trap 'docker compose -f "$PLIMAIL_DIR/docker-compose.yml" down -v >/dev/null 2>&1 || true; docker rmi -f cutover-fake:good cutover-fake:bad >/dev/null 2>&1 || true; rm -rf "$W"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

for v in good bad; do
  code=200; [ $v = bad ] && code=500
  printf 'FROM nginx:alpine\nRUN printf "server { listen 80; location /api/health { return %s \\"x\\"; } }" > /etc/nginx/conf.d/default.conf\n' $code \
    | docker build -q -t cutover-fake:$v - >/dev/null
done
mkdir -p "$PLIMAIL_DIR"
cat > "$PLIMAIL_DIR/docker-compose.yml" <<Y
services:
  postgres:
    image: postgres:16
    environment: {POSTGRES_USER: mailflow, POSTGRES_PASSWORD: x, POSTGRES_DB: mailflow}
  plimail:
    image: cutover-fake:good
    ports: ["127.0.0.1:18097:80"]
Y
printf 'services:\n  plimail:\n    image: cutover-fake:good\n' > "$PLIMAIL_DIR/docker-compose.override.yml"
cd "$PLIMAIL_DIR"; docker compose up -d >/dev/null
for _ in $(seq 30); do docker compose exec -T postgres pg_isready -U mailflow >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "$HEALTH_URL" >/dev/null 2>&1 || sleep 2
pin() { awk '/image:/{print $2}' docker-compose.override.yml; }

# dry run changes nothing
out=$("$here/cutover.sh" --dry-run cutover-fake:good2 2>&1)
echo "$out" | grep -q 'pg_dump' || fail "dry-run did not print pg_dump"
[ "$(pin)" = cutover-fake:good ] && [ ! -d backups ] || fail "dry-run touched state"
ok dry-run prints and changes nothing

# healthy cutover (same fake, new tag)
docker tag cutover-fake:good cutover-fake:good2
"$here/cutover.sh" cutover-fake:good2 >/dev/null
[ "$(pin)" = cutover-fake:good2 ] || fail "image not set"
d=$(ls backups/pre-cutover-*.dump); [ -s "$d" ] || fail "empty dump"
[ "$(stat -c %a "$d")" = 600 ] || fail "dump mode $(stat -c %a "$d")"
grep -q cutover-fake:good$ backups/override-pre-cutover-*.yml || fail "override not saved"
ok healthy cutover, dump 600, override saved

# idempotent: same image again keeps the saved override
n=$(ls backups | wc -l); "$here/cutover.sh" cutover-fake:good2 >/dev/null
[ "$(ls backups | wc -l)" = "$n" ] || fail "rerun wrote backups"
ok rerun is a no-op

# unhealthy image -> automatic rollback
sleep 1
if "$here/cutover.sh" cutover-fake:bad >/dev/null 2>&1; then fail "bad cutover returned 0"; fi
[ "$(pin)" = cutover-fake:good2 ] || fail "not rolled back: $(pin)"
curl -fsS "$HEALTH_URL" >/dev/null || fail "unhealthy after auto rollback"
ok health timeout rolled back automatically

# manual rollback to the very first override
"$here/rollback.sh" "$(ls backups/override-pre-cutover-*.yml | sort | head -n1)" >/dev/null
[ "$(pin)" = cutover-fake:good ] || fail "manual rollback"
"$here/rollback.sh" --dry-run | grep -q 'up -d plimail' || fail "rollback dry-run"
ok manual rollback and its dry-run
echo ALL PASS
