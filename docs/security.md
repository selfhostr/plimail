# Security

## Threat model in brief

Plimail holds the credentials to your mailboxes and renders mail written by strangers. The things it
protects against, and how:

| Threat                                    | Defence                                                                                                                                        |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Hostile mail running script in the reader | HTML is sanitized with an allowlist before it is stored; the body is shown in an isolated frame (below)                                        |
| Mail tracking and remote content          | Remote images are blocked until the reader allows them, then fetched through the server's image proxy; known open-tracking pixels are replaced |
| Stolen database                           | Mail passwords, OAuth tokens and SMTP settings are encrypted with `ENCRYPTION_KEY`, which is not in the database                               |
| Forged requests from other sites          | A mutating `/api` request needs an `X-Requested-With` header                                                                                   |
| The server as a way into your network     | Outbound fetches (image proxy, autoconfig, CalDAV discovery) refuse private addresses unless the instance allows them                          |
| Direct access bypassing the proxy         | `TRUST_PROXY_HOPS` and publishing the port on a private address only (see [`self-hosting.md`](self-hosting.md))                                |

Out of scope: a compromised host or Docker daemon, a compromised mail provider, and anyone who holds both
the database and the `ENCRYPTION_KEY`.

Every response carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: same-origin`, a `Permissions-Policy` that turns off camera, microphone and geolocation, and
a `Content-Security-Policy` (`script-src 'self'`, `object-src 'none'`, `base-uri 'self'`). Behind a proxy that
says HTTPS it also sends `Strict-Transport-Security`. Source: `apps/api/src/middleware.ts`.

## Mail in an isolated frame

The default renderer shows the sanitized body in a sandboxed iframe fed from `srcdoc`, so the message never
runs in the page that holds your session. The frontend that does this is not built from this repository: it is
the existing Plimail web app, which the image takes from the previous published image (`Dockerfile`).
TODO: describe the exact iframe `sandbox` attributes once the frontend source is reachable from this repo.

Inline images (`cid:`) are replaced by `data:` URIs before sanitizing so the frame can show them. The image
proxy and the other routes that return untrusted content answer with `Content-Security-Policy: default-src 'none'; sandbox`.

## HTML sanitizing

`packages/mime/src/sanitize/` (rules at the top of `index.ts`, invariant INV-20 in `specs/invariants.md`).
A body is sanitized once, when first fetched, and the sanitized copy is what is stored and served.

- The HTML is rebuilt the way a browser parses it first; inputs beyond the size, depth or work limits are
  still sanitized, never skipped.
- Only an allowlist of tags and attributes survives. No `script`, `iframe`, `object`, `embed`, `svg`, `math`,
  `form`, `input`, `base`, `meta` or `link`, no `on*` handlers, no `srcdoc`.
- Links get `rel="noopener noreferrer"`; `http:` becomes `https:`; `javascript:`, `data:`, `vbscript:`,
  relative and fragment links are dropped.
- Remote `url()` in `<style>` is removed (no CSS beacons) and style text is sealed so it cannot close its own
  block.
- At serve time, remote images are replaced by a placeholder until the reader allows them, then go through
  the image proxy: https only, public addresses only, no cookie, no referrer, raster images only (never SVG),
  at most 10 MiB.

The sanitizer is a maintainer-reviewed boundary: a change to it needs a test that fails without the change.

## Encryption of secrets

`ENCRYPTION_KEY` is 64 hexadecimal characters (32 bytes). Mail passwords, OAuth tokens, SMTP settings and
the users' AI assistant keys (`user_ai_settings.api_key`) are stored as `enc:v1:<iv>:<tag>:<ciphertext>` (AES-256-GCM, a separate key per purpose derived with
HKDF-SHA256). The format is the old backend's, so the same key reads data written by either. An AI key is
also bound to its user, its provider and the provider address inside the ciphertext
(`ai-key:v2:<user id>:<provider>:<sha256 of the address>:`), so a ciphertext copied from another column or
another user's row, or a row whose provider or address was rewritten, is refused instead of being sent to
a provider address (specs/api/ai.md). Setting or changing `AI_OLLAMA_URL` or `AI_OPENAI_COMPATIBLE_URL`
also makes the keys saved for the previous address unreadable: those users enter their key again.

- Generate it with `openssl rand -hex 32` and keep a copy outside the server. Back it up together with, but
  not inside, your database dumps.
- Changing or losing it does not corrupt anything but makes every stored credential unreadable: each account
  must be signed in again, and each user of the AI assistant must enter their provider key again. There is
  no key rotation command in this repository.
- TOTP recovery codes are hashed under a random instance key stored encrypted in `instance_keys` (row
  `totp_recovery_codes`). The clear text is `totp-recovery-key:v1:<64 hex>`, so an encrypted value copied from
  another column is refused, never taken as the key. A key rotation must re-encrypt that row like the other
  encrypted columns (keeping the clear text as is); then the codes keep working. If the key is changed
  without it, or the row holds anything else, generating or using a code answers 500 (logged) until an admin
  deletes that row; users then generate new codes.
- Values without the `enc:v1:` prefix are legacy plaintext and are returned unchanged.
- `SESSION_SECRET` (32 characters or more) only signs session cookies. Changing it signs everyone out.
- Logs are JSON on stdout; secrets and passwords are not logged. Email addresses are masked (`[email]`) in
  error objects and in the IMAP and OAuth error texts (the server's login answer often repeats the address);
  CalDAV hrefs and URLs in calendar log lines keep the host and a 12-character hash of the whole value, never
  the path (`/calendars/<address>/...`). Errors stored on the account and shown to the user keep their words.

## Post-quantum

Someone can record encrypted traffic today and try to read it once quantum computers exist. A hybrid key
exchange protects against that. Here is where Plimail has it and where it does not.

Post-quantum:

- Outgoing TLS from the API (IMAP, SMTP, CalDAV, OAuth, image proxy) when the server on the other side supports it.
  Node 22 with OpenSSL 3.5 offers `X25519MLKEM768` by default. Never set `ecdhCurve`: Outlook, iCloud and Zoho do
  not have the hybrid and would refuse the connection. At start the API logs
  `tls post-quantum key exchange available` (a warning if it is false), and `tlsPostQuantum.test.ts` fails when
  a Node, OpenSSL or image upgrade drops the group.
- The Cloudflare edge and the `cloudflared` tunnel (cloudflared 2026.5 or later, post-quantum by default, with a
  fallback to classic when it fails).
- iOS 26 and later, for the app's own connections.

Not post-quantum:

- Web Push to browsers. The standard imposes P-256, so a browser cannot do better.
- PGP, until openpgp.js supports post-quantum keys.
- Signatures and passkeys (DKIM, TLS certificates, WebAuthn).
- iOS 17 to 25, Android, and any IMAP or SMTP server without the hybrid. The connection works, with classic
  key exchange only.

Native push with X-Wing (a hybrid key encapsulation) is in progress in another change.

### If a secret leaks

Rotate only what leaked, in this order of impact.

- `SESSION_SECRET`: change it and restart. Everyone is signed out.
- Push relay token: make a new one (`openssl rand -hex 32`), put its SHA-256 in `RELAY_INSTANCES` on the relay,
  set `PUSH_RELAY_TOKEN` on the instance, restart both.
- VAPID keys: generate a new pair (`npx web-push generate-vapid-keys`) and set both variables. Browser
  subscriptions are bound to the old key, so every browser must subscribe again (the user turns notifications
  off and on).
- Tunnel token: in the Cloudflare dashboard, refresh the tunnel token and restart `cloudflared` with the new one.
- FCM service account: create a new key in the Firebase project, point `FCM_SERVICE_ACCOUNT_FILE` at it,
  restart the relay, then delete the old key.
- APNs key: create a new `.p8` in the Apple Developer account, set `APNS_KEY_FILE` and `APNS_KEY_ID`, restart
  the relay, then revoke the old key.
- `ENCRYPTION_KEY`: there is no rotation tool. This is a gap. If it leaks, the stored mail credentials must be
  considered exposed: change the passwords at the providers, and every account must be added again.

## Reporting a vulnerability

See [`SECURITY.md`](../SECURITY.md): use GitHub private vulnerability reporting
(<https://github.com/selfhostr/plimail/security/advisories/new>) and never open a public issue for a vulnerability.
