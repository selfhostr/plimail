# Contributing to plimail

The rules that matter most: no data loss (move and delete check the UID and the Message-ID before acting), mail is not UTF-8, IDLE must really run, and a sync that stops must show up in the logs and the health check. `specs/invariants.md` lists them with their tests.

## Set up

Node 22.18 or later, pnpm (the version pinned in `package.json`, through corepack) and Docker.

```bash
pnpm install
pnpm lab:up   # local Dovecot, Mailpit, Toxiproxy and PostgreSQL
pnpm check    # Biome, type check and tests of the packages you changed
pnpm dev      # the API with --watch
```

Tests that need PostgreSQL or the lab run with `pnpm lab:testdb` and `PLIMAIL_TEST_DATABASE_URL=postgres://plimail:plimail@localhost:5433/plimail_test`. Every variable is described in the [configuration reference](https://selfhostr.io/plimail/docs/configuration/).

## What CI checks

`pnpm biome ci .`, then type checks and tests of every package (`pnpm turbo run typecheck typecheck:test test`), and, when packages, apps or the lab change, the lab tests against Dovecot, Mailpit and PostgreSQL. Every push to `main` also builds and publishes the `edge` image.

## Local CI (when GitHub Actions is down)

`scripts/ci-local/` runs the workflows of `.github/workflows/` on the build VM and posts the results as commit statuses: one `local/<step>` per step (`lint`, `typecheck`, `unit`, `contract`, `lab`, `e2e`, `e2e-real`) and a global `check`, which is the status the `main` ruleset requires. `lab` and `e2e-real` are reported as skipped when no changed path concerns them, as the workflows do.

- `run.sh pr <number>` or `run.sh main` runs once. `--dry-run` posts nothing, `--only lint,unit` limits the steps (a partial run never makes `check` green).
- `watch.sh` loops every 2 minutes, takes the open PRs whose head has no `local/*` status, one at a time, then main.
- Security: PR code runs on the VM, so only PRs whose head branch is in this repository (never a fork) and whose author is in `CI_LOCAL_AUTHORS` (default `laupernoe Theroxat`) are run; the rest is written to `watch.log` and skipped. The runner is copied to `~/plimail-ci/bin` from main by `install.sh`, so a PR never supplies the code that tests it, and the token is never passed into a container.
- Setup on the VM: a fine-grained token limited to this repository (Commit statuses: write, Pull requests: read, Contents: read) in `~/.config/plimail-ci/token` (mode 600), then `scripts/ci-local/install.sh --service`.
- Logs: `~/plimail-ci/logs/runs/<sha>-<time>/<step>.log` (the last 60 runs, at most 14 days) and `~/plimail-ci/logs/watch.log` (rotated at 5 MB). Set `CI_LOCAL_LOG_URL` to a URL serving that folder to get a link on each status.
- One run at a time (a lock file): the labs bind fixed host ports and wait up to 10 minutes for them to be free.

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
