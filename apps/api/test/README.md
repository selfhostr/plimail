# apps/api/test

Tests that need more than the unit tests next to the code in `src/`.

`accounts.pg.test.ts` runs the accounts store and routes on a real PostgreSQL holding the production schema.
It is skipped unless `PLIMAIL_TEST_DATABASE_URL` is set, so `pnpm test` and CI stay database free.

```bash
pnpm lab:up                                           # Postgres on localhost:5433 (lab/compose.yml)
docker exec plimail-lab-postgres-1 psql -U plimail -c 'create database plimail_api_test'
# load the production schema (the old backend's migrations, in order) into that database, then:
PLIMAIL_TEST_DATABASE_URL=postgres://plimail:plimail@localhost:5433/plimail_api_test pnpm --filter @plimail/api test
```

`mail-send.pg.test.ts` (same variable) also needs the lab's Mailpit (SMTP 1025, API 8025): it sends through
it, finds its messages by a unique subject and never clears Mailpit. It turns the connection policy's
`allow_private_hosts`, `allow_insecure_tls` and `allow_nonstandard_ports` on in that database.

The tests create their own users and remove them afterwards.
