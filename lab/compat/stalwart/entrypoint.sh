#!/bin/sh
# Recovery mode serves only the management API: apply the plan (domain, user, a plain IMAP listener that
# accepts LOGIN without TLS), stop, then start the server for real on the same tmpfs data.
set -e
export HOME=/tmp
STALWART_RECOVERY_MODE=1 STALWART_RECOVERY_ADMIN=admin:compat-lab-admin-pass \
  stalwart --config /etc/stalwart/config.json &
pid=$!
for _ in $(seq 1 120); do
  curl -fsS -o /dev/null http://127.0.0.1:8080/healthz/live 2>/dev/null && break
  sleep 0.5
done
/cli/stalwart-cli --url http://127.0.0.1:8080 --user admin --password compat-lab-admin-pass \
  apply --file /compat/plan.ndjson
kill "$pid"
wait "$pid" || true
touch /tmp/provisioned
exec stalwart --config /etc/stalwart/config.json
