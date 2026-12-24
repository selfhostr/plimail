# apps/api/test

Tests that need more than the unit tests next to the code in `src/`: the ones that run on a real PostgreSQL.

## One way to get a schema

Every test database, in `src/` and here, comes from `createTestDb()` in `src/testing/db.ts`. It takes the
same path as a fresh install at startup: `ensureBaseSchema` (`src/baseline.ts`) loads the production schema
dump (`packages/core/test/schema.sql`) in one transaction, then `applyMigrations` (our additive migrations,
including `sessions`), and returns `{ db, pool, close }`.

- Without `PLIMAIL_TEST_DATABASE_URL`, it is an in-process PGlite (with `pg_trgm` and `unaccent`). This is what `pnpm test` and CI use.
- With it, it creates a throwaway database (`plimail_test_<random>`) on that server and drops it in `close()`.
  Each call gets its own empty database, so tests do not see each other's rows and never touch existing databases.

Do not write DDL by hand in a test: if the schema is missing something, fix the dump or add a migration.

## Running the database tests

```bash
pnpm lab:up && pnpm --filter @plimail/api test:db
```

The other packages (`*.pg.test.ts` of the engine, core and mime, and the lab suites) use one database made by
`scripts/lab-testdb.sh` or `createTestDatabase` of `@plimail/lab`: the same startup path, through
`src/testing/migrateTestDb.ts`.

`test:db` defaults to the lab Postgres (`postgres://plimail:plimail@localhost:5433/plimail`); set
`PLIMAIL_TEST_DATABASE_URL` to use another server (the user needs `CREATEDB`). The Lab workflow runs it in CI.
With the variable set in your shell, the unit tests in `src/` also run on the server instead of PGlite.

`mail-send.pg.test.ts` also needs the lab's Mailpit (SMTP 1025, API 8025): it sends through it, finds its
messages by a unique subject and never clears Mailpit.

## Coverage

```bash
pnpm --filter @plimail/api coverage
```

Runs the unit tests of `apps/api`, then of `packages/smtp` and `packages/calendar`, with V8 coverage
(`@vitest/coverage-v8`). Each package prints a summary and writes `coverage/index.html` (git-ignored)
and `coverage/coverage-summary.json`. There is no threshold and CI does not run it: it is a map of
what the tests do not reach, not a gate.

The unit run leaves out what needs the lab. To see those tests count too, run them with the same flag, for
example `pnpm --filter @plimail/api test:db --coverage` or `pnpm --filter @plimail/smtp test:lab --coverage`
(V8 is the default provider; it prints a table and writes `coverage/` the same way). Read the two reports together: a file that is red in
the unit report is often green in the lab one (`send/pgStore.ts`, the scheduled sender).
