#!/bin/sh
# The browser of the long-call test that gets its network cut. After run-dev.sh up:
#   e2e/rooms/run-long.sh up       starts it (as uid 4242 in a host-network container, ws://127.0.0.1:3010/remote)
#   e2e/rooms/run-long.sh cut      drops the traffic of that uid to the app and LiveKit ports
#   e2e/rooms/run-long.sh heal     lets it through again
#   e2e/rooms/run-long.sh down     removes the container (and with it the rules)
# Needs a local Playwright browser cache (read-only mount) and docker; nothing is built.
set -u
N=pli-rooms-remote
U=4242
PORTS=3399,27880,27881,27882
RULE="OUTPUT -m owner --uid-owner $U -p tcp -m multiport --dports $PORTS -j DROP"
RULEU="OUTPUT -m owner --uid-owner $U -p udp -m multiport --dports $PORTS -j DROP"
case "${1:-up}" in
  up)
    HERE=$(cd "$(dirname "$0")" && pwd)
    docker rm -f $N >/dev/null 2>&1
    docker run -d --name $N --network host --cap-add NET_ADMIN -e HOME=/tmp \
      -e PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
      -v "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}:/ms-playwright:ro" \
      -v "$HERE/remote-browser.mjs:/srv/pw/remote-browser.mjs:ro" node:22 sh -ec '
        apt-get update -qq >/dev/null
        apt-get install -y -qq iptables >/dev/null
        cd /srv/pw && npm init -y >/dev/null && npm i playwright@1.65.1 >/dev/null 2>&1
        npx playwright install-deps chromium >/dev/null 2>&1
        exec setpriv --reuid '$U' --regid '$U' --clear-groups node remote-browser.mjs' >/dev/null
    for i in $(seq 1 90); do docker logs $N 2>&1 | grep -q '^READY' && break; sleep 3; done
    docker logs $N 2>&1 | grep '^READY' || { docker logs $N 2>&1 | tail -20; exit 1; } ;;
  cut)
    docker exec $N iptables -I $RULE; docker exec $N iptables -I $RULEU ;;
  heal)
    docker exec $N iptables -D $RULE; docker exec $N iptables -D $RULEU ;;
  down) docker rm -f $N ;;
esac
