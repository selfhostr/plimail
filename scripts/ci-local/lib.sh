# Shared by run.sh and watch.sh (sourced, never executed). Runs on the build VM (the build VM).
REPO=${CI_LOCAL_REPO:-selfhostr/plimail}
ROOT=${CI_LOCAL_ROOT:-$HOME/plimail-ci}
TOKEN_FILE=${CI_LOCAL_TOKEN_FILE:-$HOME/.config/plimail-ci/token}
# Only these GitHub logins may get code run on this machine, and only from a branch of $REPO itself.
ALLOWED_AUTHORS=${CI_LOCAL_AUTHORS:-"laupernoe Theroxat"}
API=https://api.github.com

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }

token() { [ -r "$TOKEN_FILE" ] && tr -d ' \n\r' < "$TOKEN_FILE"; }

# gh_api METHOD PATH [JSON]: prints the body, fails on HTTP >= 400. The token never leaves this process.
gh_api() {
  local method=$1 path=$2 data=${3:-} t
  t=$(token) || { log "no token at $TOKEN_FILE" >&2; return 1; }
  if [ -n "$data" ]; then
    curl -fsS -X "$method" -H "Authorization: Bearer $t" -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" -d "$data" "$API$path"
  else
    curl -fsS -X "$method" -H "Authorization: Bearer $t" -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" "$API$path"
  fi
}

# jget JSON-on-stdin EXPR: evaluates a python expression on `d` (the parsed JSON).
jget() { python3 -I -c 'import json,sys; d=json.load(sys.stdin); v=eval(sys.argv[1]); print("" if v is None else v)' "$1"; }

# pr_gate JSON: succeeds only for an open PR whose head branch lives in $REPO itself (never a fork) and whose
# author is allowed. On refusal it prints the reason on stdout and fails.
pr_gate() {
  printf '%s' "$1" | python3 -I -c '
import json, sys
d = json.load(sys.stdin); repo, allowed = sys.argv[1], sys.argv[2].split()
head = d["head"].get("repo") or {}
why = None
if d.get("state") != "open": why = "not open"
elif head.get("full_name") != repo or head.get("fork"): why = "head branch is not in " + repo + " (" + str(head.get("full_name")) + ")"
elif d["user"]["login"] not in allowed: why = "author " + d["user"]["login"] + " is not allowed"
if why: print(why); sys.exit(1)
' "$REPO" "$ALLOWED_AUTHORS"
}

# git_auth ARGS...: git with the token as an HTTP header handed over through the environment (not argv, so not
# visible in `ps`). The repository is private: even clone and fetch need it. CI_LOCAL_OFFLINE=1 (tests of this
# runner only) skips the network and uses the mirror as it is.
git_auth() {
  local t; t=$(token) || return 1
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraHeader \
    GIT_CONFIG_VALUE_0="Authorization: Basic $(printf 'x-access-token:%s' "$t" | base64 -w0)" git "$@"
}
