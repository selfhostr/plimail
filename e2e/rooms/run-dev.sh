#!/bin/sh
# Starts the stack of stack.dev.yml from the built bundles and prints the environment the tests need.
#   e2e/rooms/run-dev.sh up | down
# then, from e2e/rooms:  . ./.dev.env && pnpm exec playwright test --project plimail
set -u
cd "$(dirname "$0")/../.."
export ROOMS_STACK_PROJECT=${ROOMS_STACK_PROJECT:-pli-rooms-e2e}
export ROOMS_API_DIST=$PWD/apps/api/dist ROOMS_WEB_DIST=$PWD/apps/web/dist
export ROOMS_SESSION_SECRET=$(openssl rand -hex 32) ROOMS_ENCRYPTION_KEY=$(openssl rand -hex 32)
C="docker compose -f e2e/rooms/stack.dev.yml"
case "${1:-up}" in
  up)
    $C up -d --wait || { $C logs --tail 40; exit 1; }
    cat > e2e/rooms/.dev.env <<ENV
export PLIMAIL_URL=http://localhost:3399
export LK_WS_URL=ws://127.0.0.1:27880 LK_HTTP_URL=http://127.0.0.1:27880
export LK_CONTAINER=${ROOMS_STACK_PROJECT}-livekit-1 PLIMAIL_CONTAINER=${ROOMS_STACK_PROJECT}-plimail-1
ENV
    echo "up: source e2e/rooms/.dev.env" ;;
  down) $C down -v; rm -f e2e/rooms/.dev.env ;;
esac
