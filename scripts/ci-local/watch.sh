#!/usr/bin/env bash
# Every 2 minutes: find open PRs of this repo whose head sha has no `local/*` status yet and run run.sh on
# them, one at a time, then on main when its tip has none. Only branches of the repo itself, only the allowed
# authors (lib.sh); everything else is skipped and written to the log once. Meant for a systemd --user service.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/lib.sh"
mkdir -p "$ROOT/logs" "$ROOT/state"
WLOG=$ROOT/logs/watch.log
exec >>"$WLOG" 2>&1
[ -n "$(token)" ] || { log "FATAL: no token in $TOKEN_FILE, refusing to start"; exit 1; }

rotate() { # keeps watch.log under 5 MB, 3 old copies
  [ "$(stat -c %s "$WLOG" 2>/dev/null || echo 0)" -gt 5242880 ] || return 0
  for i in 2 1; do [ -f "$WLOG.$i" ] && mv "$WLOG.$i" "$WLOG.$((i + 1))"; done
  cp "$WLOG" "$WLOG.1" && : > "$WLOG"
}
has_local() { gh_api GET "/repos/$REPO/commits/$1/statuses?per_page=100" | jget 'any(s["context"].startswith("local/") for s in d)'; }
note_once() { grep -qxF "$1" "$ROOT/state/seen" 2>/dev/null || { echo "$1" >> "$ROOT/state/seen"; log "$2"; }; }

log "watch started for $REPO, authors: $ALLOWED_AUTHORS"
while :; do
  rotate
  prs=$(gh_api GET "/repos/$REPO/pulls?state=open&per_page=100") || { log "GitHub API failed"; sleep 120; continue; }
  ran=0
  mapfile -t lines < <(printf '%s' "$prs" | python3 -I -c 'import json,sys; [print(json.dumps(p)) for p in json.load(sys.stdin)]')
  for pj in "${lines[@]}"; do
    n=$(printf '%s' "$pj" | jget 'd["number"]')
    sha=$(printf '%s' "$pj" | jget 'd["head"]["sha"]')
    if ! why=$(pr_gate "$pj"); then note_once "$sha" "SKIPPED PR #$n ($sha): $why"; continue; fi
    [ "$(has_local "$sha")" = True ] && continue
    log "running PR #$n $sha"
    "$HERE/run.sh" pr "$n"; log "PR #$n finished with $?"
    ran=1; break
  done
  if [ $ran = 0 ]; then
    msha=$(gh_api GET "/repos/$REPO/commits/main" | jget 'd["sha"]')
    if [ -n "$msha" ] && [ "$(has_local "$msha")" != True ]; then
      log "running main $msha"; "$HERE/run.sh" main; log "main finished with $?"; ran=1
    fi
  fi
  [ $ran = 1 ] || sleep 120
done
