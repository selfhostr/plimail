#!/bin/sh
# Smoke test of a built image: PostgreSQL 16, the production schema, the minimal configuration, a read-only
# container without capabilities. Passes when /api/health answers 200 and `docker stop` ends the process
# cleanly (exit 0) in under 10 s. Usage: scripts/image-smoke.sh <image>   (CI: .github/workflows/image.yml)
set -eu
IMAGE=${1:?usage: image-smoke.sh <image>}
POSTGRES_IMAGE=postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d
PORT=${SMOKE_PORT:-13080}
NAME=plimail-smoke-$$
cd "$(dirname "$0")/.."

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- api logs" >&2
    docker logs "$NAME-api" >&2 2>&1 || true
  fi
  docker rm -f "$NAME-api" "$NAME-db" >/dev/null 2>&1 || true
  docker network rm "$NAME" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT INT TERM
fail() {
  echo "smoke: $*" >&2
  exit 1
}

docker network create "$NAME" >/dev/null
docker run -d --name "$NAME-db" --network "$NAME" \
  -e POSTGRES_USER=plimail -e POSTGRES_PASSWORD=plimail -e POSTGRES_DB=plimail "$POSTGRES_IMAGE" >/dev/null
# Over TCP: during its init the image runs a temporary server on the socket only, before the database exists.
i=0
until docker exec "$NAME-db" pg_isready -q -h 127.0.0.1 -U plimail -d plimail; do
  i=$((i + 1))
  [ "$i" -lt 60 ] || fail "postgres not ready after 60 s"
  sleep 1
done
# The API does not create its schema on an empty database: load the production schema the way the lab does
# (scripts/lab-testdb.sh); the API applies its own migrations on top at start.
docker exec -i "$NAME-db" psql -q -v ON_ERROR_STOP=1 -U plimail -d plimail <packages/core/test/schema.sql >/dev/null

docker run -d --name "$NAME-api" --network "$NAME" -p "127.0.0.1:$PORT:3000" \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  -e DB_HOST="$NAME-db" -e DB_USER=plimail -e DB_PASSWORD=plimail -e DB_NAME=plimail \
  -e SESSION_SECRET="$(openssl rand -hex 32)" -e ENCRYPTION_KEY="$(openssl rand -hex 32)" \
  -e APP_URL="http://127.0.0.1:$PORT" \
  "$IMAGE" >/dev/null

uid=$(docker exec "$NAME-api" id -u)
[ "$uid" != 0 ] || fail "the process runs as root"

i=0
while :; do
  health=$(docker inspect -f '{{.State.Health.Status}}' "$NAME-api")
  [ "$health" = healthy ] && break
  [ "$(docker inspect -f '{{.State.Running}}' "$NAME-api")" = true ] || fail "the container stopped"
  i=$((i + 1))
  [ "$i" -lt 120 ] || fail "not healthy after 120 s (health: $health)"
  sleep 1
done
code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health")
[ "$code" = 200 ] || fail "GET /api/health answered $code"
echo "smoke: healthy after ${i} s, GET /api/health 200"

start=$(date +%s%N)
docker stop -t 30 "$NAME-api" >/dev/null
ms=$((($(date +%s%N) - start) / 1000000))
exit_code=$(docker inspect -f '{{.State.ExitCode}}' "$NAME-api")
[ "$exit_code" = 0 ] || fail "exit code $exit_code after docker stop"
[ "$ms" -lt 10000 ] || fail "docker stop took $ms ms (limit 10000)"
echo "smoke: docker stop in $ms ms, exit 0"
