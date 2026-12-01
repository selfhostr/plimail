# Read-query benchmark

Times every read query of the mail and search routes on a realistic volume and prints a table.

```bash
pnpm lab:up
pnpm --filter @plimail/api perf                                  # table: query, rows, p50, p95
pnpm --filter @plimail/api perf --runs 15 --only threaded        # filter by name, more samples
pnpm --filter @plimail/api perf --explain /tmp/plans             # also write EXPLAIN (ANALYZE, BUFFERS) per query
pnpm --filter @plimail/api perf --sql test/perf/proposed-indexes.sql   # measure a schema proposal
pnpm --filter @plimail/api perf --json                           # machine-readable
```

It creates a throwaway database on the lab Postgres through `createTestDb()` (`PLIMAIL_TEST_DATABASE_URL`,
default `postgres://plimail:plimail@localhost:5433/plimail`), loads `seed.sql`, runs the queries and drops
the database at the end (also on failure). Other databases are never touched. Seeding takes about 30 s.

`seed.sql` is plain SQL (no psql meta-commands) and builds: 1 user, 3 accounts, 50 000 messages (a 20 000
message Archive, big INBOXes, Sent, Drafts, Trash), threads of 4 that cross folders, 35 % unread, starred,
attachments, deleted rows, snoozed rows, 2 KB bodies and snippets, 600 contacts. It flushes the GIN pending
lists so that the numbers are those of a server in steady state.

Each query runs once to warm up, then `--runs` times (default 15); p50 and p95 come from those samples.
Timings include Node and Kysely, so they are what a route pays minus HTTP. Machine load changes the absolute
numbers: compare two runs made back to back, not numbers from different days.

`proposed-indexes.sql` holds schema proposals that are deliberately NOT part of any migration (the schema is
shared with the engine); the file explains each one.

The equivalence tests that guard the rewritten queries are in `src/mail/queries.test.ts` (PGlite in CI, or
the lab Postgres when `PLIMAIL_TEST_DATABASE_URL` is set).
