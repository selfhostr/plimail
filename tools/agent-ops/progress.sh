#!/usr/bin/env bash
# Progress watchdog: objective numbers about one author's PRs, and a STALLED line when
# nothing moves. Run it from any checkout of the repo (or pass --repo).
#
# Usage: progress.sh [--author LOGIN|@me] [--repo OWNER/NAME] [--stall-merge MIN] [--stall-push MIN]
set -uo pipefail

author="@me"
repo=""
stall_merge=60
stall_push=20
while [ $# -gt 0 ]; do
  case "$1" in
    --author) author="$2"; shift 2 ;;
    --repo) repo="$2"; shift 2 ;;
    --stall-merge) stall_merge="$2"; shift 2 ;;
    --stall-push) stall_push="$2"; shift 2 ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

[ -n "$repo" ] || repo=$(gh repo view --json nameWithOwner -q .nameWithOwner) || exit 1
[ "$author" != "@me" ] || author=$(gh api user -q .login) || exit 1
owner=${repo%%/*}
name=${repo##*/}

iso() { date -u -d "-$1 min" +%Y-%m-%dT%H:%M:%SZ; }
since20=$(iso 20)
since_merge=$(iso "$stall_merge")
since_push=$(iso "$stall_push")

# Merged PRs come from GraphQL ordered by update time. Do not use `gh pr list --state merged`
# (sorted by creation date, so a long-lived PR merged just now falls outside --limit) nor
# search (its index lags by minutes).
# shellcheck disable=SC2016  # GraphQL variables, not shell
merged=$(gh api graphql \
  -f query='query($o:String!,$n:String!){repository(owner:$o,name:$n){pullRequests(states:MERGED,orderBy:{field:UPDATED_AT,direction:DESC},first:100){nodes{number mergedAt author{login}}}}}' \
  -F o="$owner" -F n="$name" \
  -q ".data.repository.pullRequests.nodes|map(select(.author.login==\"$author\"))") || merged="[]"
merged20=$(jq -r --arg s "$since20" '[.[]|select(.mergedAt>$s)|.number]|join(" ")' <<<"$merged")
mergedN=$(jq -r --arg s "$since_merge" '[.[]|select(.mergedAt>$s)]|length' <<<"$merged")
pushed=$(gh api "repos/$repo/events?per_page=100" \
  -q "[.[]|select(.type==\"PushEvent\" and .actor.login==\"$author\" and .created_at>\"$since_push\" and .payload.ref!=\"refs/heads/main\")]|length" 2>/dev/null)
pushed=${pushed:-0}

open=$(gh pr list --repo "$repo" --state open --author "$author" --limit 100 \
  --json number,isDraft,mergeable,baseRefName,reviewDecision,statusCheckRollup)
green=$(jq -r '[.[]|select(.isDraft|not)|select(.baseRefName=="main")|select(.mergeable=="MERGEABLE")|select(.reviewDecision!="CHANGES_REQUESTED")|select([.statusCheckRollup[]?|(.conclusion // .state)]|all(.=="SUCCESS" or .=="SKIPPED" or .=="NEUTRAL"))|.number]|join(" ")' <<<"$open")
conflict=$(jq -r '[.[]|select(.mergeable=="CONFLICTING")|.number]|join(" ")' <<<"$open")
red=$(jq -r '[.[]|select([.statusCheckRollup[]?|(.conclusion // "")]|any(.=="FAILURE"))|.number]|join(" ")' <<<"$open")
drafts=$(jq -r '[.[]|select(.isDraft)|.number]|join(" ")' <<<"$open")

echo "author: $author  repo: $repo"
echo "merged_last20m: [$merged20]  merged_last${stall_merge}m: $mergedN  pushes_last${stall_push}m: $pushed"
echo "open: $(jq length <<<"$open")  green_mergeable_now: [$green]"
echo "conflicting: [$conflict]  red_ci: [$red]  drafts: [$drafts]"
echo "main_ci: $(gh run list --repo "$repo" -b main -L 4 --json name,conclusion,status -q '[.[]|"\(.name)=\(.conclusion // .status)"]|join(" ")' 2>/dev/null)"
echo "load: $(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null)  disk: $(df --output=pcent / | tail -1 | tr -d ' ')"
[ -z "$green" ] || echo "ACTION: fastmerge.sh $green"
if [ "$mergedN" = 0 ] && [ "$pushed" = 0 ]; then
  echo "STALLED: no merge in ${stall_merge} min and no push in ${stall_push} min"
fi
exit 0
