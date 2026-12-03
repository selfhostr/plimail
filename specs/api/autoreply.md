# Out-of-office reply API (autoreply)

Réglages > Courrier > Répondeur (`/settings/mail#autoreply`, `/settings/autoreply` redirects there) edits, per mail account, an automatic reply sent while the user is away: a period, a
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

**Never two replies.** While a Sieve reply is on (`engine: "sieve"`, `enabled: true`), any save writes the Sieve
side first: a save that turns it off, changes it, or moves it to Plimail writes the Sieve vacation (off, behind
`if false`, its text kept) and stores the settings only once that worked. If the server cannot be written then,
the save answers the error and nothing changes (no fallback: the server would go on answering).

Differences between the engines, on purpose and documented on the page:

- Sieve's dates are whole days in the **mail server's** time zone (`currentdate`); Plimail's are whole days in
  `timeZone`.
- In `reply` subject mode the Sieve script has no `:subject`; the server builds it (Dovecot Pigeonhole: `Auto:`
  and the original subject).
- The Sieve reply is plain text; Plimail sends the HTML message too when there is one, else an HTML copy of the
  text.

## When Plimail replies

Once a minute, and 2 s after a `new_messages` event for an INBOX, for each account whose reply is on and runs on
Plimail (`engine: "plimail"`, account enabled):

1. **Guards.** With `SMTP_DISABLED` or `IMAP_READ_ONLY` (the shadow run), nothing is sent, and the floor (below)
   moves to now: mail that arrived while sending was off is never answered later. Outside the period (today,
   in `timeZone`, before `startDate` or after `endDate`) nothing is sent and the floor moves to now as well.
2. **Which mail.** INBOX rows only (mail a server rule filed away, Junk/spam, and every other folder are never
   answered), not deleted, synced after the floor (`enabled_at`: when the reply was last turned on) and after the
   scan cursor minus 10 minutes, dated within the last 3 days (a folder synced anew after a UIDVALIDITY reset does
   not answer old mail), 200 per account per look, oldest first.
3. **Cheap checks** on the row: no sender, the account's own address or alias, a no-reply sender (below), a row
   marked bulk, or a sender answered within `intervalDays`: no reply.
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
   - none of the addresses in `To` and `Cc` is the account's address or an alias (Bcc, a list address, a
     forward): only a direct recipient is answered.
5. **One reply per sender.** The log row `(account, sender)` is claimed in one statement (insert, or update when
   the last reply is older than `intervalDays`); only the process that wins sends. Hourly cap: 30 replies per
   account (counted in the log); the rest waits for the next hour.
6. **Send** through the account's SMTP connector (the same path as every send: admin connection policy,
   `SMTP_DISABLED`, 421 retry): From the address the mail was sent to (the account, or the alias with its name),
   To the sender, subject per `subjectMode` (`custom`: `subject`; `reply`: `Re: ` and the original subject, once),
   headers `Auto-Submitted: auto-replied`, `X-Auto-Response-Suppress: All`, `In-Reply-To` (the Message-ID) and
   `References` (the message's references, the newest 19, then its Message-ID), text and HTML parts. No copy in
   Sent. A send that fails gives the log slot back and is not tried again for that message.

Log rows older than 31 days are removed.

## Storage

Migration `0018_mail_autoreply`, two new tables (additive; the old backend ignores them):

- `mail_autoreply_settings`: one row per account (`account_id` primary key, `ON DELETE CASCADE`): the settings,
  `mode`, `engine` and `engine_reason`, `enabled_at` (the floor), `scan_cursor`, `updated_at`.
- `mail_autoreply_log`: `(account_id, sender)` primary key, `sender` in lower case, `last_replied_at`.

## autoreply.get

`GET /api/autoreply/:accountId`. Session. Never connects to the mail server.

- `404 { "error": "Not found" }`: `:accountId` not a UUID, not the user's, or not an IMAP account.
- `200 Autoreply`: `{ accountId, enabled, startDate, endDate, timeZone, subjectMode, subject, bodyText, bodyHtml,
  intervalDays, mode, engine, engineReason, updatedAt }`. Before the first save: `enabled: false`, no dates,
  `timeZone: "UTC"`, `subjectMode: "custom"`, empty texts, `bodyHtml: null`, `intervalDays: 7`, `mode: "auto"`,
  `engine: null`, `engineReason: null`, `updatedAt: null`.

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
`503 sieve_read_only`; nothing is stored then.

Turning the reply on (or moving it from Sieve to Plimail) sets the floor to now: Plimail never answers mail that
arrived before.
