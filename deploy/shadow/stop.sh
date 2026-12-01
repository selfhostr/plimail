#!/usr/bin/env bash
# Stops the shadow run and deletes its copy of the database (it holds real mail headers).
# compare.log is kept. Touches nothing but the plimail-shadow compose project.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
load_env
placeholders
compose down -v --remove-orphans
say "shadow stopped, copy deleted; compare.log kept in $HERE"
