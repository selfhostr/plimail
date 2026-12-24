#!/bin/sh
# Create (or recreate) the disposable test database in the lab Postgres and give it the schema of a started server:
# the base schema and every migration.
# Then: PLIMAIL_TEST_DATABASE_URL=postgres://plimail:plimail@localhost:5433/plimail_test
set -eu
cd "$(dirname "$0")/.."
psql() { docker compose -f lab/compose.yml exec -T postgres psql -q -v ON_ERROR_STOP=1 -U plimail "$@"; }
psql -d plimail -c 'DROP DATABASE IF EXISTS plimail_test WITH (FORCE)' -c 'CREATE DATABASE plimail_test'
node apps/api/src/testing/migrateTestDb.ts "postgres://plimail:plimail@localhost:${PLIMAIL_LAB_PG_PORT:-5433}/plimail_test"
