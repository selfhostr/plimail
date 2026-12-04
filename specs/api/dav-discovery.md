# CalDAV and CardDAV discovery

Finds the calendar and contacts servers of a mail account with the account's own credentials, so that after
Add account the web can offer "Activer l'agenda" and "Activer les contacts" (both unticked). New: the old
backend had no such route. Contract: `packages/contract/src/api/dav-discovery.ts`. Code:
`apps/api/src/routes/davDiscovery.ts`, `apps/api/src/davDiscovery/`.

## dav.discover

`POST /api/dav-discovery`. Auth: session.

Body: `{ accountId }`, a mail account of the session's user. Its address, IMAP and SMTP hosts, username and
stored password are used; the password never leaves the server except as described below. Typed credentials
are not accepted (a credential oracle the web does not need).

Errors, in this order: `400 { "error": "A mail account is required" }` without a string `accountId`;
`404 { "error": "Not found" }` for an `accountId` that is not a uuid; `429 { "error": "Too many discoveries,
try again in a minute" }` past 6 per user and minute, with `Retry-After` (seconds), counted before any
database read; `404` for an account that is not the user's; `400 { "error": "This mail account has no
password to connect with" }` for an OAuth account or one without a password.

Response 200: `{ caldav: Found | null, carddav: Found | null, suggestions: Suggestion[], authFailed: boolean }`,
with `Found = { serverUrl, source: "well-known" | "srv" | "provider" | "path", provider: string | null }` and
`Suggestion = { kind: "caldav" | "carddav", serverUrl, host }`. `authFailed`: a trusted server challenged and
then refused the credentials (the web says the mail password was refused there). `suggestions`: for a kind
not found, the SRV target the domain names outside its trusted hosts (below); it was never contacted, and the
web shows its host next to an unticked box. Nothing is
created: the web creates what the user ticks with `calendar.addAccountFromMail { accountId, serverUrl }` and
`addressBooks.addAccount { mailAccountId, serverUrl }`.

Order of the candidates (the first confirmed one wins, per kind):

1. `https://<mail domain>/.well-known/caldav` and `/.well-known/carddav` (RFC 6764);
2. the SRV records `_caldavs._tcp.<mail domain>` and `_carddavs._tcp.<mail domain>`, with the TXT `path=`
   (else the target's well-known path). Only ports 443 and 8443. Only a target that is the mail domain, a name
   below it, or the IMAP or SMTP host is probed; any other target becomes a suggestion (RFC 6764 section 8:
   without DNSSEC an SRV answer may be spoofed);
3. the known providers the mail domain or the IMAP host belongs to (`davDiscovery/providers.ts`: iCloud,
   Fastmail, Infomaniak, mailbox.org, Posteo, Yahoo, Google);
4. the well-known URLs on the IMAP host;
5. `/remote.php/dav/` (Nextcloud, ownCloud), `/SOGo/dav/` (SOGo), `/dav/` (Zimbra) on the IMAP host and the
   mail domain.

A candidate is confirmed by `PROPFIND` (Depth 0) of `current-user-principal`, then of `calendar-home-set` and
`addressbook-home-set` on the principal. `serverUrl` is the URL that answered the principal, redirects
followed.

Security (the password is the mail account's):

- Never sent first. Every request goes out without credentials; they are added only to answer a `401` with a
  `WWW-Authenticate` challenge from a trusted host: Digest when offered (MD5 or SHA-256), else Basic when
  offered, else nothing. A second `401` is `authFailed`.
- Trusted hosts, exact names only (no registrable domain, no sibling or subdomain): the mail domain, the IMAP
  and SMTP hosts, an SRV target accepted in step 2, and the hosts of a provider matched in step 3. A redirect,
  principal or home elsewhere drops the candidate; nothing is requested there.
- HTTPS on port 443 or 8443 only, on every request, redirect, principal and home.
- Every connection goes through `guardedFetch` (`apps/api/src/mail/outbound.ts`): the host checked as written
  and on every resolved address (private and reserved ranges refused, whatever the instance allows for mail
  servers), the socket pinned to the checked address (no DNS rebinding), redirects never followed by the
  transport (each hop is checked first, at most 3), 256 KB per answer.
- Each request: 3 s for the headers, 4 s in all; the SRV and TXT lookups: 2.5 s; everything shares one budget
  of 8 s. At most 6 requests at once. Past the budget, the best of what answered.
- Nothing about the address, the hosts or the credentials is logged; the route logs counts only.
- The confirmed origins and the suggested ones are remembered for 15 minutes for that user and account (in
  memory, one API process: on another process creation falls back to the other rules). `calendar.addAccount`
  / `calendar.addAccountFromMail` with a mail account and `addressBooks.addAccount` with `mailAccountId` send
  the stored password to a `serverUrl` only when its host is the account's IMAP or SMTP host, the CalDAV URL
  its address publishes (autoconfig), or one of these remembered origins. A URL the client sends is never
  trusted by itself. Those clients are challenge-first too. A suggestion (and the autodiscovery's CalDAV URL
  read from SRV outside the mail domain) is created only with `confirmPassword`, the mail password typed
  again and checked against the stored one (calendar.md#calendaraddaccount).
- `WWW-Authenticate` is parsed into its challenges (quoted parameters honoured), so `Bearer realm="Basic"`
  offers nothing.

Sharp edges: a server on a private address is not found (add it by hand in Réglages). A well-known URL that
redirects to another host of the same organisation (`example.org` to `cloud.example.org`) is dropped, by
design: only exact hosts are trusted. Google refuses an ordinary password: `authFailed`.
