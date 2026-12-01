#!/bin/sh
# Create (or recreate) the disposable test database in the lab Postgres and load the production schema.
# Then: PLIMAIL_TEST_DATABASE_URL=postgres://plimail:plimail@localhost:5433/plimail_test
set -eu
cd "$(dirname "$0")/.."
psql() { docker compose -f lab/compose.yml exec -T postgres psql -q -v ON_ERROR_STOP=1 -U plimail "$@"; }
psql -d plimail -c 'DROP DATABASE IF EXISTS plimail_test WITH (FORCE)' -c 'CREATE DATABASE plimail_test'
psql -d plimail_test < packages/core/test/schema.sql
