# Out-of-office reply API (autoreply)

Réglages > Courrier > Réponse automatique (`/settings/mail#autoreply`, `/settings/autoreply` redirects there) edits, per mail account, an automatic reply sent while the user is away: a period, a
subject, a message, and at most one reply per sender every N days. New in the new backend (the old one only
had the Sieve reply of `specs/api/sieve.md`). Mounted at `/api/autoreply`. Every route needs a session
(`401 { "error": "Not authenticated" }` otherwise). Errors are `{ "error": string, "code"?: string }`.

Contract: `packages/contract/src/api/autoreply.ts` (`autoreplyRoutes`). Routes: `apps/api/src/routes/autoreply.ts`;
settings and choice of engine: `apps/api/src/autoreply/service.ts`; Sieve side: `autoreply/sieveVacation.ts`;
Plimail's own replies: `autoreply/responder.ts` and `autoreply/rules.ts`.

## Where the reply runs

Two engines, never both at once for one account:

- **On the mail server (Sieve, preferred).** The reply becomes the `vacation` (RFC 5230) of Plimail's Sieve
  script, written and placed exactly as the server filters routes do (`specs/api/sieve.md#plimails-script`: the
  rules already in the script are kept; the script is activated, or included in the user's active script). The
  server answers on delivery, even while Plimail is down, and applies RFC 5230's own rules (no reply to lists,
  bulk mail, `Auto-Submitted` mail, mail where the account is not a recipient; one reply per sender per `:days`).
  `:addresses` holds the account's address and its aliases (20 at most).
- **In Plimail.** For accounts whose server cannot run it: see "When Plimail replies".

`mode` is what the user asked for: `auto` (default) tries Sieve and falls back to Plimail; `sieve` only Sieve
(a failure is an error, nothing is stored); `plimail` only Plimail. `auto` does not try Sieve when the reply has
an HTML message (the Sieve script carries plain text only): `engineReason: "html"`.

Sieve is not usable, and `auto` falls back with that `engineReason`, when: the account signs in with OAuth
(`oauth`), Sieve writes are off (`SIEVE_READ_ONLY` or `IMAP_READ_ONLY`, `read_only`), the server cannot be
reached or refuses TLS (`unavailable`), refuses the login (`auth_failed`), has no `vacation` (`no_vacation`), has
no `date` and `relational` while the reply has dates (`no_dates`), Plimail's script was edited by hand
(`plimail_edited`, it is never overwritten here), another script is active and cannot include Plimail's
(`other_active`), or the server refused the script (`rejected`, `failed`).

**Never two replies.** While a Sieve reply is on (`engine: "sieve"`, `enabled: true`, or its turning off still
pending), any save writes the Sieve side first: a save that changes it or moves it to Plimail writes the Sieve
vacation (off, behind `if false`, its text kept) and stores the settings only once that worked. If the server
cannot be written then, the save answers the error and nothing changes (no fallback: the server would go on
answering). Turning it **off** is the exception: it is stored at once even when the server cannot be written,
with `sievePending: true` and the reason in `engineReason`; the page says that the server's reply stays active
until Plimail can write it, and the responder tries again every 15 minutes (below).

**A vacation already on the server.** The old backend and the server filters screen wrote the vacation of
Plimail's script without any settings row. When an IMAP, non-OAuth account has no row, `autoreply.get` and the
first `autoreply.update` read Plimail's script on the server (read only); a vacation found there becomes the row,
`engine: "sieve"`, `enabled` as on the server, its subject, text, dates and days. So the page shows it, turning
the reply off turns it off on the server, and Plimail never answers beside it. A server that cannot be read is
treated as having none (logged). `sieve.saveVacation` (`PUT /api/sieve/:accountId/vacation`) keeps the row in
step: a vacation it turns on makes the row run on Sieve with that text (Plimail stops answering); one it turns
off turns off a row that runs on Sieve. A raw script written with `sieve.saveScript` is not read back.

