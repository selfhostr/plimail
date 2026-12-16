#!/bin/sh
# Read-only smoke test of a running demo, from a machine with Docker (the build VM): signs in on /demo-login.html and
# looks at the mail, agenda, contacts, tasks, settings and palette (apps/web/e2e/demo-smoke.spec.ts), then
# prints one line, `DEMO-SMOKE OK ...` or `DEMO-SMOKE FAIL ... | n problem(s): ...`, and exits 0 or 1.
# Usage: scripts/demo-smoke.sh [url]      (DEMO_URL, DEMO_USER and DEMO_PASSWORD also work)
# It never writes to the demo and never restarts it. Playwright is installed in a throwaway container,
# so nothing is needed on the host.
set -u
cd "$(dirname "$0")/.."
URL=${1:-${DEMO_URL:?usage: scripts/demo-smoke.sh <url> (or set DEMO_URL)}}
VERSION=$(sed -n 's/.*"@playwright\/test": *"\([0-9.]*\)".*/\1/p' apps/web/package.json | head -1)
: "${VERSION:?no @playwright/test version in apps/web/package.json}"

OUT=$(docker run --rm --network host --ipc=host \
  -e DEMO_URL="$URL" -e DEMO_USER="${DEMO_USER:-demo}" -e DEMO_PASSWORD="${DEMO_PASSWORD:-plimail-demo}" \
  -v "$PWD/apps/web/e2e/demo-smoke.spec.ts:/spec/e2e/demo-smoke.spec.ts:ro" \
  -v "$PWD/apps/web/playwright.demo.config.ts:/spec/playwright.demo.config.ts:ro" \
  -w /spec "mcr.microsoft.com/playwright:v$VERSION-noble" \
  sh -c "mkdir -p /tmp/run && cp -r /spec/. /tmp/run/ && cd /tmp/run && npm init -y >/dev/null 2>&1 && npm i --no-audit --no-fund @playwright/test@$VERSION >/dev/null 2>&1 && npx playwright test -c playwright.demo.config.ts 2>&1" )
STATUS=$?
LINE=$(printf '%s\n' "$OUT" | grep -m1 '^DEMO-SMOKE')
if [ -z "$LINE" ]; then
  echo "DEMO-SMOKE FAIL the test did not report: $(printf '%s\n' "$OUT" | tail -3 | tr '\n' ' ')"
  exit 1
fi
echo "$LINE"
[ "$STATUS" -eq 0 ] && exit 0 || exit 1
