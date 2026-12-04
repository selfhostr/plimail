# Security policy

## Supported versions

| Version                         | Supported |
| ------------------------------- | --------- |
| `main` (image tag `edge`)       | yes       |
| the latest release              | yes       |
| older releases                  | no        |

Fixes land on `main` first and ship in the next release.

## Reporting a vulnerability

Report it through GitHub's private vulnerability reports:
<https://github.com/selfhostr/plimail/security/advisories/new>.

Never open a public issue, pull request or discussion for a vulnerability.

Please include:

- the version, image tag or commit you tested;
- what is affected and what an attacker gains;
- the steps to reproduce, with a proof of concept if you have one;
- your setup if it matters (reverse proxy, mail provider, browser).

Do not include real mail, real credentials or real addresses: use `example.com` and the documentation IP
ranges.

We acknowledge a report within 7 days. We make no other fixed promise on timing, but we keep you posted as
we look into it, and credit you in the advisory unless you prefer not to be named.

## Scope

In scope: the backend, the web app, the mobile apps and the push relay, all in this repository, plus the
Docker image. Of special interest: reading another user's mail, calendars or contacts, script running from a
message in the reader, leaked mail passwords or tokens, the server reaching private addresses on behalf of
a user, and a move or delete that acts on the wrong message.

Out of scope:

- an instance that is misconfigured by whoever runs it (no HTTPS, port published to the internet, weak or
  leaked secrets);
- volumetric denial of service (flooding the server with traffic);
- a compromised host, Docker daemon or mail provider, and anything that needs the database and
  `ENCRYPTION_KEY` together;
- social engineering of maintainers or users.

## Running your own instance

A few settings matter most. The [self-hosting guide](docs/self-hosting.md) and
[configuration reference](docs/CONFIG.md) have the details; [security](docs/security.md) explains the threat
model.

- Put a reverse proxy with HTTPS in front, publish the port on a private address only, and set
  `TRUST_PROXY_HOPS` to the number of proxies in front of the API. See
  [reverse proxy](docs/self-hosting.md#reverse-proxy-and-trust_proxy_hops).
- Keep the Content-Security-Policy and the other security headers the server sends. Do not strip or
  loosen them in your proxy.
- Leave `ALLOW_PRIVATE_IMAP_HOSTS` off unless you need mail servers on private addresses or non-standard
  ports. It lets the server reach your internal network.
- Generate `ENCRYPTION_KEY` with `openssl rand -hex 32`, keep it with your database backups, and never change
  it: it encrypts the stored mail passwords and tokens.