**Sieve upkeep.** Every 15 minutes the responder writes again the Sieve side of rows marked `sievePending`, and,
in `auto` mode, tries Sieve again for a reply that fell back to Plimail after a failure that may pass
(`unavailable`, `failed`, `read_only`; a server that refused the login, `auth_failed`, is tried again only
once the account's stored password changed, never with the refused one: repeated refused logins get the
server's address banned by fail2ban; `rejected` is never retried): once written, the row moves to Sieve. A row
saved meanwhile is never overwritten (the write is checked against it and marked pending again). A failed try
waits 15 minutes.

Differences between the engines, on purpose and documented on the page:

- Sieve's dates are whole days in the **mail server's** time zone (`currentdate`); Plimail's are whole days in
  `timeZone`.
- In `reply` subject mode the Sieve script has no `:subject`; the server builds it (Dovecot Pigeonhole: `Auto:`
  and the original subject).
- The Sieve reply is plain text; Plimail sends the HTML message too when there is one, else an HTML copy of the
  text.
- The two keep separate "already answered" memories: when the reply moves from Plimail to Sieve, a sender
  Plimail answered within the last `intervalDays` may get one more reply from the server (and the other way
  round). Accepted: at most one extra reply per sender per move.

## When Plimail replies

Once a minute, and 2 s after a `new_messages` event for an INBOX, for each account whose reply is on and runs on
Plimail (`engine: "plimail"`, account enabled), 8 accounts at once and one per user. An account whose mail server is
slow is left to itself after 30 s and not looked at again until it is done; the others go on:

1. **Guards.** With `SMTP_DISABLED` or `IMAP_READ_ONLY` (the shadow run), nothing is sent, and the floor (below)
   moves to now: mail that arrived while sending was off is never answered later, even when its row is synced
   again. Outside the period (today, in `timeZone`, before `startDate` or after `endDate`) nothing is sent and the
   floor moves to now as well.
2. **Which mail: arrival, never sync time.** A message's arrival is its `date` column, the server's INTERNALDATE
   (kept by MOVE and COPY); `synced_at` changes on every upsert, resync and move and only drives the scan. A row
   is answered only when it is in INBOX (mail a server rule filed away, Junk/spam and every other folder never
   are), not deleted, has a date, **arrived after the floor** (`enabled_at`, when the reply was last turned on or
   moved past by a guard, less 5 minutes of clock skew), arrived within the last 3 days, and **reached INBOX
   within 30 minutes of its arrival** (`synced_at <= date + 30 min`). So mail synced again after a UIDVALIDITY
   reset, re-upserted, or moved into INBOX later by the user or another client (out of Junk or Archive) is
   never answered; neither is mail that arrived while Plimail was down for more than 30 minutes (Sieve covers
   that case when the server has it). Each message skipped as too late is counted and logged once (a warning with
   the count), so a sync that runs late shows in the logs. The scan reads rows synced after the scan cursor minus 10 minutes, page
   by page of 200, oldest first, for at most a minute per account and look; the next look goes on from there.
3. **Cheap checks** on the row: no sender, the account's own address or alias, a no-reply sender (below), or a
   row marked bulk: no reply.
4. **Header checks** on the header block the mail server holds (one FETCH): no reply when
   - `From` is missing or has more than one address; it is the account's address or an alias;
   - the sender or the `Return-Path` is a robot: local part `noreply`, `no-reply`, `no_reply`, `donotreply`,
     `do-not-reply`, `mailer-daemon`, `postmaster`, `bounce(s)`, `listserv`, `majordomo`, `owner-*`, `*-request`,
     `*-bounce(s)`, `*-owner` (any case, with `+tag` or `-tag`);
   - `Auto-Submitted` is present and not `no` (RFC 3834);
   - `Precedence` is `list`, `bulk` or `junk`;
   - any of `List-Id`, `List-Unsubscribe`, `List-Post`, `List-Owner`, `List-Help`, `Mailing-List` is present;
   - `X-Auto-Response-Suppress` holds `All`, `OOF` or `AutoReply`;
   - `Return-Path: <>` (a bounce);
   - `Content-Type` is `multipart/report` or a delivery or disposition notification;
   - `X-Spam-Flag`, `X-Spam-Status` or `X-Spam` starts with `yes`;
   - there is no `Return-Path` (a message copied in by a client, never delivered), or it is ours;
   - none of the addresses in `To` and `Cc` is the account's address or an alias (Bcc, a list address, a
     forward): only a direct recipient is answered.
     The one-reply-per-sender window holds both the envelope sender and the `From` address: a sender whose
     envelope address changes per message (VERP, BATV) is still answered once.
     The reply goes to the **envelope sender**, the `Return-Path` address the server recorded at delivery (RFC 3834
     section 4, as Sieve vacation does), never to `From` when they differ: a forged `From` gets no backscatter.
5. **One reply per sender.** The claim is one transaction under a per-account lock that every claimer takes: it
   checks that the reply is still on and runs on Plimail (a save that turns it off or moves it to Sieve stops a
   run in flight at its next message), that the account sent fewer than 30 replies in the last hour (a hard cap
   across processes; the rest waits), then inserts the log row `(account, sender)`, or updates it when the last
   reply is older than `intervalDays`. Only the winner sends.
