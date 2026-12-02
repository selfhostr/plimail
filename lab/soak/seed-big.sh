#!/bin/sh
# Fills the scale profile's big folders straight into Dovecot's maildirs, in seconds instead of the hour
# 200 000 APPENDs take (each APPEND to a big maildir rewrites its uidlist). Runs inside the dovecot
# container, which has no coreutils: only sh builtins and doveadm.
#   docker compose -p plimail-soak-scale exec -T dovecot sh -s < lab/soak/seed-big.sh
# Keep in step with PROFILES.scale in src/scale.ts: soak01..03 INBOX 50 000, soak04..07 and soak50 Big 10 000.
# A folder that already holds messages is left alone, so running it twice is harmless.
set -eu

seed() {
  user=$1 folder=$2 count=$3
  [ "$folder" = INBOX ] || doveadm mailbox create -u "$user" "$folder" 2>/dev/null || true
  have=$(doveadm -f flow mailbox status -u "$user" messages "$folder")
  have=${have##*messages=}
  if [ "$have" -gt 0 ]; then
    printf '%s/%s: %s messages already, left alone\n' "$user" "$folder" "$have"
    return
  fi
  dir=$(doveadm mailbox path -u "$user" "$folder")/cur
  i=0
  while [ "$i" -lt "$count" ]; do
    flags=''
    [ $((i % 50)) -eq 0 ] && flags=F
    [ $((i % 3)) -eq 0 ] && flags="${flags}S"
    # one message a minute back from 2026-01-01 00:00 UTC, newest first (no date(1) here: by hand)
    t=$((1767225600 - i * 60))
    back=$(((i + 1439) / 1440)) min=$(((i + 1439) / 1440 * 1440 - i))
    if [ "$back" -eq 0 ]; then day="1 Jan 2026"
    elif [ "$back" -le 31 ]; then day="$((32 - back)) Dec 2025"
    else day="$((62 - back)) Nov 2025"; fi
    h=$((min / 60)) m=$((min % 60))
    [ "$h" -lt 10 ] && h="0$h"
    [ "$m" -lt 10 ] && m="0$m"
    printf 'Message-ID: <bulk-%s-%d@%s.soak.test>\r\nFrom: Sender %d <s%d@soak.test>\r\nTo: %s@soak.test\r\nSubject: %s bulk %d\r\nDate: %s %s:00 +0000\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nbulk message %d of %s\r\n' \
      "$folder" "$i" "$user" $((i % 97)) $((i % 97)) "$user" "$folder" "$i" "$day" "$h:$m" "$i" "$folder" \
      >"$dir/$t.S$i.seed:2,$flags"
    i=$((i + 1))
  done
  doveadm force-resync -u "$user" "$folder"
  printf '%s/%s: %s\n' "$user" "$folder" "$(doveadm -f flow mailbox status -u "$user" messages "$folder")"
}

for u in soak01 soak02 soak03; do seed "$u" INBOX 50000 & done
for u in soak04 soak05 soak06 soak07 soak50; do seed "$u" Big 10000 & done
wait
