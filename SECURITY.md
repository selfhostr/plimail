# Security policy

## Supported versions

| Version                         | Supported |
| ------------------------------- | --------- |
| `main` (image tag `edge`)       | yes       |
| the latest tag, once one exists | yes       |
| older tags                      | no        |

## Reporting a vulnerability

Use GitHub private vulnerability reporting: <https://github.com/selfhostr/plimail/security/advisories/new>. Never open a public issue for a vulnerability.

Please include the commit or image tag, the steps to reproduce, the impact you see, and any proof of concept. Do not include real mail, real credentials or real addresses: use `example.com` and the documentation IP ranges.

We acknowledge a report within 7 days and give an assessment within 14 days. We fix, publish an advisory, and credit you by GitHub handle unless you prefer not to be named.

## Scope

In scope: the backend (`apps/api`, `packages/*`), the Docker image and the CI configuration in this repository. Of special interest: reading another user's mail, calendars or contacts, script running from a message in the reader, leaking stored mail passwords or tokens, the server reaching private addresses on behalf of a user, and a move or delete that acts on the wrong message.

Out of scope: the web app itself, which is not built from this repository (report it to [laupernoe/plimail](https://github.com/laupernoe/plimail)), a compromised host or mail provider, social engineering of maintainers, and findings that need an already compromised host.
