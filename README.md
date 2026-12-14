# plimail

A self-hosted webmail that brings your IMAP accounts, calendars and contacts into one browser tab.

[Docs](https://selfhostr.io/plimail/docs/) · Source: [GitHub](https://github.com/selfhostr/plimail) · [CodeFloe (mirror)](https://codefloe.com/selfhostr/plimail)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

## Quickstart

Alpha: do not point it at accounts you cannot afford to lose. The image contains the API (`apps/api`) and the web app built from `apps/web` in this repository.

```bash
cp .env.example .env   # fill in the required block
docker compose -f docker-compose.example.yml run --rm --no-deps -T plimail node dist/server.mjs --check-config
docker compose -f docker-compose.example.yml up -d
```

Images: `ghcr.io/selfhostr/plimail` and `codefloe.com/selfhostr/plimail`. PostgreSQL holds everything: back it up and keep `ENCRYPTION_KEY` with it, because without the key the stored mail passwords cannot be decrypted. Put a reverse proxy with TLS in front of `127.0.0.1:3000`. See the [docs](https://selfhostr.io/plimail/docs/).

## Features

- IMAP and SMTP accounts from any provider, a unified inbox, folders, flags, moves and search.
- IMAP IDLE where the server supports it, with changes pushed to the browser over a WebSocket.
- Signatures, undo send, scheduled send and a retry when the server answers "try again later".
- CalDAV calendars with invitations, and CardDAV address books.
- Passwords, TOTP and passkeys, with an admin page for users.
- Mail rules and Sieve filters, labels, PGP, contact groups and API tokens.
- HTML is sanitized, remote images go through a server-side proxy, and a move or a delete checks the UID and the Message-ID before it acts.

## Limits

- Alpha, in active development, with no tagged release: configuration, routes and the image can still change.
- One instance per database: rate limits and the event bus live in memory.
- No HTTPS of its own.

For development and the project plan, see [docs/](docs/README.md).

## License

MIT, see [LICENSE](LICENSE). Provided "as is", without warranty of any kind.
