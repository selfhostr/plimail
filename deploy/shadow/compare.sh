#!/usr/bin/env bash
# One comparison now, old database against the shadow's copy (scripts/shadow-compare.ts, read-only
# sessions on both), as a readable report: account ids as addresses, then the run history of
# compare.log. Exit 0 same, 1 differences, 2 could not compare.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
load_env
old_database_url
placeholders
[ -n "$(compose ps -q db)" ] || die "the shadow is not running (./start.sh)"
LOG=${SHADOW_LOG_DIR:-$HERE}/compare.log

out=$(compose --progress quiet run --rm -T compare-once 2>&1 || true)
printf '%s\n' "$out" >>"$LOG"
# From the verdict line, not the exit status: a run that never reached its verdict is a failure.
if grep -q '^OK: no difference' <<<"$out"; then code=0; elif grep -q '^DIFF: ' <<<"$out"; then code=1; else code=2; fi

# account id -> address, from the copy (same ids as the old database)
names=$(compose exec -T db psql -At -F ' ' -U plimail -d plimail -c 'SELECT id, email_address FROM email_accounts' 2>/dev/null || true)
readable() {
  NAMES=$names awk '
    BEGIN { n = split(ENVIRON["NAMES"], l, "\n"); for (i = 1; i <= n; i++) { split(l[i], p, " "); if (p[1] != "") m[p[1]] = p[2] } }
    { split($0, f, "  "); if (f[1] in m) $0 = m[f[1]] substr($0, length(f[1]) + 1); print "  " $0 }'
}

say "== shadow-compare $(date -u +%FT%TZ)"
case $code in
  0) say "RESULT: SAME. Every folder has the same UIDs, \\Seen, \\Flagged and counts on both sides." ;;
  1) say "RESULT: DIFFERENT, $(sed -n 's/^DIFF: \([0-9]*\).*/\1/p' <<<"$out") folder(s):" ;;
  *) say "RESULT: FAILED, could not compare:" ;;
esac
{ grep -v -e 'shadow-compare:' -e '^OK: ' -e '^DIFF: ' <<<"$out" || true; } | readable

# History: a folder that differs in two runs in a row is a finding; one run alone is usually new mail
# that one backend saw a few seconds before the other.
runs=$(grep -c ' shadow-compare: ' "$LOG" || true)
same=$(grep -c '^OK: no difference' "$LOG" || true)
say "== history ($LOG): $runs run(s), $same without difference"
# Folder lines are "<account>  <path>  <details>": the first two fields name the folder.
persistent=$(awk -v last="$runs" '
  / shadow-compare: / { n++; next }
  n >= last - 1 && /  / && !/^ / {
    split($0, f, "  "); key = f[1] "  " f[2]
    if (n == last - 1) prev[key] = 1; else if (key in prev) print key
  }' "$LOG")
if [ "$runs" -ge 2 ] && [ -n "$persistent" ]; then
  say "PERSISTENT (also differed in the previous run):"
  readable <<<"$persistent"
elif [ "$runs" -ge 2 ]; then
  say "nothing differs in two runs in a row"
fi

# The rest of the G3 gate: IDLE running (the engine's health check says "degraded" otherwise) and
# stable memory.
api=$(compose ps -q api)
if [ -n "$api" ]; then
  degraded=$(docker logs --since 15m "$api" 2>&1 | grep -c '"msg":"health check: degraded"' || true)
  say "== api: memory $(docker stats --no-stream --format '{{.MemUsage}}' "$api"), restarts $(docker inspect -f '{{.RestartCount}}' "$api"), 'health check: degraded' in the last 15 min: $degraded"
else
  say "== api: NOT RUNNING"
fi
exit "$code"
