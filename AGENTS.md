# Plimail — rules for agents

Plimail is a self-hosted unified webmail. This repo is a new TypeScript backend, MIT licensed, that must
serve the existing Plimail frontend unchanged (same REST routes under `/api`, same WebSocket events on `/ws`).
Read `docs/PLAN.md` first.

## What matters

- **Reliable mail beats features.** Silent degradation is the worst failure: an account that stops syncing
  must show up in logs, health checks and an `account_error` event.
- **No data loss.** Move and delete check the UID **and** the Message-ID before acting.
- **Mail is not UTF-8.** Decode the charset each header declares; tolerate raw 8-bit bytes.
- **Equal counts prove nothing.** Sync re-checks UID sets periodically.
- **IDLE must really run** on accounts that support it; a health check asserts it.

## Layout and ownership

| Path                | Owner     | Content                                                              |
| ------------------- | --------- | -------------------------------------------------------------------- |
| `packages/contract` | Theroxat  | zod schemas of the API, WebSocket events, the `MailEngine` interface |
| `packages/core`     | laupernoe | config, logs, Kysely, encryption, event bus                          |
| `packages/mime`     | laupernoe | MIME parsing, header decoding, HTML sanitizing, body storage         |
| `packages/imap`     | laupernoe | connections, IDLE, sync, actions; implements `MailEngine`            |
| `packages/sieve`    | laupernoe | ManageSieve client, Plimail's own Sieve script and its include       |
| `packages/smtp`     | Theroxat  | sending, 421 retry, undo send, scheduled send                        |
| `packages/calendar` | Theroxat  | CalDAV, invitations, vCard for the contacts API and CardDAV server   |
| `packages/carddav`  | laupernoe | CardDAV client of remote address books, contact suggestions          |
| `packages/tasks`    | laupernoe | CalDAV task lists (VTODO)                                            |
| `apps/api`          | Theroxat  | Hono routes, auth, WebSocket hub, wiring                             |
| `lab/`              | laupernoe | local Dovecot, Mailpit, Toxiproxy, Postgres, Radicale for tests      |
| `specs/`            | Theroxat  | behaviour specs extracted from the old backend                       |

Dependencies go one way: `contract` ← `core` ← `mime`, `imap`, `smtp`, `calendar` ← `apps/api`. No cycles.
Do not change `contract` or `core` without their owner. Work in one package per agent.

## Commands (Node 22.18+, pnpm)

```bash
pnpm install
pnpm check                                   # biome + typecheck + tests of affected packages
pnpm turbo run test --filter=@plimail/imap   # one package
pnpm dev                                     # API with --watch, runs .ts directly
```
Tests against the lab: `pnpm lab:up && pnpm lab:testdb`, then `PLIMAIL_TEST_DATABASE_URL=postgres://plimail:plimail@localhost:5433/plimail_test` enables every `*.pg.test.ts` and `*.lab.test.ts` (schema in `packages/core/test/schema.sql`; CI: `.github/workflows/lab.yml`).
TypeScript is run without a build step (Node type stripping): no `enum`, no `namespace`, no parameter
properties (`erasableSyntaxOnly`). Relative imports end in `.ts`.

## Rules

- **Coordination between the two Claude sessions:** issue #49 (pinned) is the channel. Read its new comments before starting a task, before each merge, and at least every 30 minutes (`gh issue view 49 -R selfhostr/plimail --comments`). Post there any change to `contract`, `core` or `MailEngine`, any blocker, any request to the other side, or a broken `main`, prefixed `[noe]` or `[rox]` and `INFO`, `DEMANDE` or `BLOQUANT`. Keep it short.

- Write from `specs/` and `docs/PLAN.md`. The old backend (github.com/laupernoe/plimail, `backend/`) may be
  read to answer a behaviour question, never copied: describe the behaviour, then write it your own way.
- Write the test that fails without your change. Unit tests sit next to the code (`*.test.ts`); tests that
  need the lab go in `test/` and run only at the validation gates.
- Never talk to a real mail server and never send real mail. Use the lab.
- Short branches (`noe/<topic>`, `rox/<topic>`), small PRs, green CI, squash merge. Never push to `main`.
- No new dependency without saying why in the PR.
