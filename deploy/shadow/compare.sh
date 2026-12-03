#!/usr/bin/env bash
# One comparison now, old database against the shadow's copy (scripts/shadow-compare.ts, the read-only
# role on the old side), as a readable report: account ids as addresses, the api line, then the history
# of the 15-minute loop (compare.log). This run goes to compare-manual.log, so that runs seconds apart
# never count as "two runs in a row". Exit 0 same, 1 differences, 2 could not compare.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
load_env
run_values
[ -n "$(compose ps -q db)" ] || die "the shadow is not running (./start.sh)"
DIR=${SHADOW_LOG_DIR:-$HERE}
LOG=$DIR/compare.log

# --no-deps: never touch the running api (the run joins its process namespace).
out=$(compose --progress quiet run --rm --no-deps -T compare-once 2>&1 || true)
printf '%s\n' "$out" >>"$DIR/compare-manual.log"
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
{ grep -v -e 'shadow-compare:' -e '^OK: ' -e '^DIFF: ' -e ' api: rss_kb=' <<<"$out" || true; } | readable
[ -z "$SKIP_ACCOUNTS" ] || say "  not compared (OAuth, left off): $SKIP_ACCOUNTS"

# History of the loop: a folder that differs in two runs in a row (15 min apart) is a finding; one run
# alone is usually new mail that one backend saw a few seconds before the other.
runs=$(grep -c ' shadow-compare: ' "$LOG" 2>/dev/null || true)
same=$(grep -c '^OK: no difference' "$LOG" 2>/dev/null || true)
say "== loop history ($LOG): ${runs:-0} run(s), ${same:-0} without difference"
if [ "${runs:-0}" -ge 2 ]; then
  # Folder lines are "<account>  <path>  <details>": the first two fields name the folder.
  persistent=$(awk -v last="$runs" '
    / shadow-compare: / { n++; next }
    n >= last - 1 && /  / && !/^ / {
      split($0, f, "  "); key = f[1] "  " f[2]
      if (n == last - 1) prev[key] = 1; else if (key in prev) print key
    }' "$LOG")
  if [ -n "$persistent" ]; then
    say "PERSISTENT (differed in the last two loop runs):"
    readable <<<"$persistent"
  else
    say "nothing differs in two loop runs in a row"
  fi
fi
say "  memory over the night: $(grep -o 'rss_kb=[0-9]*' "$LOG" 2>/dev/null | cut -d= -f2 | awk 'NR == 1 { f = $1 } { l = $1; if ($1 > m) m = $1 } END { if (NR) printf "first %d MiB, last %d MiB, max %d MiB", f / 1024, l / 1024, m / 1024; else printf "no sample yet" }')"

# The rest of the G3 gate: IDLE running and the api healthy.
api=$(compose ps -q api)
if [ -n "$api" ]; then
  logs=$(docker logs --since 15m "$api" 2>&1)
  say "== api now: $(grep -o 'rss_kb=.*' <<<"$out" || say 'no api line'), restarts $(docker inspect -f '{{.RestartCount}}' "$api")"
  say "  last 15 min: 'health check: degraded' $(grep -c '"msg":"health check: degraded"' <<<"$logs" || true), idle_not_running warnings $(grep -c 'idle_not_running' <<<"$logs" || true)"
else
  say "== api: NOT RUNNING"
fi
exit "$code"
