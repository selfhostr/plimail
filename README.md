<div align="center">
<a href="https://github.com/selfhostr/plimail"><img src=".github/assets/banner.svg" alt="plimail: all your mail accounts in one self-hosted webmail" width="100%"></a>

**A self-hosted webmail that brings your IMAP accounts, calendars and contacts into one browser tab.**

[Documentation](docs/README.md) · [Self-hosting](docs/self-hosting.md) · [Configuration](docs/CONFIG.md) · [Security](docs/security.md) · [Validation gates](docs/GATES.md) · [Plan](docs/PLAN.md)

[![CI](https://github.com/selfhostr/plimail/actions/workflows/ci.yml/badge.svg)](https://github.com/selfhostr/plimail/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
</div>

## Overview

plimail is a webmail you run on your own server. You add the mail accounts you already have (any IMAP and SMTP provider) and read, sort, send and search them from one place, with their calendars and address books next to them. This repository is a new backend for it, written from scratch in TypeScript: it serves the existing plimail web app unchanged, on the same PostgreSQL database, so an instance can move to it without migrating data. Free, for good: MIT licence, no paid edition.

> **Not ready for use yet.** The backend is being written and checked against the one it replaces. See [Limits](#limits).

## Quick start

There is no release yet. Every push to `main` builds `ghcr.io/selfhostr/plimail:edge`, but `main` still runs on a simulated mail engine, so it reads no real mailbox: do not point it at your accounts. The [self-hosting guide](docs/self-hosting.md) describes the intended setup and will be final with the first release; coming from the old backend: [migrating](docs/migrating.md).

To work on it, with Node 22.18 or later, pnpm and Docker:

```bash
git clone https://github.com/selfhostr/plimail.git && cd plimail
pnpm install
pnpm lab:up   # local Dovecot, Mailpit, Toxiproxy and PostgreSQL, never a real mail server
pnpm check    # lint, type check and tests of the packages you changed
```

The backend needs four values (`SESSION_SECRET`, `ENCRYPTION_KEY`, `DB_PASSWORD` or `DATABASE_URL`, `APP_URL`): see [configuration](docs/CONFIG.md). Starting points for operators: [`.env.example`](.env.example) and [`docker-compose.example.yml`](docker-compose.example.yml), described in [self-hosting](docs/self-hosting.md). Everything lives in PostgreSQL: back up the database and keep `ENCRYPTION_KEY` with it, because without the key the stored mail passwords cannot be decrypted.

## Features

What version 1 covers, from [the plan](docs/PLAN.md):

- **Every account in one place.** IMAP and SMTP accounts from any provider, a unified inbox, folders, flags, moves and search.
- **Live.** IMAP IDLE where the server supports it, and changes pushed to the browser over a WebSocket.
- **Sending.** Signatures, undo send, scheduled send and a retry when the server answers "try again later".
- **Calendars and contacts.** CalDAV calendars with invitations, CardDAV address books.
- **Sign-in.** Passwords, TOTP and passkeys. An admin page manages the users.
- **Careful with mail.** HTML is sanitized, remote images go through a server-side proxy, and a move or a delete checks the UID and the Message-ID before it acts.
- **Drop-in.** The same routes, WebSocket events, PostgreSQL schema and `ENCRYPTION_KEY` as the backend it replaces.

## Architecture

One Node 22 process: a Hono API (`apps/api`) on port 3000 that also serves the web app, an IMAP engine built on imapflow (`packages/imap`), MIME parsing (`packages/mime`), sending (`packages/smtp`) and CalDAV and CardDAV (`packages/calendar`). State is PostgreSQL only, sessions included: no Redis. The API contract is written as zod schemas in `packages/contract`, from the behaviour specs in `specs/`.

## Limits

- Alpha, in active development. `main` runs a simulated mail engine until the real one is wired in, and the validation gates against the old backend (G2 to G4) are not passed yet: [status](docs/GATES.md).
- The web app is not built from this repository. The image copies it from the earlier plimail image ([laupernoe/plimail](https://github.com/laupernoe/plimail)), which is under AGPL-3.0, not MIT.
- Mail rules, Sieve filters, categories, block list, PGP, contact groups, API tokens, integrations and Google or Microsoft sign-in come after version 1: until then their routes answer empty.
- One instance per database: rate limits and the event bus live in memory.
- No HTTPS of its own: put a reverse proxy in front of port 3000.
- No tagged release: configuration variables, routes and the image can still change.

## Contributing

Issues and pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

## License

MIT, see [LICENSE](LICENSE). Provided "as is", without warranty of any kind.

## Support

plimail is free and has no company behind it. If it saves you time: [sponsor us on GitHub](https://github.com/sponsors/selfhostr).
