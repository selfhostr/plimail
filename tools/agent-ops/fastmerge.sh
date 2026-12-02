#!/usr/bin/env bash
# Squash-merge each listed PR that is open, non-draft, targets main, has no conflict, has all
# checks green and no CHANGES_REQUESTED review. Does not re-run CI on top of the latest main:
# main CI catches semantic clashes afterwards. If the repo allows auto-merge, it arms
# `gh pr merge --auto --squash` instead and GitHub merges when required checks pass.
#
# Usage: fastmerge.sh [--repo OWNER/NAME] PR [PR...]
set -uo pipefail

repo=""
if [ "${1:-}" = "--repo" ]; then repo="$2"; shift 2; fi
[ -n "$repo" ] || repo=$(gh repo view --json nameWithOwner -q .nameWithOwner) || exit 1
[ $# -gt 0 ] || { echo "usage: fastmerge.sh [--repo OWNER/NAME] PR [PR...]" >&2; exit 2; }

auto=$(gh api "repos/$repo" -q .allow_auto_merge 2>/dev/null || echo false)

for p in "$@"; do
  j=$(gh pr view "$p" --repo "$repo" --json state,isDraft,mergeable,baseRefName,reviewDecision 2>/dev/null) \
    || { echo "$p: not found"; continue; }
  st=$(jq -r .state <<<"$j"); dr=$(jq -r .isDraft <<<"$j"); mg=$(jq -r .mergeable <<<"$j")
  base=$(jq -r .baseRefName <<<"$j"); rv=$(jq -r .reviewDecision <<<"$j")
  [ "$st" = OPEN ] || { echo "$p: state $st, skipped"; continue; }
  [ "$dr" != true ] || { echo "$p: draft, skipped"; continue; }
  [ "$base" = main ] || { echo "$p: base $base, skipped"; continue; }
  [ "$mg" != CONFLICTING ] || { echo "$p: CONFLICT"; continue; }
  [ "$rv" != CHANGES_REQUESTED ] || { echo "$p: changes requested"; continue; }
  if [ "$auto" = true ]; then
    if out=$(gh pr merge "$p" --repo "$repo" --auto --squash --delete-branch 2>&1); then
      echo "$p: AUTO-MERGE armed"
    else
      echo "$p: auto-merge refused: $(head -1 <<<"$out")"
    fi
    continue
  fi
  bad=$(gh pr checks "$p" --repo "$repo" --json bucket -q '.[].bucket' 2>/dev/null | grep -vE '^(pass|skipping)$' | sort | uniq -c | tr '\n' ' ')
  [ -z "$bad" ] || { echo "$p: checks not green ($bad)"; continue; }
  if out=$(gh pr merge "$p" --repo "$repo" --squash --delete-branch 2>&1); then
    echo "$p: MERGED"
  else
    echo "$p: merge refused: $(grep -vE 'hint|gh event|^\s+-' <<<"$out" | head -1)"
  fi
  sleep 5
done
echo FASTMERGE-DONE
