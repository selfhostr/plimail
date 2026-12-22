#!/bin/sh
# Runs the `plimail` project of e2e/rooms against the real API and web, on the build VM. Needs the image
# (`docker build -t pli-rooms-e2e:dev .` from the repository root). Usage: ~/plimail-runs/heavy e2e/rooms/run-stack.sh [playwright args]
# Starts stack.yml in its own project, runs Playwright in the Playwright image on that network (with the Docker socket,
# so the test can restart LiveKit), and deletes everything at the end.
set -u
cd "$(dirname "$0")/../.."
P=${ROOMS_STACK_PROJECT:-pli-rooms-e2e}
IMAGE=${PLAYWRIGHT_IMAGE:-mcr.microsoft.com/playwright:v1.65.1-noble}
export ROOMS_STACK_PROJECT=$P ROOMS_SESSION_SECRET=$(openssl rand -hex 32) ROOMS_ENCRYPTION_KEY=$(openssl rand -hex 32)
C="docker compose -f e2e/rooms/stack.yml"
trap '$C down -v >/dev/null 2>&1' EXIT INT TERM
$C up -d --wait || { $C logs --tail 40; exit 1; }
# Same network namespace as the API: the app sees itself as http://localhost:3000 (plain http is only allowed there).
docker run --rm --network "container:${P}-plimail-1" --ipc=host \
  -v "$PWD:/repo" -v /var/run/docker.sock:/var/run/docker.sock -w /repo \
  -e PW_ARGS="$*" -e CI=1 -e PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
  -e PLIMAIL_URL=http://localhost:3000 \
  -e LK_WS_URL=ws://livekit:7880 -e LK_HTTP_URL=http://livekit:7880 \
  -e LK_CONTAINER="${P}-livekit-1" -e PLIMAIL_CONTAINER="${P}-plimail-1" \
  "$IMAGE" sh -ec '
    npm install -g "pnpm@12.25.1" >/dev/null 2>&1
    pnpm install --frozen-lockfile --filter @plimail/e2e-rooms... >/tmp/install.log 2>&1 || { tail -20 /tmp/install.log; exit 1; }
    cd e2e/rooms
    pnpm exec playwright test --project plimail $PW_ARGS'
rc=$?
[ $rc -ne 0 ] && $C logs --tail 60 plimail livekit
exit $rc
