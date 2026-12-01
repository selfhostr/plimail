# apps/api/test

Tests that need more than the unit tests next to the code in `src/`: the ones that run on a real PostgreSQL.

## One way to get a schema

Every test database, in `src/` and here, comes from `createTestDb()` in `src/testing/db.ts`. It loads the
production schema dump (`packages/core/test/schema.sql`), then `applyMigrations` (our additive migrations,
including `sessions`), and returns `{ db, pool, close }`.

- Without `PLIMAIL_TEST_DATABASE_URL`, it is an in-process PGlite (with `pg_trgm`). This is what `pnpm test` and CI use.
- With it, it creates a throwaway database (`plimail_test_<random>`) on that server and drops it in `close()`.
  Each call gets its own empty database, so tests do not see each other's rows and never touch existing databases.

Do not write DDL by hand in a test: if the schema is missing something, fix the dump or add a migration.

## Running the database tests

```bash
pnpm lab:up && pnpm --filter @plimail/api test:db
```

`test:db` defaults to the lab Postgres (`postgres://plimail:plimail@localhost:5433/plimail`); set
`PLIMAIL_TEST_DATABASE_URL` to use another server (the user needs `CREATEDB`). The Lab workflow runs it in CI.
With the variable set in your shell, the unit tests in `src/` also run on the server instead of PGlite.

`mail-send.pg.test.ts` also needs the lab's Mailpit (SMTP 1025, API 8025): it sends through it, finds its
messages by a unique subject and never clears Mailpit.
