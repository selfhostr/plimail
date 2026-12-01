#!/usr/bin/env bash
# Exercises cutover.sh and rollback.sh against a throwaway stack (fake plimail + postgres:16).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
W=$(mktemp -d "$here/.test.XXXXXX")
export COMPOSE_PROJECT_NAME=cutovertest$$
export PLIMAIL_DIR=$W/prod HEALTH_URL=http://127.0.0.1:18097/api/health HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-8}
trap 'docker compose -f "$PLIMAIL_DIR/docker-compose.yml" down -v >/dev/null 2>&1 || true; docker rmi -f cutover-fake:good cutover-fake:good2 cutover-fake:bad cutover-fake:badenv >/dev/null 2>&1 || true; rm -rf "$W"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

# The fakes behave like the real image at the preflight (no network): past their configuration they stop
# on the database, with the real image's message. badenv refuses its configuration, as on a bad .env.
mkdir -p "$W/fake"
cat > "$W/fake/entry.sh" <<'E'
#!/bin/sh
[ "$FAKE" = badenv ] && { echo '{"level":"fatal","msg":"APP_URL must be set in production"}'; exit 1; }
getent hosts postgres >/dev/null || { echo '{"level":"fatal","msg":"database migrations failed"}'; exit 1; }
exec nginx -g 'daemon off;'
E
for v in good bad badenv; do
  code=200; [ $v = bad ] && code=500
  cat > "$W/fake/Dockerfile" <<D
FROM nginx:alpine
RUN printf 'server { listen 80; location /api/health { return $code "x"; } }' > /etc/nginx/conf.d/default.conf
ENV FAKE=$v
COPY --chmod=755 entry.sh /entry.sh
ENTRYPOINT ["/entry.sh"]
D
  docker build -q -t cutover-fake:$v "$W/fake" >/dev/null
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

# an image that refuses the configuration is stopped by the preflight, before the dump and the switch
app=$(docker compose ps -q plimail)
if "$here/cutover.sh" cutover-fake:badenv >"$W/out" 2>&1; then fail "badenv cutover returned 0"; fi
grep -q 'APP_URL must be set' "$W/out" || fail "preflight did not show the image's message: $(cat "$W/out")"
[ "$(pin)" = cutover-fake:good ] && [ ! -d backups ] && [ "$(docker compose ps -q plimail)" = "$app" ] \
  || fail "preflight refusal touched state"
ok preflight refuses an image that rejects the configuration, nothing touched

# the compose directory inside a larger repository (prod is a git-excluded folder of a checkout):
# only changes in the compose directory block, not the rest of the checkout
g() { git -C "$W" -c user.name=t -c user.email=t@t "$@"; }
printf 'backups/\nfake/\nout\n' > "$W/.gitignore"; printf 'a\n' > "$W/other.txt"
g init -q; g add .gitignore other.txt prod/docker-compose.yml; g commit -qm init
printf 'b\n' >> "$W/other.txt"
"$here/cutover.sh" --dry-run cutover-fake:good2 >"$W/out" 2>&1 || fail "a change outside the compose directory blocked: $(cat "$W/out")"
printf '# edit\n' >> docker-compose.yml
if "$here/cutover.sh" --dry-run cutover-fake:good2 >/dev/null 2>&1; then fail "a change in the compose directory was not refused"; fi
g checkout -q prod/docker-compose.yml
ok dirty check looks at the compose directory only

# postgres whose definition drifted from the running container must not be recreated by the switch
pg=$(docker compose ps -q postgres)
sed -i 's/POSTGRES_DB: mailflow}/POSTGRES_DB: mailflow, TZ: UTC}/' docker-compose.yml; g commit -qam drift

# healthy cutover (same fake, new tag)
docker tag cutover-fake:good cutover-fake:good2
"$here/cutover.sh" cutover-fake:good2 >/dev/null
[ "$(pin)" = cutover-fake:good2 ] || fail "image not set"
d=$(ls backups/pre-cutover-*.dump); [ -s "$d" ] || fail "empty dump"
[ "$(stat -c %a "$d")" = 600 ] || fail "dump mode $(stat -c %a "$d")"
grep -q cutover-fake:good$ backups/override-pre-cutover-*.yml || fail "override not saved"
[ "$(docker compose ps -q postgres)" = "$pg" ] || fail "postgres was recreated by the cutover"
ok healthy cutover, dump 600, override saved, postgres untouched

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
out=$("$here/rollback.sh" --dry-run) || fail "rollback dry-run failed"
echo "$out" | grep -q 'up -d --no-deps plimail' || fail "rollback dry-run: $out"
[ "$(docker compose ps -q postgres)" = "$pg" ] || fail "postgres was recreated by the rollback"
ok manual rollback and its dry-run, postgres untouched
echo ALL PASS
