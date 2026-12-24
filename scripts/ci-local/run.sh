#!/usr/bin/env bash
# Runs the CI of .github/workflows/ on the build VM and reports it as commit statuses.
#
#   run.sh pr <number> [--dry-run] [--only step,step]   an open PR of this repo
#   run.sh main        [--dry-run] [--only step,step]   the current tip of main
#
# Steps: lint typecheck unit contract lab e2e e2e-real. Each posts `local/<step>`; the global `check` (the one
# status the `main` ruleset requires) is success only when every step passed or was skipped for its paths.
# --dry-run posts nothing and needs no token for main (a PR still needs the API to read its author).
# Install and operate: see "Local CI" in .github/CONTRIBUTING.md. This file must run from a checkout of main, never
# from the PR it is testing.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/lib.sh"

MODE=${1:-}; shift || true
NUM=""; [ "$MODE" = pr ] && { NUM=${1:-}; shift || true; }
DRY=0; ONLY=""
while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) DRY=1 ;;
    --only) ONLY=$2; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
case $MODE in pr) [[ $NUM =~ ^[0-9]+$ ]] || { echo "usage: run.sh pr <number>" >&2; exit 2; } ;; main) ;; *) echo "usage: run.sh pr <n> | main" >&2; exit 2 ;; esac

mkdir -p "$ROOT"/{logs,store}
exec 9>"$ROOT/lock"
flock 9   # one run at a time: the labs bind fixed host ports

MIRROR=$ROOT/mirror.git
[ -d "$MIRROR" ] || [ "${CI_LOCAL_OFFLINE:-0}" = 1 ] || git_auth clone -q --bare "https://github.com/$REPO.git" "$MIRROR" || exit 1
mfetch() { [ "${CI_LOCAL_OFFLINE:-0}" = 1 ] || git_auth -C "$MIRROR" fetch -q origin "$@"; }

# ---- what to run, and may it run here at all -------------------------------------------------------------
if [ "$MODE" = pr ]; then
  PRJ=$(gh_api GET "/repos/$REPO/pulls/$NUM") || { log "cannot read PR #$NUM"; exit 1; }
  if ! why=$(pr_gate "$PRJ"); then log "REFUSED PR #$NUM: $why"; exit 3; fi
  APISHA=$(printf '%s' "$PRJ" | jget 'd["head"]["sha"]')
  mfetch "+refs/heads/main:refs/heads/main" "+refs/pull/$NUM/head:refs/pr/$NUM" || exit 1
  SHA=$(git -C "$MIRROR" rev-parse "refs/pr/$NUM")
  [ "$SHA" = "$APISHA" ] || { log "PR #$NUM moved ($APISHA now, fetched $SHA): not running"; exit 4; }
  REF=refs/pr/$NUM; WHAT="PR #$NUM"
else
  mfetch "+refs/heads/main:refs/heads/main" || exit 1
  SHA=$(git -C "$MIRROR" rev-parse refs/heads/main); REF=refs/heads/main; WHAT=main
fi
SHORT=${SHA:0:8}
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
LOGDIR=$ROOT/logs/runs/$SHORT-$STAMP
WORK=$ROOT/$SHA
PROJ=plimailci-$SHORT
mkdir -p "$LOGDIR"; exec > >(tee -a "$LOGDIR/run.log") 2>&1
log "run $WHAT sha=$SHA logs=$LOGDIR dry=$DRY"

# ---- statuses --------------------------------------------------------------------------------------------
post() { # context state description
  local ctx=$1 state=$2 desc=$3 url=""
  [ -n "${CI_LOCAL_LOG_URL:-}" ] && url="$CI_LOCAL_LOG_URL/$SHORT-$STAMP/${ctx#local/}.log"
  desc="${desc:0:130}"
  log "status $ctx $state: $desc"
  [ "$DRY" = 1 ] && return 0
  local body
  body=$(python3 -I -c 'import json,sys; s,d,c,u=sys.argv[1:]; o={"state":s,"description":d,"context":c}; u and o.update(target_url=u); print(json.dumps(o))' "$state" "$desc" "$ctx" "$url")
  gh_api POST "/repos/$REPO/statuses/$SHA" "$body" >/dev/null || log "WARNING: could not post $ctx"
}

