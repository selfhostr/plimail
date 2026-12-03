# CalDAV and CardDAV discovery

Finds the calendar and contacts servers of a mail account with the account's own credentials, so that after
Add account the web can offer "Activer l'agenda" and "Activer les contacts" (both unticked). New: the old
backend had no such route. Contract: `packages/contract/src/api/dav-discovery.ts`. Code:
`apps/api/src/routes/davDiscovery.ts`, `apps/api/src/davDiscovery/`.

## dav.discover

`POST /api/dav-discovery`. Auth: session.

Body, one of:

- `{ accountId }`: a mail account of the session's user. Its address, IMAP host, username and stored
  password are used; the password never leaves the server except to the probed DAV servers below.
- `{ email, username, password, host? }`: typed credentials (nothing stored). `host` is the IMAP host.

Errors: `404 { "error": "Not found" }` for an `accountId` that is not a uuid or not the user's;
`400 { "error": "This mail account has no password to connect with" }` for an OAuth account or one without a
password; `400 { "error": "Email, username and password are required" }` when neither form is complete (or
`accountId` comes with a password); `400 { "error": "Invalid email address" }`; `429 { "error": "Too many
discoveries, try again in a minute" }` past 6 per user and minute, with `Retry-After` (seconds), nothing sent.

Response 200: `{ caldav: Found | null, carddav: Found | null, authFailed: boolean }`, with
`Found = { serverUrl, source: "well-known" | "srv" | "provider" | "path", provider: string | null }`.
`authFailed`: a trusted server answered 401 (the web says the mail password was refused there). Nothing is
created: the web creates what the user ticks with `calendar.addAccountFromMail { accountId, serverUrl }` and
`addressBooks.addAccount { mailAccountId, serverUrl }`.

Order of the candidates (the first confirmed one wins, per kind):

1. `https://<mail domain>/.well-known/caldav` and `/.well-known/carddav` (RFC 6764);
2. the SRV records `_caldavs._tcp.<mail domain>` and `_carddavs._tcp.<mail domain>`, with the TXT `path=`
   (else the target's well-known path). Only ports 443 and 8443;
3. the known providers the mail domain or the IMAP host belongs to (`davDiscovery/providers.ts`: iCloud,
   Fastmail, Infomaniak, mailbox.org, Posteo, Yahoo, Google);
4. the well-known URLs on the mail domain's registrable domain, the IMAP host and its registrable domain;
5. `/remote.php/dav/` (Nextcloud, ownCloud), `/SOGo/dav/` (SOGo), `/dav/` (Zimbra) on the IMAP host and the
   mail domain.

A candidate is confirmed by `PROPFIND` (Depth 0) of `current-user-principal`, then of `calendar-home-set` and
`addressbook-home-set` on the principal. `serverUrl` is the URL that answered the principal, redirects
followed.

Security (the password is the mail account's):

- HTTPS only, on every request and redirect. A plain `http` URL is never requested.
- The password goes only to a host of the mail domain or of its registrable domain, of the IMAP host's
  registrable domain (that host or any name below it), the IMAP host itself, an SRV target of the mail domain,
  or a host of a provider matched in step 3. A redirect, principal or home elsewhere drops the candidate.
- Every connection goes through `guardedFetch` (`apps/api/src/mail/outbound.ts`): the host checked as written
  and on every resolved address (private and reserved ranges refused, whatever the instance allows for mail
  servers), the socket pinned to the checked address (no DNS rebinding), redirects never followed by the
  transport (each hop is checked first), 256 KB per answer.
- Each request: 3 s for the headers, 4 s in all; the SRV and TXT lookups: 2.5 s; everything shares one budget
  of 8 s. At most 6 requests at once. Past the budget, the best of what answered.
- Basic authentication only (no Digest). Nothing about the credentials is logged; the route logs counts.
- With `accountId`, the confirmed origins are remembered for 15 minutes for that user and account (in
  memory, one API process). `calendar.addAccount` / `calendar.addAccountFromMail` with a mail account and
  `addressBooks.addAccount` with `mailAccountId` send the stored password to a `serverUrl` only when its host
  is the account's IMAP or SMTP host, the CalDAV URL its address publishes (autoconfig), or one of these
  remembered origins. A URL the client sends is never trusted by itself.

Sharp edges: a server on a private address is not found (add it by hand in Réglages). The Public Suffix
List used is its ICANN section only. Google refuses an ordinary password: `authFailed`.
