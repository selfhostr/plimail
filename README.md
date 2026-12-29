<p align="center">
	<img src="https://img.shields.io/badge/status-alpha-orange.svg?style=for-the-badge">
	<a href="https://github.com/selfhostr/plimail/stargazers">
		<img src="https://img.shields.io/github/stars/selfhostr/plimail.svg?style=for-the-badge">
	</a>
	<br><br>
	<picture>
		<source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
		<img src="docs/assets/logo-light.svg" width="300" alt="plimail">
	</picture>
</p>

plimail is a self-hosted webmail that comes as a pre-built Docker image. It puts all your IMAP accounts,
calendars and contacts in one browser tab, with one inbox across all of them.

- [Quick Setup](#quick-setup)
- [Full Setup](https://selfhostr.io/plimail/docs/)
- [Screenshots](https://selfhostr.io/plimail/docs/screenshots/)

## Project Goal

We wanted one webmail for all our mailboxes that we run ourselves and can trust. Mail is the one thing
that must never be lost or silently left out of date, so reliability comes first and features second.
A move or a delete checks the message before it acts, and a sync that stops working says so instead of
failing quietly.

## Features

- One unified inbox for any IMAP and SMTP provider, with folders, flags, moves, labels and fast search
- New mail shows up live (IMAP IDLE and WebSocket)
- Undo send, scheduled send, signatures, and never the same mail twice after a lost answer
- A Newsletters page to unsubscribe from every list in one place
- An optional Promotions folder: advertising is filed apart, orders, invoices and codes stay in the inbox
- CalDAV calendars with invitations (week, month and list), CardDAV contacts
- Mail rules, Sieve filters, out-of-office replies, PGP, contact groups and API tokens
- Team chat for an organisation: channels, direct messages, posts, webhooks and voice rooms
- An optional AI assistant, with the provider and key you choose
- Passwords, TOTP and passkeys, encrypted backups, and an admin page for users
- HTML is sanitized and remote images go through a server-side proxy
- Native iPhone and Android apps in this repository (`apps/ios`, `apps/android`), in testing, not in the stores yet
- In English, French, German and Italian

What changed in each version is in the [changelog](CHANGELOG.md).

## Quick Setup

1. [Install Docker](https://docs.docker.com/install/)
2. Create a docker-compose.yml file similar to this:

```yml
services:
  plimail:
    image: ghcr.io/selfhostr/plimail:latest # or codefloe.com/selfhostr/plimail:latest
    restart: unless-stopped
    # On stop, plimail first delivers the sends still held for undo: Docker's 10 s default can cut it off.
    stop_grace_period: 30s
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    # Without this, Docker keeps every log line for ever.
    logging: &logging
      driver: json-file
      options: { max-size: 10m, max-file: "5" }
    env_file: .env
    depends_on:
      postgres:
        condition: service_healthy
    ports:
      - "127.0.0.1:3000:3000"

  postgres:
    image: postgres:16
    restart: unless-stopped
    logging: *logging
    environment:
      POSTGRES_USER: plimail
      POSTGRES_PASSWORD: ${DB_PASSWORD}
      POSTGRES_DB: plimail
    volumes:
      - ./pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U plimail -d plimail"]
      interval: 5s
      timeout: 5s
      retries: 10
```

The full example, with separate networks and the optional voice rooms, is
[docker-compose.example.yml](docker-compose.example.yml).

And a `.env` file next to your docker-compose.yml. It holds your secrets: `chmod 600 .env`.

```bash
SESSION_SECRET=   # openssl rand -hex 32
ENCRYPTION_KEY=   # openssl rand -hex 32, back it up with the database
DB_PASSWORD=      # openssl rand -hex 24
APP_URL=https://mail.example.com
```

The first account created becomes the administrator. The sign-up page asks for a setup code, written in the server log:
`docker compose logs plimail` (the last line with `Setup code`). To choose it beforehand, set `SETUP_CODE` in `.env`.

This is the bare minimum configuration required. See the [documentation](https://selfhostr.io/plimail/docs/) for more.

3. Bring up your stack by running

```bash
docker compose up -d
```

4. Open plimail

Put a reverse proxy with TLS in front of `127.0.0.1:3000`, then open the address you set in `APP_URL`.
The proxy must tell Plimail that the browser uses https and pass WebSocket connections. Caddy does both by itself:

```
mail.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

nginx needs these lines:

```nginx
server {
    listen 443 ssl;
    server_name mail.example.com;
    # ssl_certificate and ssl_certificate_key: from your usual tool
    client_max_body_size 50m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 1h;
    }
}
```

If the proxy does not say it, Administration, Server status tells you.

Use one address, the https one. If you also open the same name over plain http on your network, the browser does not
keep that sign-in once you have signed in over https: redirect http to https.

## Backups

An administrator downloads and restores a backup in the settings (Administration, Backup). It holds the users, accounts,
contacts, calendars, rules and settings, and the team chat with its files, encrypted with the
passphrase you choose. The private messages of the chat are only in the full backup, made with passwords and keys. A
backup without them restored over a server leaves the private messages there in place, as long as somebody in the
conversation is in the backup; the page says it when some would be deleted. Whoever has the file and the passphrase can read all of it: keep them apart. It holds no mail,
which stays on your mail server. Backups made before the team chat was added to them still restore, but they bring back
no conversation, and those on the server are deleted.

A server restores files up to 50 MiB. If a backup is larger, the page says so when it is made, with the value to give
to `BACKUP_MAX_BYTES` in `.env`. Set the same value on a new server before you restore there, and check the upload limit
of your reverse proxy, and how long it waits for an answer: a large backup takes minutes to make or restore, and plimail
answers when it is done (with nginx, keep `proxy_read_timeout` at 900s at least). If the files of the chat make the backup too large, leave
them out: the messages then only give their names.

While a backup is made or restored, its file waits in the database. Keep free disk space there of up to three times the
size of the backup: the file, what is restored from it, and what it replaces, which goes only at the end; and, for a backup without passwords and keys, twice the size of the private files that
stay. PostgreSQL's own journal takes up to about 1 GB more during a restore (`max_wal_size`). During the
restore plimail answers slowly or not at all: from half a minute to several minutes for 400 MB, more for 2 GB. A restore of 200 MB of data other than the chat needs about 1 GB of free memory.

## Outgoing connections

plimail connects to addresses that mail and people give it: remote images, sender icons, link previews, calendar
feeds. It refuses the private addresses of your network, but it cannot tell that some public ones are yours too:

- the public address of your server or router, which may show the plimail container something the internet does not
  see, such as the administration page of a router;
- the public IPv6 addresses of the devices at home, when the container has IPv6.

If one of these applies to you, block them for the container in the firewall of the machine. With a fixed subnet for
its Docker network (here `172.30.0.0/24`) and `203.0.113.7` as your public address:

```bash
iptables -I DOCKER-USER -s 172.30.0.0/24 -d 203.0.113.7 -j DROP # the address is on your router
iptables -I INPUT -s 172.30.0.0/24 -d 203.0.113.7 -j DROP       # the address is on this machine
```

For IPv6, use the same rules with `ip6tables`, the IPv6 subnet of the container and the prefix of your home network.
If your mail or calendar server is behind that address, allow its ports first. Such rules are lost at a restart unless
your firewall saves them.

## Contributing

Pull requests are welcome against `main`. All checks must pass before a change is merged.

The code is also mirrored on [CodeFloe](https://codefloe.com/selfhostr/plimail).

Plimail is made by [laupernoe](https://github.com/laupernoe) and [Theroxat](https://github.com/Theroxat), with
[Claude](https://claude.com/claude-code) as a major contributor to the code.

## Getting Support

1. [Found a bug?](https://github.com/selfhostr/plimail/issues)
2. [Documentation](https://selfhostr.io/plimail/docs/)

## License

MIT