6. **Send** through the account's SMTP connector (the same path as every send: admin connection policy,
   `SMTP_DISABLED`, 421 retry): From the address the mail was sent to (the account, or the alias with its name),
   To the sender, subject per `subjectMode` (`custom`: `subject`; `reply`: `Re: ` and the original subject, once),
   headers `Auto-Submitted: auto-replied`, `X-Auto-Response-Suppress: All`, `In-Reply-To` (the Message-ID) and
   `References` (the message's references, the newest 19, then its Message-ID), text and HTML parts. No copy in
   Sent. A send that fails gives the log slot back and is not tried again for that message. One whose server took
   the whole reply and never answered may have gone out: it keeps the slot, so the sender gets no second one.
   **Envelope sender**: the account's (or the alias's) address, not the null sender `<>` RFC 3834 suggests: many
   submission servers refuse `<>` from an authenticated user. Loops are then held back by the per-sender window,
   our `Auto-Submitted: auto-replied` (which other responders honour) and the skip rules above.
7. **Shutdown.** The responder stops starting new looks at the first shutdown step; the engine step waits at
   most 2 s for a reply in flight, after which the responder writes nothing more to the database (a send cut
   there keeps its claim: that sender is not answered again within the window).

Log rows older than 31 days are removed.

## Storage

Migration `0018_mail_autoreply`, two new tables (additive; the old backend ignores them):

- `mail_autoreply_settings`: one row per account (`account_id` primary key, `ON DELETE CASCADE`): the settings,
  `mode`, `engine` and `engine_reason`, `enabled_at` (the floor), `scan_cursor`, `updated_at`, `sieve_pending`
  and `sieve_retry_at` (the Sieve upkeep).
- `mail_autoreply_log`: `(account_id, sender)` primary key, `sender` in lower case, `last_replied_at`.

## autoreply.get

`GET /api/autoreply/:accountId`. Session. Reads the mail server only when the account has no settings row yet
(see "A vacation already on the server"): one ManageSieve read, on a per-user budget of its own (10 a minute,
apart from the saves; past it, the defaults). An account found without a vacation is not read again for an hour
(per process).

- `404 { "error": "Not found" }`: `:accountId` not a UUID, not the user's, or not an IMAP account.
- `200 Autoreply`: `{ accountId, enabled, startDate, endDate, timeZone, subjectMode, subject, bodyText, bodyHtml,
  intervalDays, mode, engine, engineReason, updatedAt, sievePending }`. Before the first save: `enabled: false`, no dates,
  `timeZone: "UTC"`, `subjectMode: "custom"`, empty texts, `bodyHtml: null`, `intervalDays: 7`, `mode: "auto"`,
  `engine: null`, `engineReason: null`, `updatedAt: null`, `sievePending: false`.

## autoreply.update

`PUT /api/autoreply/:accountId`. Session. Body `AutoreplyInput`: `{ enabled, startDate, endDate, timeZone,
subjectMode, subject, bodyText, bodyHtml?, intervalDays, mode? }`. Answers the stored `Autoreply`.

Checks, in order, before anything is sent anywhere (`400 { error, code: "invalid_autoreply" }`):

- a body that does not match the schema: `Invalid out-of-office reply`;
- `subject` (trimmed) longer than 200 characters or holding a line break or control character: `Invalid subject`;
- `bodyText` (CRLF made LF, trimmed) longer than 4000 characters or holding a control character but line feed:
  `Invalid message`; `bodyHtml` longer than 50 000 characters: `Invalid HTML message` (it is sanitized as a
  compose body; empty after that is `null`);
- `enabled` with an empty `bodyText`: `Write the message to send`; `enabled`, `custom` subject and an empty
  `subject`: `Write the subject of the reply`;
- dates not `YYYY-MM-DD` or not a real day: `Invalid date`; `endDate` before `startDate`:
  `The end date is before the start date`;
- `timeZone` not an IANA zone the server knows: `Unknown time zone` (empty is `UTC`);
- `intervalDays` not an integer from 1 to 30: `Days must be between 1 and 30`.

Then `404` as for `autoreply.get`, then `429 { code: "rate_limited" }` past 10 saves a minute per user (each may
log in to the mail server), then the save described in "Where the reply runs". Errors of the Sieve side, when it
must be written: `400 sieve_oauth|sieve_not_imap|sieve_no_vacation|sieve_no_dates`,
`409 sieve_other_active|sieve_plimail_edited`, `502 sieve_unavailable|sieve_auth_failed|sieve_rejected|sieve_failed`,
`503 sieve_read_only`; nothing is stored then. A save that turns the reply off is never refused for these: it is
stored with `sievePending: true` (see "Never two replies").

Turning the reply on (or moving it from Sieve to Plimail) sets the floor to now: Plimail never answers mail that
arrived before.
