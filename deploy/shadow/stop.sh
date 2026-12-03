#!/usr/bin/env bash
# Stops the shadow run and deletes its copy of the database (it holds real mail headers).
# compare.log is kept. Touches nothing but the plimail-shadow compose project (SHADOW_PROJECT, never
# COMPOSE_PROJECT_NAME), and refuses when that project holds a container another compose file created.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
load_env
run_values
shadow_down || exit 1
say "shadow stopped, copy deleted; compare.log kept in $HERE"
