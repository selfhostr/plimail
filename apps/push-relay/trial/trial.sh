#!/usr/bin/env bash
# The move of Plimail's phones to this relay, played in full on one machine: the relay in service and this one on the
# same database, fake Apple and Google, and pushes that never stop while the proxy changes from one to the other.
#
#   OLD=dumbmonit-push-relay:limits NEW=plimail-push-relay:essai apps/push-relay/trial/trial.sh
#
# Needs docker and the two images. The network has no way out, the keys are made for the occasion, and everything is
# removed at the end. Fails on the first thing that is not as expected.
set -euo pipefail
OLD=${OLD:?image of the relay in service}
NEW=${NEW:?image of this relay}
NODE_IMAGE=${NODE_IMAGE:-node:22-alpine}
CADDY_IMAGE=${CADDY_IMAGE:-caddy:2-alpine}
SWITCHES=${SWITCHES:-10}
HERE=$(cd "$(dirname "$0")" && pwd)
ID=relay-trial-$$
WORK=$(mktemp -d)
chmod 755 "$WORK"
mkdir -m 777 "$WORK/keys"

cleanup() {
  docker rm -f "$ID-pod" "$ID-old" "$ID-new" "$ID-bad" "$ID-proxy" >/dev/null 2>&1 || true
  docker volume rm "$ID-data" "$ID-copy" >/dev/null 2>&1 || true
  docker network rm "$ID" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

say() { printf '%s\n' "$*"; }
fail() {
  say "FAILED: $*" >&2
  for c in old new bad; do docker logs --tail 15 "$ID-$c" 2>&1 | sed "s/^/$c: /" >&2 || true; done
  exit 1
}
pod() { docker exec "$ID-pod" wget -qO- "http://127.0.0.1:7000/$1"; }
in_pod() { docker exec "$ID-pod" wget -qO- "$1"; }
# expect WHAT ANSWER WANTED
expect() { [ "$2" = "$3" ] && say "ok   $1: $2" || fail "$1: $2, wanted $3"; }
# js EXPRESSION JSON: the expression, on r
js() { docker exec -i "$ID-pod" node -e "const r = JSON.parse(require('fs').readFileSync(0)); const v = $1; console.log(typeof v === 'object' ? JSON.stringify(v) : v)" <<<"$2"; }
# only STATUS JSON: true when every answer has this status
only() { [ "$(js 'Object.keys(r).join()' "$2")" = "$1" ]; }
metric() { in_pod http://127.0.0.1:9464/metrics | awk -v n="$1" '$1 == n { print $2 }'; }
rows() { # registrations in the database, read through a copy of nothing but its count
  docker run --rm --network none -v "$1:/data" -v "$HERE/count.mjs:/count.mjs:ro" --user 65532 "$NODE_IMAGE" \
    node --disable-warning=ExperimentalWarning /count.mjs
}

relay() { # relay NAME IMAGE PORT VOLUME [docker options]
  local name=$1 image=$2 port=$3 volume=$4
  shift 4
  docker run -d --name "$ID-$name" --network "container:$ID-pod" --env-file "$WORK/keys/relay.env" \
    -e RELAY_LISTEN="127.0.0.1:$port" -e RELAY_PUBLIC_URL=https://push.old.example \
    -v "$volume:/data" -v "$WORK/keys:/keys:ro" --stop-timeout 30 "$@" "$image" >/dev/null
  for _ in $(seq 60); do
    in_pod "http://127.0.0.1:$port/health" >/dev/null 2>&1 && return
    sleep 0.5
  done
  fail "$name does not answer"
}
new_relay() {
  relay new "$NEW" 3002 "$ID-data" -e RELAY_OTHER_PUBLIC_URLS=https://plimail-push.new.example \
    -e RELAY_METRICS_LISTEN=127.0.0.1:9464
}
route() { # route PORT: who answers /register and /push
  docker exec -i "$ID-proxy" sh -c 'cat > /tmp/Caddyfile && caddy reload --config /tmp/Caddyfile 2>/dev/null' <<CADDY
{
	auto_https off
	admin 127.0.0.1:2019
}
http://:8080 {
	@plimail path /register /register/* /push/*
	reverse_proxy @plimail 127.0.0.1:$1
	reverse_proxy 127.0.0.1:3001
}
CADDY
}

say "== $OLD, then $NEW"
docker network create --internal "$ID" >/dev/null
docker volume create "$ID-data" >/dev/null
docker volume create "$ID-copy" >/dev/null
docker run --rm --network none -v "$ID-data:/a" -v "$ID-copy:/b" "$NODE_IMAGE" chown 65532:65532 /a /b
docker run -d --name "$ID-pod" --network "$ID" --user "$(id -u):$(id -g)" -v "$HERE/pod.mjs:/pod.mjs:ro" \
  -v "$WORK/keys:/keys" "$NODE_IMAGE" node /pod.mjs >/dev/null
for _ in $(seq 60); do pod ready >/dev/null 2>&1 && break; sleep 0.5; done
docker run -d --name "$ID-proxy" --network "container:$ID-pod" "$CADDY_IMAGE" sh -c \
  'printf "{\n admin 127.0.0.1:2019\n auto_https off\n}\n" > /tmp/first && exec caddy run --config /tmp/first --adapter caddyfile' >/dev/null
sleep 2
relay old "$OLD" 3001 "$ID-data"
route 3001

say "== 1. The relay in service, alone"
pod "phones?count=60" >/dev/null
only 201 "$(pod every)" || fail "the old relay does not serve its phones"
pod start >/dev/null
sleep 5

say "== 2. Both on the same database, the old one serves"
new_relay
sleep 5

say "== 3. The proxy changes, $SWITCHES times, under load"
for i in $(seq "$SWITCHES"); do
  if [ $((i % 2)) = 1 ]; then route 3002; else route 3001; fi
  sleep $((1 + RANDOM % 3))
done
route 3002
sleep 8
say "== 4. Way back under load, then the new relay stops"
route 3001
sleep 2
docker stop "$ID-new" >/dev/null
expect "exit code of the new relay" "$(docker inspect "$ID-new" --format '{{.State.ExitCode}}')" 0
docker rm "$ID-new" >/dev/null
sleep 3
report=$(pod stop)
say "     $report"
only 201 "$(js r.pushes "$report")" || fail "a push was not taken"
only 201 "$(js r.registerings "$report")" || fail "a registration was refused"
expect "pushes lost" "$(js r.lost.length "$report")" 0
expect "pushes delivered twice" "$(js r.twice.length "$report")" 0
total=$(js r.phones "$report")
expect "registrations in the database" "$(rows "$ID-data")" "$total"
old=$(pod "every?port=3001")
only 201 "$old" || fail "the old relay lost phones registered on the new one: $old"
say "ok   every phone answers on the old relay after the way back: $old"

say "== 5. Again on the new relay: both names, with and without the token"
new_relay
for query in "port=3002" "port=3002&bare=1" "port=3002&name=plimail-push.new.example&bare=1"; do
  answer=$(pod "every?$query")
  only 201 "$answer" || fail "$query: $answer"
  say "ok   every phone, $query: $answer"
done
expect "address given under the new name" "$(js r.endpoint "$(pod "phones?count=1&port=3002&name=plimail-push.new.example")")" "https://plimail-push.new.example/push/…"
expect "address given under the old name" "$(js r.endpoint "$(pod "phones?count=1&port=3002")")" "https://push.old.example/push/…"
total=$((total + 2))

say "== 6. Phones that really left"
expect "answers" "$(pod "uninstall?count=5&port=3002")" '{"410":5}'
total=$((total - 5))
expect "registrations left" "$(rows "$ID-data")" "$total"
expect "deletions counted" "$(metric 'relay_deletions_total{reason="gone"}')" 5

say "== 7. Too many at once: the deletions stop"
docker rm -f "$ID-new" >/dev/null
relay new "$NEW" 3002 "$ID-data" -e RELAY_MAX_DELETIONS=2 -e RELAY_METRICS_LISTEN=127.0.0.1:9464
pod "every?port=3002" >/dev/null # credentials that work, and too few deliveries for the 10 % to allow more
answer=$(pod "uninstall?count=60&port=3002")
say "     $answer"
kept=$(js 'r[502] ?? 0' "$answer")
[ "$kept" -gt 0 ] || fail "nothing was kept"
total=$((total - $(js 'r[410] ?? 0' "$answer")))
expect "registrations left" "$(rows "$ID-data")" "$total"
docker logs "$ID-new" 2>&1 | grep 'ALERT: too many phones' >/dev/null || fail "no alert"
docker rm -f "$ID-new" >/dev/null

say "== 8. Wrong settings: the new relay deletes nothing"
for wrong in "FCM_SERVICE_ACCOUNT_FILE=/keys/other-project.json APNS_BUNDLE_ID=app.wrong APNS_OTHER_BUNDLE_IDS=" \
  "FCM_SERVICE_ACCOUNT_FILE=/keys/no-project.json APNS_BUNDLE_ID=app.wrong APNS_OTHER_BUNDLE_IDS=app.wrong2" \
  "FCM_SERVICE_ACCOUNT_FILE=/keys/other-project.json APNS_URL=http://127.0.0.1:5002 APNS_SANDBOX_URL=http://127.0.0.1:5001"; do
  options=()
  for v in $wrong; do options+=(-e "$v"); done
  relay bad "$NEW" 3003 "$ID-data" "${options[@]}"
  answer=$(pod "every?port=3003")
  only 502 "$answer" || fail "$wrong: $answer"
  expect "registrations left ($answer)" "$(rows "$ID-data")" "$total"
  docker logs "$ID-bad" 2>&1 | grep ALERT >/dev/null || fail "no alert"
  docker rm -f "$ID-bad" >/dev/null
done

say "== 9. The same mistake on the relay in service, on a copy, to see what is avoided"
docker stop "$ID-old" >/dev/null
docker run --rm --network none -v "$ID-data:/a:ro" -v "$ID-copy:/b" "$NODE_IMAGE" cp -a /a/. /b/
relay bad "$OLD" 3003 "$ID-copy" -e FCM_SERVICE_ACCOUNT_FILE=/keys/other-project.json
say "     $(pod "every?port=3003"), registrations: $total before, $(rows "$ID-copy") after"
say "== ALL GOOD"
