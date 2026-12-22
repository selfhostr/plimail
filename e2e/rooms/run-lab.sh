#!/bin/sh
# Runs the LiveKit-only suite on the build VM, in Docker: LiveKit from lab/livekit/compose.yml and the tests in the
# Playwright image on its network. Usage, from the repository root: e2e/rooms/run-lab.sh   (wrap with `heavy`).
# Cleans up its containers at the end, whatever the result.
set -u
cd "$(dirname "$0")/../.."
PROJECT=${LK_LAB_PROJECT:-pli-rooms-lk}
IMAGE=${PLAYWRIGHT_IMAGE:-mcr.microsoft.com/playwright:v1.65.1-noble}
export LK_LAB_PROJECT=$PROJECT
cleanup() { docker compose -f lab/livekit/compose.yml down -v >/dev/null 2>&1; }
trap cleanup EXIT INT TERM
docker compose -f lab/livekit/compose.yml up -d || exit 1
# The tests run as root in the image: the repository is mounted read-write, node_modules stays inside the container
# (a named anonymous volume) so the host tree is not polluted.
docker run --rm --network "${PROJECT}_default" --network-alias sink --cap-add NET_ADMIN --ipc=host \
  -v "$PWD:/repo" -w /repo \
  -e CI=1 -e PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 "$IMAGE" sh -ec '
    npm install -g "pnpm@${PNPM_VERSION:-12.25.1}" >/dev/null 2>&1 || { echo "pnpm install failed"; exit 1; }
    pnpm install --frozen-lockfile --filter @plimail/e2e-rooms... >/tmp/install.log 2>&1 || { tail -20 /tmp/install.log; exit 1; }
    cd e2e/rooms
    rc=0
    pnpm exec playwright test --project lk || rc=1
    grep -ho "\"description\": \"[a-z]*: [^\"]*kbps[^\"]*" test-results/report.json | sort -u | head -12
    apt-get update -qq >/dev/null && apt-get install -y -qq iptables >/dev/null
    iptables -A OUTPUT -o lo -j ACCEPT # Docker DNS answers come from 127.0.0.11 on loopback
    iptables -A OUTPUT -p udp -d 127.0.0.11 -j ACCEPT
    iptables -A OUTPUT -p udp -j DROP
    UDP_BLOCKED=1 pnpm exec playwright test --project lk-udp-blocked || rc=1
    grep -ho "\"description\": \"[a-z]*: [^\"]*kbps[^\"]*" test-results/report.json | sort -u | head -12
    exit $rc'
