# Contributing to plimail

Read [AGENTS.md](AGENTS.md) and [docs/PLAN.md](docs/PLAN.md) first: they set the scope of version 1, who owns which package and the rules that matter most (no data loss, mail is not UTF-8, IDLE must really run).

## Set up

Node 22.18 or later, pnpm (the version pinned in `package.json`, through corepack) and Docker.

```bash
pnpm install
pnpm lab:up   # local Dovecot, Mailpit, Toxiproxy and PostgreSQL
pnpm check    # Biome, type check and tests of the packages you changed
pnpm dev      # the API with --watch
```

Tests that need PostgreSQL or the lab run with `pnpm lab:testdb` and `PLIMAIL_TEST_DATABASE_URL=postgres://plimail:plimail@localhost:5433/plimail_test`. Every variable is described in [docs/CONFIG.md](docs/CONFIG.md), and the validation gates in [docs/GATES.md](docs/GATES.md).

## What CI checks

`pnpm biome ci .`, then type checks and tests of every package (`pnpm turbo run typecheck typecheck:test test`), and, when packages, apps or the lab change, the lab tests against Dovecot, Mailpit and PostgreSQL. Every push to `main` also builds and publishes the `edge` image.

## Branches and pull requests

- Work on a short branch, never on `main`.
- One topic per pull request. Titles and commits follow Conventional Commits, for example `fix(imap): ...` or `feat(api): ...`.
- Sign off every commit (Developer Certificate of Origin): `git commit -s`.
- Write the test that fails without your change. Unit tests sit next to the code (`*.test.ts`).
- Say why in the pull request when you add a dependency. Dependencies must be under an OSI-approved licence.

## Rules of the project

- Never talk to a real mail server and never send real mail: use the lab.
- Never commit secrets, real mail, real credentials, real hostnames or IP addresses. Use `example.com` and the documentation ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`).
- The old backend may be read to answer a behaviour question, never copied.
- Text in the repository is written in English.

## Security

Report vulnerabilities privately, see [SECURITY.md](SECURITY.md).
