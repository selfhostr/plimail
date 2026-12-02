#!/bin/sh
# One group of the Lab workflow's matrix (see .github/workflows/lab.yml). Every command of the group runs even
# when an earlier one failed, so a PR shows all red tests at once; the exit status is non-zero if any failed.
# Usage: scripts/ci-lab-group.sh <api|imap-1|imap-2|imap-3|rest>
set -u
cd "$(dirname "$0")/.."
status=0
run() {
  echo "::group::$*"
  "$@" || { echo "::error::failed: $*"; status=1; }
  echo "::endgroup::"
}
case "${1:-}" in
  api)
    run pnpm --filter @plimail/api test
    run pnpm --filter @plimail/api test:db
    ;;
  imap-*)
    # The three shards split the imap lab files; each runs on a lab of its own.
    run pnpm --filter @plimail/imap exec vitest run --config vitest.lab.config.ts --shard="${1#imap-}/3"
    ;;
  rest)
    # Unit tests plus every *.pg.test.ts of every package but the api (its own group), then the other lab suites.
    run pnpm turbo run test --continue --concurrency=1 --filter='!@plimail/api'
    run pnpm test:lab
    run pnpm --filter @plimail/smtp test:lab
    run pnpm --filter @plimail/sieve test:lab
    run pnpm --filter @plimail/carddav test:lab
    run pnpm --filter @plimail/tasks test:lab
    run pnpm --filter @plimail/client test:lab
    ;;
  *)
    echo "usage: $0 <api|imap-1|imap-2|imap-3|rest>" >&2
    exit 2
    ;;
esac
exit "$status"