# ---- containers ------------------------------------------------------------------------------------------
PRE='mkdir -p /tmp/g && npm i -g --prefix /tmp/g corepack@latest >/dev/null 2>&1; export PATH=/tmp/g/bin:$PATH; corepack enable --install-directory /tmp/g/bin; pnpm config set store-dir /store >/dev/null; pnpm install --frozen-lockfile --prefer-offline >/tmp/install.log 2>&1 || { tail -40 /tmp/install.log; exit 1; }'
ctr() { # name timeout image network env-file-or-empty command   (the token is never passed in)
  local name=plimailci-$SHORT-$1 t=$2 image=$3 net=$4 cmd=$5 rc db=()
  # Only the lab job of lab.yml has a test database: elsewhere the *.pg.test.ts suites skip, as in ci.yml.
  case $1 in lab-*) db=(-e PLIMAIL_TEST_DATABASE_URL=postgres://plimail:plimail@localhost:5433/plimail_test) ;; esac
  timeout --foreground "$t" docker run --rm --init --ipc=host --name "$name" --network "$net" \
    -u "$(id -u):$(id -g)" -e HOME=/tmp -e CI=1 -e COREPACK_ENABLE_DOWNLOAD_PROMPT=0 "${db[@]}" \
    -v "$WORK:/w" -v "$ROOT/store:/store" -w /w "$image" bash -c "$PRE; $cmd"
  rc=$?
  [ $rc = 124 ] && { echo "TIMEOUT after $t"; docker rm -f "$name" >/dev/null 2>&1; }
  return $rc
}
NODE=node:22
pw_image() { echo "mcr.microsoft.com/playwright:v$(sed -n 's/.*"@playwright\/test": "\([0-9.]*\)".*/\1/p' "$WORK/apps/web/package.json" | head -1)-noble"; }
dc() { PLIMAIL_CI_WORK=$WORK docker compose -p "$PROJ" "$@"; }
down() { dc -f "$WORK/lab/compose.yml" down -v --remove-orphans >/dev/null 2>&1; dc -f "$HERE/compose.contract.yml" down -v --remove-orphans >/dev/null 2>&1; }

wait_ports() { # the fixed host ports of the labs must be free (an agent's lab may hold them); fail loudly, never limp
  local busy i
  for i in $(seq 60); do
    busy=$(ss -ltnH | awk '{print $4}' | grep -E ':(1143|1144|1145|1150|4190|2424|2425|1025|8025|8474|5433|5232|15232|13100|4180)$' | tr '\n' ' ')
    [ -z "$busy" ] && return 0
    sleep 10
  done
  echo "host ports still in use after 10 min: $busy"; return 1
}

# ---- steps -----------------------------------------------------------------------------------------------
s_lint()      { ctr lint 10m $NODE bridge 'pnpm biome ci . && pnpm --filter @plimail/contract openapi:check'; }
s_typecheck() { ctr tc 20m $NODE bridge 'pnpm turbo run typecheck typecheck:test --cache-dir=.turbo'; }
s_unit()      { ctr unit 25m $NODE bridge 'pnpm turbo run test --cache-dir=.turbo'; }

s_contract() {
  wait_ports || return 1
  dc -f "$HERE/compose.contract.yml" up -d --wait || return 1
  dc -f "$HERE/compose.contract.yml" exec -T postgres psql -q -v ON_ERROR_STOP=1 -U plimail -d plimail_contract < "$WORK/packages/core/test/schema.sql" || return 1
  local rc
  ctr contract 15m $NODE host '
    mkdir -p contract-logs
    export DATABASE_URL=postgres://plimail:plimail@localhost:5433/plimail_contract PORT=13100 ALLOW_PRIVATE_IMAP_HOSTS=true ALLOW_NONSTANDARD_PORTS=true
    export CONTRACT_DOMAINS=auth,admin,api-tokens,accounts,contact-groups,exports,mail-transfer,signatures,system,rules,block-list,v11-empty,contacts,dav,calendar,address-books,tasks,sender-favicons,categories,labels,mail-read,mail-actions,mail-send,ai CONTRACT_SKIP=
    SESSION_SECRET="$(openssl rand -hex 32)" ENCRYPTION_KEY="$(openssl rand -hex 32)" APP_URL="http://localhost:$PORT" TRUST_PROXY_HOPS=0 SETUP_CODE=lab-setup-code \
      nohup pnpm --filter @plimail/api start > contract-logs/api.log 2>&1 &
    for _ in $(seq 60); do curl -fsS "http://localhost:$PORT/api/health" >/dev/null 2>&1 && break; sleep 1; done
    curl -fsS "http://localhost:$PORT/api/health" >/dev/null || { echo "apps/api did not come up"; cat contract-logs/api.log; exit 1; }
    CONTRACT_TARGET=new CONTRACT_BASE_URL=http://localhost:$PORT CONTRACT_SEED=1 CONTRACT_WS_COVERAGE=1 CONTRACT_MAIL_HOST=127.0.0.1 \
      CONTRACT_CALDAV_URL=http://localhost:15232/ CONTRACT_CALDAV_HOST_URL=http://localhost:15232/ CONTRACT_REPORT=/w/contract-logs/report.json \
      pnpm test:contract'
  rc=$?
  dc -f "$HERE/compose.contract.yml" logs --no-color > "$LOGDIR/contract-compose.log" 2>&1
  cp -r "$WORK/contract-logs" "$LOGDIR/contract-logs" 2>/dev/null
  dc -f "$HERE/compose.contract.yml" down -v --remove-orphans >/dev/null 2>&1
  return $rc
}

s_lab() {
  local g rc=0
  for g in api imap-1 imap-2 imap-3 rest; do
    echo "::group::lab $g"
    wait_ports || return 1
    if dc -f "$WORK/lab/compose.yml" up -d --wait && (cd "$WORK" && COMPOSE_PROJECT_NAME=$PROJ sh scripts/lab-testdb.sh); then
      ctr lab-$g 40m $NODE host '
        pnpm lab:seed & a=$!; pnpm --filter @plimail/lab seed u3 & b=$!; wait $a; wait $b
        scripts/ci-lab-group.sh '"$g" || { echo "lab group $g failed"; rc=1; }
    else echo "lab $g did not start"; rc=1; fi
    dc -f "$WORK/lab/compose.yml" logs --no-color > "$LOGDIR/lab-$g-compose.log" 2>&1
    dc -f "$WORK/lab/compose.yml" down -v --remove-orphans >/dev/null 2>&1
    echo "::endgroup::"
  done
  return $rc
}

s_e2e() { ctr e2e 25m "$(pw_image)" bridge 'pnpm --filter @plimail/web build && pnpm --filter @plimail/web budget && pnpm --filter @plimail/web e2e'; }

s_e2e_real() {
  wait_ports || return 1
  dc -f "$WORK/lab/compose.yml" up -d --wait dovecot mailpit postgres || return 1
  local rc
  ctr e2e-real 15m "$(pw_image)" host 'pnpm --filter @plimail/web e2e:real'; rc=$?
  dc -f "$WORK/lab/compose.yml" logs --no-color dovecot mailpit postgres > "$LOGDIR/e2e-real-compose.log" 2>&1
  dc -f "$WORK/lab/compose.yml" down -v --remove-orphans >/dev/null 2>&1
  return $rc
}

# ---- checkout --------------------------------------------------------------------------------------------
STEPS="lint typecheck unit contract lab e2e e2e-real"
[ -n "$ONLY" ] && STEPS=${ONLY//,/ }
FINISHED=0
cleanup() {
  down; rm -rf "$WORK"
  if [ "$FINISHED" = 0 ]; then post check error "run interrupted on the build VM, see $SHORT-$STAMP"; fi
  find "$ROOT/logs/runs" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} + 2>/dev/null
  ls -1dt "$ROOT"/logs/runs/*/ 2>/dev/null | tail -n +61 | xargs -r rm -rf
}
trap cleanup EXIT
trap 'exit 130' INT TERM

rm -rf "$WORK"
git init -q "$WORK" && git -C "$WORK" fetch -q "$MIRROR" "+$REF:refs/heads/under-test" "+refs/heads/main:refs/remotes/origin/main" \
  && git -C "$WORK" checkout -q --detach "$SHA" || { log "checkout failed"; exit 1; }

# Same path filters as the workflows (lab.yml, web-e2e-real.yml): a step none of the changed files concerns is
# reported green as "skipped", so that the required `check` is never left waiting on it.
if [ "$MODE" = main ]; then CHANGED=$(git -C "$WORK" ls-files); else CHANGED=$(git -C "$WORK" diff --name-only origin/main..."$SHA"); fi
need_lab()  { grep -E '^(packages/|apps/|lab/|scripts/lab-testdb.sh$|scripts/ci-lab-group.sh$|turbo.json$|\.github/workflows/lab.yml$)' <<<"$CHANGED" | grep -vE '^(apps/android/|apps/web/|packages/ui/|packages/tokens/)' | grep -q . ; }
need_real() { grep -qE '^(apps/web/|apps/api/|packages/|lab/|pnpm-lock.yaml$|\.github/workflows/web-e2e-real.yml$)' <<<"$CHANGED"; }

for s in $STEPS; do post "local/$s" pending "queued on the build VM"; done
post check pending "running on the build VM ($SHORT)"

ALL_OK=1
for s in $STEPS; do
  fn=s_${s//-/_}
  skip=""
  case $s in lab) need_lab || skip=1 ;; e2e-real) need_real || skip=1 ;; esac
  if [ -n "$skip" ]; then post "local/$s" success "skipped: no changed path concerns it"; continue; fi
  post "local/$s" pending "running"
  t0=$SECONDS
  if $fn > "$LOGDIR/$s.log" 2>&1; then
    post "local/$s" success "passed in $((SECONDS - t0))s"
  else
    ALL_OK=0
    post "local/$s" failure "failed after $((SECONDS - t0))s, log $SHORT-$STAMP/$s.log"
  fi
done

if [ $ALL_OK = 1 ] && [ "$STEPS" = "lint typecheck unit contract lab e2e e2e-real" ]; then
  post check success "all local steps passed on the build VM"
elif [ $ALL_OK = 1 ]; then
  post check pending "partial run ($STEPS): not a full pass"
else
  post check failure "a local step failed, see logs $SHORT-$STAMP"
fi
FINISHED=1
