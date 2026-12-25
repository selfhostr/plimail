# Mail: compose and send

Routes that build, send, hold, schedule and save outgoing mail, answer read receipts, and serve the
images a signature carries. Behaviour extracted from the old backend (`backend/src/routes/send.js`,
`draft.js`, `scheduled.js`, `readReceipts.js`, `signatureImages.js` and the services they call).
Paths below are absolute; the old backend mounts these routers on `/api/mail` and
`/api/signature-images` (`backend/src/index.js` l. 184-187 and 207).

Every route here needs a session. Without one the auth middleware answers `401 { "error": ... }`
before the handler runs (shared behaviour, see the auth spec). Every error body is `{ "error": string }`,
sometimes with extra fields listed per route. The frontend (`frontend/src/utils/api.js` l. 25-77)
turns any non-2xx answer into an `Error` carrying `status`, and, when they are strings, `code`,
`serverNow` and `status` (renamed `state`). Those extra fields are therefore part of the contract.

## Shared behaviour

### Body size limits

The JSON parser accepts up to **35 MB** on `/api/mail/send`, `/api/mail/draft` and
`/api/mail/scheduled*` (attachments travel base64 inside JSON), and 1 MB everywhere else. There is
no multipart upload: files go as base64 strings in the JSON body. A body over the limit is a 413 from
the parser. The signature image upload is the only raw-body route (5 MB, `image/*`).
Source: `backend/src/middleware/bodyParsers.js` l. 19-31.

### The send input (shared by send, scheduled create and scheduled update)

The first failure answers `400 { error }` with the message given here. Order: `accountId` and `to`
present (`!to?.length`: a `to` that is neither a non-empty string nor a non-empty array, such as `{}`
or `5`, is "required"), then the PGP refusal, `composeFont`, `attachments`, `forwardedAttachments`
(`forwardedAttachments[i] is invalid`) and `forwardedMessages` (`forwardedMessages[i] is invalid`),
and only then the recipient lists (`outgoingMail.js` l. 217-265). The table lists the fields, not that
order.

| Field                          | Type                                                  | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accountId`                    | string                                                | required (with `to`): `accountId and to required`                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `to`                           | string[]                                              | required, non-empty. Each entry trimmed, non-empty, no CR, LF or NUL, has an `@` that is neither first nor last, and reads (as nodemailer reads it) as exactly one mailbox, no list and no group: `to[i] is empty or not a string`, `to[i] contains invalid characters`, `to[i] is not a valid email address`, `to[i] must be exactly one address`. The entry is written back as `addr` or `Name <addr>` (the name quoted when it needs it). `to must be an array` if not an array |
| `cc`, `bcc`                    | string[]                                              | optional, default `[]`, same checks with their own name. Once all three lists pass, at most 100 addresses in `to`, `cc` and `bcc` together: `Too many recipients (max 100)` (new: the old backend had no cap)                                                                                                                                                                                                                                                                      |
| `aliasId`                      | string                                                | optional. An alias that does not belong to the account is silently ignored by send (the account identity is used); scheduled refuses it (404 `Alias not found`)                                                                                                                                                                                                                                                                                                                    |
| `subject`                      | string                                                | optional; CR, LF and NUL removed, trimmed                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `body`                         | string                                                | the text or HTML the user wrote                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `bodyIsHtml`                   | boolean                                               | default `false`                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `quotedBody`, `quotedBodyHtml` | string                                                | optional; the quoted original of a reply or forward, appended after the signature                                                                                                                                                                                                                                                                                                                                                                                                  |
| `inReplyTo`, `references`      | string                                                | optional; CR, LF, NUL stripped. `references` defaults to `inReplyTo` when only that is given                                                                                                                                                                                                                                                                                                                                                                                       |
| `editedSignature`              | string or null                                        | absent: the identity's stored signature. `''` or `null`: no signature. A string: sanitized (no script, no tracking) and used instead                                                                                                                                                                                                                                                                                                                                               |
| `priority`                     | `'high' \| 'normal' \| 'low'`                         | anything else becomes `normal`; only non-normal sets the header                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `readReceipt`                  | boolean                                               | only `true` counts: adds `Disposition-Notification-To: <from address>`                                                                                                                                                                                                                                                                                                                                                                                                             |
| `composeFont`                  | `{ family?, size? }`                                  | the writing font. Anything malformed: `composeFont must be { family, size } with a CSS font stack and a size such as "11px"`                                                                                                                                                                                                                                                                                                                                                       |
| `attachments`                  | `{ filename, content, contentType?, encoding? }[]`    | `content` is base64. At most 100 (`Too many attachments (max 100)`), filename required (`attachments[i].filename is required`), content a string (`attachments[i].content must be a base64 string`). `encoding: 'base64'` is sent by the frontend and ignored                                                                                                                                                                                                                      |
| `forwardedAttachments`         | `{ messageId: uuid, part: string, contentId? }[]`     | parts of messages the user owns, fetched from IMAP at send time. At most 100. `part: "rfc822"`: the whole message, as in `forwardedMessages` (see below). `contentId`: an inline image of the quote (see "Inline images of the quote")                                                                                                                                                                                                                                             |
| `forwardedMessages`            | uuid[]                                                | whole messages attached as `message/rfc822` (`.eml`, raw source, every header kept but Bcc). At most 20                                                                                                                                                                                                                                                                                                                                                                            |
| `pgp`                          | `{ encrypted } or { signed: { content, signature } }` | see "PGP field" below                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

**25 MB total** (26 214 400 bytes) over uploads (decoded size, `ceil(len * 0.75)`), forwarded parts
and forwarded messages: `Total attachment size exceeds 25 MB` (400). Forwarded parts are first checked
against their declared size, before any IMAP fetch, then again against the fetched bytes. Forwarded
messages are checked as each raw source arrives. A forwarded message or part the user does not own, or
that no longer exists, is `404 Forwarded message not found` / `404 Attachment not found in message`;
an IMAP fetch that returns nothing is `502 Could not fetch attachment: <filename>` /
`502 Could not fetch the forwarded message`. Forwarded parts are fetched four at a time.

**Forward as attachment** (`forwardedAttachments` entry with `part: "rfc822"`): the server reads the raw source of
that message from the mail server and attaches it as `message/rfc822`, named `<subject>.eml` (CR, LF, NUL, `/`,
`\` and control characters removed, 80 characters at most, `message.eml` without a subject), every header kept
but `Bcc` and `Resent-Bcc` (a Sent copy carries the Bcc header; a forward never tells who got a blind copy),
exactly as `forwardedMessages` does; the browser never downloads and re-uploads it. Ownership: the message must
be a row of an account of the session user (any of the user's accounts, not only the sending one), else
`404 Forwarded message not found`, with nothing fetched. The same message named twice (in either field) is
attached once; more than 20 distinct whole messages in all is `400 Too many forwarded messages (max 20)`. The raw
source has no declared size (no `messages.size` column, and the engine gives no RFC822.SIZE): before any fetch,
the decoded sizes of its stored attachments count as a floor in the 25 MB with everything else, and a message
whose floor no longer fits is not fetched; the source then counts in the 25 MB as it arrives
(`400 Total attachment size exceeds 25 MB` either way). Whole messages are fetched one after the other, and one
at a time per user across that user's parallel sends and draft saves (in memory, per process): a few parallel
forwards of a large message wait for each other instead of loading together.
Works the same for `mailSend.send`, the scheduled routes (the source is fetched when the message is scheduled and
stored with it, like the other forwarded parts) and `mailSend.saveDraft`. Not stored as an upload: the upload quota
(100 MB kept per user) does not apply.

Source: `backend/src/services/outgoingMail.js` l. 34-37, 162-186, 208-282, 336-448.

**Inline images of the quote** (new, not in the old backend, whose quote carried them as `data:` images the
browser uploaded again). A `forwardedAttachments` entry with `contentId` (1 to 250 characters, no space, `<`,
`>`, `"`, `\` or control character, never with `part: "rfc822"`; else `400 forwardedAttachments[i].contentId is invalid`)
is a picture the quoted original shows by `cid:` (`mailSend.getQuote` lists them). It is fetched like the other
parts and counts in the same 25 MB once fetched (it is not in the message's stored attachment list, so there is
no declared size and no `404 Attachment not found in message` for it). When its bytes are a PNG, JPEG, GIF or
WebP it is sent with `Content-Disposition: inline` and that `Content-ID`, in the `multipart/related` of the
HTML, so the recipient sees the image where the original showed it; anything else goes as a plain file. A
forward sends these and the original's files; a reply or a reply to all sends these only (the convention of
Gmail and Thunderbird: the files are not sent back to their sender). Works the same for the scheduled routes
(the Content-ID is stored with the part) and `mailSend.saveDraft`.

### Identity

The From is the account (`sender_name` or `name`, and `email_address`) unless `aliasId` names one of
its aliases: then the alias name, address, its `reply_to` as `Reply-To`, and its signature when the
alias has one (`NULL` inherits the account's). An account the user does not own is
`404 Account not found`. The user preference `plaintextEmail === true` sends text only, no HTML part.
Signature images (`/api/signature-images/<id>` in an `<img>`) are replaced by the image bytes as a
`data:` URI, which then becomes an inline `cid:` part, so recipients never load anything from this
server; an image the user no longer has is dropped from the HTML with a warning in the log.
New backend (not in the old one): the signature (stored or edited) goes through the signature
sanitizer, and the HTML body and `quotedBodyHtml` (send, scheduled send, draft) through the compose
sanitizer; signature images are then inlined the same way in all three (a signature kept in the text,
as a reopened draft has it). Limits per piece of HTML: at most 50 distinct images are looked up, and
the `data:` text added may not pass 8 MB, every occurrence counted; an occurrence past it is dropped
with a warning. After that, on the sanitizer's normalized output, an `<img>` keeps only an `https:`,
`data:image/` or `cid:` source (`//host` becomes `https://host`, anything else drops the image), and a
`style` attribute is removed when it holds a `url()` to anything else, `image-set()`, `image()`,
`cross-fade()`, `element()` or a CSS escape. The same image named several times (body, signature,
quote) is one `Content-ID` part. The parts go out as `multipart/related` with
`Content-Disposition: inline`. Last, an `<img>` whose `cid:` names no part of the outgoing message (an inline
image of the quote not sent, a reference the original itself left dangling) is removed, so the recipient never
sees a broken image; and an inline part of the quote that the HTML no longer shows (or every one of them, with
`plaintextEmail`) is not sent. The compose sanitizer keeps `cid:` sources in the body and the quote, never in a
signature.
Source: `outgoingMail.js` l. 287-329; `backend/src/services/signatureImages.js` l. 100-131.

### Building the message

- **Message-ID** `<32 hex chars@from-domain>`, new for every send (scheduled send fixes one at schedule
  time). **Date** set once, so the SMTP copy and the Sent copy carry the same one.
- `X-Mailer` set to the product id.
- Text part: the body as text, then `\n\n-- \n` and the signature as text when there is one, then
  `quotedBody`.
- HTML part (unless `plaintextEmail`): the body (sanitized compose HTML, or the text turned into
  `<p>` lines in a 14 px sans-serif div), the signature in
  `<div style="margin-top:16px;color:#555;font-size:13px">`, both wrapped in the `composeFont` div,
  then `quotedBodyHtml` (or `quotedBody` as HTML). Every `data:` image is turned into an inline `cid:`
  attachment.
- Attachments, in order: inline images, uploads, forwarded parts, forwarded messages
  (`Content-Disposition: attachment`, `.eml` named after the subject, cut to 80 characters). Inline images
  (the `data:` ones and those of the quote) sit in `multipart/related` with the HTML; the files are beside it
  in `multipart/mixed`. The Sent row's has-attachments does not count inline images.
- **Bcc** is a header of the message object: nodemailer leaves it out of what goes over SMTP but
  keeps it in the Sent copy (raw render). The SMTP envelope includes To, Cc and Bcc, one address per entry,
  and is set explicitly on the message (RCPT TO is the counted list, not a re-reading of the headers); a
  message that would go to more than 100 envelope recipients is refused with `Too many recipients (max 100)`.
  A forwarded `message/rfc822` part loses its `Bcc` and `Resent-Bcc` fields as a forwarded whole message does.
- Raw renders (Sent copy, drafts) use **CRLF** line ends: some IMAP servers store a bare-LF message as
  is and other clients then misread its headers.

Source: `outgoingMail.js` l. 455-530, 572-589; `routes/draft.js` l. 361-363.

### SMTP transport (feeds `packages/smtp`, issue #18)

- **Credentials**: OAuth accounts (Microsoft, Google) use XOAUTH2 (`auth_user`, else the address) with
  the access token of the TokenProvider (specs/api/accounts.md, "OAuth access tokens"), refreshed first
  when it expires within 5 minutes; never a password. Otherwise `smtp_auth_user` or else `auth_user`,
  and `smtp_auth_pass` or else `auth_pass` (each falls back on its own). A password or token that does
  not decrypt answers `502` with a message asking to reconnect or re-enter the password.
- **OAuth refresh at send time** (new backend): the token is asked for after the `SMTP_DISABLED` check
  and before the message is built. A refresh that fails for good answers `502 { error, code }` with
  `code` `oauth_reauth` (`The sign-in of this account has expired or was revoked. Please reconnect your
  account.`) or `oauth_app_config`; a scheduled send is then paused `needs_reauth`. A transient refresh
  failure is an unexpected error (`500`; a scheduled send retries). When the server rejects the token at
  AUTH (`EAUTH`, before MAIL FROM, not Microsoft's "SMTP AUTH disabled"), the token is refreshed once
  (`forceRefresh`) and the send tried once more, never a third time; nothing can have been delivered.
  The old backend did not retry and answered `500` for a failed refresh. The same applies to calendar
  invitations sent from an OAuth account.
- **Host check**: the SMTP host is resolved once and checked against the admin connection policy (private
  addresses refused unless allowed, a port other than 25, 465 or 587 refused unless non-standard ports are
  allowed). The connection goes to the addresses that were checked, with the host name as TLS servername,
  never to the name again: a DNS answer that changes after the check is not followed. A name that does
  not resolve answers `502`. Calendar invitations (iTIP) go through the same connector. Plain-text SMTP (`smtp_tls` not `SSL`/`STARTTLS`) is refused with
  `403 Plain-text SMTP is not allowed: admin must enable "Allow insecure TLS"` unless the policy
  allows insecure TLS. `secure` when `smtp_tls = 'SSL'` or port 465 (and not `none`); otherwise
  `requireTLS`, so a stripped STARTTLS never sends credentials in clear. A server without STARTTLS is used in
  plain text only with `allow_insecure_tls` and either the account's `imap_skip_tls_verify` or a server whose
  addresses are all on the instance's own network (core's `plainTextAllowed`, the same rule for IMAP and
  ManageSieve). An OAuth account always gets TLS and a checked certificate, whatever its row says.
  Certificate checks stay on unless both the policy allows insecure TLS and the account skips TLS
  verification.
- **EHLO name**: `SMTP_EHLO_NAME`, else the host name of `APP_URL` when it is a dotted name and not an
  IPv4 literal, else nodemailer's default. A loopback EHLO gets mail discarded by some providers.
- **Address failover**: each resolved address is tried in turn, attempt timeout 10 s (at most half of
  what is left of a **45 s** budget, at least 1 s), but only after a connection error (`command ===
  'CONN'`) **before MAIL FROM** was sent.
- **421 retry**: a refusal before MAIL FROM with code 421, or any 4xx at the greeting or EHLO/LHLO
  (code read from `responseCode` or from `response=NNN` in the message), is retried after 3 s, then
  8 s, each plus up to 1 s of jitter, as long as the wait plus one attempt still fits the 45 s budget.
  After MAIL FROM nothing is ever retried: the message may already be delivered.
- **Session deadline**, in three parts. Before the body, 60 s without a line ends the session. Up to the last byte
  of the message it has 3 min plus what the message needs at 40 KB/s, 14 min at most, whatever the server says
  meanwhile. Then the wait for the last answer has a time of its own, 10 min (RFC 5321, 4.5.3.2.6: a server may scan
  the message, or slow its senders down, before it accepts), plus what up to 8 MB still on the line need at 40 KB/s;
  1 min, plus the same, where something else waits for the send: an
  automatic reply, a rule's forward, a reaction, an invitation, a read receipt. Past any of them the connection is
  closed; after the body started the send is "may have been sent", never retried.
- **No answer, but a copy in Sent**: when a send ends as "may have been sent" on an account whose server files the
  Sent copy itself, Sent is searched for its Message-ID after 3, 10 and 20 s; found, the message is sent. On another
  account no copy can tell: ours is written only once the server accepted.
- **Stage tracking**: from the transaction log, each attempt records `mailFromSent` and `bodyStarted`
  (a 2xx or 3xx reply to DATA, matched to commands in order, PIPELINING included; any mismatch counts
  the body as started as soon as DATA was written). Scheduled send uses it to tell "certainly not
  sent" from "may have been sent".
- **Partial refusal**: a server that refuses some recipients at RCPT and takes the rest still counts
  as sent; the refused addresses come back in `rejected`.
- **Error wording** shown to the user (first match wins): SMTP AUTH disabled by Microsoft
  (`SmtpClientAuthentication is disabled`, code `smtp_auth_disabled`); connection errors
  (`Could not connect to the mail server. Check your SMTP settings.`); 535/534/530 or login wording
  (`Authentication failed. Check your email account credentials.`); too many connections
  (`The mail server has too many open connections from your network right now. Please try again in a minute.`);
  throttling or 4.2.x / 4.7.94 (`The mail server is rate limiting sends. Please try again shortly.`);
  550, 5.1.x, 5.3.x, reject, spam (`Message was rejected by the mail server.`); TLS
  (`Secure connection to the mail server failed. Check your TLS settings.`); anything else
  `Failed to send message. Please try again.`. The server's own text is never sent to the browser.

Source: `backend/src/services/smtpTransport.js` l. 7-49, 67-109, 115-290;
`outgoingMail.js` l. 96-124, 723-725; `backend/src/services/smtpRefusals.js` l. 1-17.

### After SMTP accepted the message

In this order, none of which can turn a delivered message into a failure:

1. **Delete the draft** it was written in (`draft: { uid, folder, accountId }` of the request), with
   the same checks as a draft save replacing its previous copy (see `mailSend.saveDraft`): single uid,
   a Drafts folder, a local row with a Message-ID, and the server copy's Message-ID must match before
   it is expunged. Done by the server, after delivery, so a held send whose delivery fails never takes
   the only copy with it. A refusal is logged, never an error.
2. **Learn recipients**: each To, Cc and Bcc address is upserted into the user's `Personal` address
   book (created if missing) by `(address_book_id, primary_email)`: `send_count + 1`, `last_sent`,
   `is_auto = false`, display name replaced only if the contact was automatic; then the touched address
   books get a new `sync_token` (CardDAV clients see the change). Never fails the send.
3. **Sent copy**. The Sent folder is the account's mapping, else its `\Sent` folder (a mapping to a
   non-selectable folder is ignored).
   - **Server saves it itself** (`serverAutoSavesSent`): every OAuth account, and a Gmail account
     (provider profile Google) whose SMTP host is `smtp.gmail.com` or `smtp.googlemail.com` and whose
     SMTP user is empty or equal to the IMAP user. Nothing is appended; the Sent folder is synced after
     3 s and 15 s, and the local row's metadata (Bcc included) is written once a SEARCH by Message-ID
     finds the copy (tries after 3, 10 and 20 s). Anything ambiguous appends: a missing Sent copy is
     worse than a duplicate.
   - **Otherwise** the raw message (with its Bcc header) is APPENDed to Sent **exactly once**, never
     retried (APPEND is not idempotent), bounded at 20 s. On success the local row is written at once
     (subject, from, to, cc, **bcc**, snippet of 200 chars, date, in-reply-to, references,
     has-attachments not counting inline images) and the folder synced after 1 s. On failure or timeout,
     `sentCopySaved: false` and the folder is synced after 8 s and 60 s in case the APPEND landed late.
4. The result: `{ ok: true }` plus `sentCopySaved: false` only when our APPEND failed, `rejected`
   only when some recipients were refused, and `sentFolder` and `messageId` when a Sent folder was
   resolved (the composer's "View" opens that message). If anything after SMTP throws, the answer is
   still `{ ok: true, sentCopySaved: false }` (plus `rejected`).

Source: `outgoingMail.js` l. 144-160, 549-570, 737-795, 811-971; `backend/src/services/draftCopies.js`
l. 77-130.

### Undo send (held sends)

With `undoSeconds > 0` (an integer; capped at **30**), the send is **held on the server**: everything
that can fail on the input (validation, identity, forwarded content, SMTP configuration) runs at once
and answers at once; only delivery waits. The frontend asks for 10 s, or 1 when the user turned undo
off (new: it was 0, and the window stayed open on a mail server that took minutes to accept the message). Closing the tab does not stop the send.

- A status `sending` carries `awaitingServer: true` while the mail server has the whole message and has not answered
  yet, which can take minutes. The web says so after 20 s, and after a minute that it may take a few minutes and that
  the window can be closed: the send goes on without it.
- A held send has an id (UUID) and a state: `pending` → `sending` → `sent` or `failed`, or `pending`
  → `cancelled`. It lives in process memory; its state is also mirrored (old backend: Redis, 1 h TTL)
  so that after a crash a status request can answer `lost` (was still pending: certainly not
  delivered, the client reopens the message) or `unknown` (was sending: may have gone out). The mirror
  records `sent` as soon as SMTP accepted, before the Sent copy, so a crash during the bookkeeping does
  not read as "may never have left". A status request on the live job still reads `sending` until the
  bookkeeping is over (`services/sendHold.js` l. 107-109): the front takes the first `sent` as final and
  reads `sentFolder`, `messageId`, `sentCopySaved` and `rejected` from its result. The new backend keeps
  held sends in memory only (no mirror).
- Cancel and send-now both check the same synchronous state: whichever reaches a pending job first
  wins, so a message is never both cancelled and sent, nor sent twice.
- **Graceful shutdown** (SIGTERM): every held send is delivered at once, and a send request arriving
  during shutdown is delivered without hold; the process waits up to 25 s, flushes once more after the
  HTTP server closed, and exits at 28 s at the latest (inside the 30 s compose stop grace period).
- Undo frees the idempotency key, so the reopened message can be sent again.
- The frontend (`frontend/src/utils/heldSend.js`) shows Undo for `min(10 s, remainingMs)`, polls
  `GET /api/mail/send/:id` from `undoMs + 1 s` every 2 s, then 5 s after a minute and 15 s after five, for up to 30 min
  past the window (new: 5 min, less than a send can take), and treats
  `sent`, `cancelled`, `failed`, `lost`, `unknown` as final. `failed` and `lost` reopen the message;
  `unknown` asks the user to check Sent.

Source: `routes/send.js` l. 21-35, 112-124, 221-238; `backend/src/services/sendHold.js` l. 1-142;
`backend/src/services/sendShutdown.js` l. 1-46.

### Idempotency of a send

The composer sends a stable `X-Idempotency-Key` header (cut to 128 chars) per logical send, scoped to
the user. A retry with a key whose send finished gets the cached answer (24 h). A held send's cached
answer is returned with a fresh `remainingMs` while its job is known to this process. When it is not
(another replica, or a process that stopped): once the job had started delivering (a `started` mark is
written under the key before SMTP; if that write still fails after three attempts, the job does not
start SMTP, frees the key and ends `failed` with the generic retry wording, so the client reopens the
message) the answer is
`409 { "error": "This message may already have been sent. Check the Sent folder before sending it again.", "code": "check_sent" }`
and nothing is sent; if it never started, the pending answer is replayed until 60 s past `sendAt` (a live
replica starts it at `sendAt`), then the send is taken as lost: the key is freed and the request sends anew. That release is a compare
and delete on the exact never-started answer: of two retries at the same time only one frees it and
sends, the other gets `409 This message is already being sent.` A concurrent request with the same key while delivery runs (an
in-flight marker, 32 min TTL, longer than the longest send, taken just before delivery) gets `409`. A failure before delivery frees
the key, and so does a definite refusal (a 4xx or 5xx reply, also to the end of the body). A failure that
may have delivered the message keeps it: the server took DATA and then the connection dropped or the wait
for the final reply timed out. The key then holds a "may have been sent" mark (24 h); an immediate send
answers `500` with the `check_sent` error above, a held send ends `failed` with it, and any retry with the
key gets `409 check_sent` and sends nothing. The user checks Sent; sending it again takes a new key. The new backend keeps the keys in Postgres (table `send_idempotency`, migration 0062): a
deploy or a restart between two retries of the native app replays the answer instead of sending again,
and two replicas share them (the reservation is one atomic statement). A held send delivered by a
stopping process (graceful stop) is replayed as its result. The held-send status stays in process memory
(decided in #52); the old backend's `503` when its Redis store was down cannot happen any more: a database
error before delivery is a `500`, and one after delivery is logged without changing the answer (that send
is then not replayed). After a crash a held send that was still pending reads `unknown`, not `lost`; a retry
sends it once it is 60 s past its time (above), and a marker left in flight by a crash lapses after 32 min.

The tries under one key are counted inside one API process (the in-flight marker, the rate limits and the memory budget of a send are per process): run one API process; with several, two tries of one message can reach two of them.

**What a failure says**: `code: "not_sent"` on a `500` of `mailSend.send` says that nothing went under this key, and that
the key is free. Only the delivery itself says it: the mail server refused the message, or was not reached. It is left
out, with the same sentence, when that is not known of the key: another try with it is on its way in this process, or it
was used before and lapsed (a server that stopped while it sent; such a key is remembered a week). A failure while the
message is prepared (a forwarded file not read, a transport not opened: `502`) never has it, nor has
`mailSend.createScheduled`, which delivers nothing. `check_sent` says that it may have gone. A 5xx without a code says
nothing of an earlier try. A held send says it by its status: `failed` is not sent, unless its code is `check_sent`.

**Same key, other content**: with the key the server keeps what the message said, as hashes under a key of the instance
(`content`, migration 0106; never the text). A request with a known key and another content gets
`409 { "error": "An earlier version of this message may already have been sent, without your latest changes. Check the Sent folder before sending it again.", "code": "send_changed" }`
and nothing is sent, whether the first one is held, in flight, sent or perhaps sent. After an undo, a refusal or a held
send lost before it left, the key is free and the corrected message goes.

- Content is what the app sent: the sender, the addresses of each list, the subject, the words of the text with its bold,
  italics, struck-through text, list items, links and pictures, whether there is a quote, `inReplyTo`, `editedSignature`,
  `priority`, `readReceipt`, the files and the forwarded parts. An HTML text and the plain text it was written from are
  the same.
- A picture of the text counts by its place and its bytes, whether it is written `data:`, `cid:` or `upload:`. One whose
  bytes the server does not have (another address, a `cid:` it never read) is taken for the same, and so is one past the
  first 1000.
- A file counts by its name and its bytes, not by its upload id: one uploaded again is the same, one freed with the
  message is known by its hash.
- A retry of the same message must never get `send_changed`, so what may differ between two tries is left out, and a
  change to that alone is answered as a retry: the order, letter case and display names of the addresses, spaces that grow
  or shrink and line breaks (a space put in a word, taken out or moved is a change), other formatting, the words and
  pictures of the quote, `references`, file types, `composeFont`, `draft`, `undoSeconds`.
- A `pgp` message has no content kept (its bytes change at each encryption): it is always answered as a retry, as is a key
  kept by a version of the server that hashed in another way.

Source: `routes/send.js` l. 43-67, 85-110, 127-139.

### PGP field

`/api/mail/send` takes `pgp: { encrypted: "-----BEGIN PGP MESSAGE-----..." }` or `pgp: { signed: { content, signature } }`,
made by the browser (OpenPGP.js; keys: `specs/api/pgp.md`). The body, quoted text, signature and files are emptied
because they are inside: the encrypted ciphertext of the whole MIME entity (RFC 3156 section 4, rendered as
`multipart/encrypted`), or the MIME entity (`content`, base64, exactly the bytes that were signed) with its armored
detached `signature` (section 5, rendered as `multipart/signed; micalg=pgp-sha256`, the entity written byte for
byte so the signature holds). The outer headers are the message's own (`From`, `To`, `Cc`, `Subject`, threading);
Bcc is never a header of a PGP message, only the SMTP envelope. `attachments`, `forwardedAttachments`,
`forwardedMessages` and `uploadedAttachments` next to a `pgp` field are refused (`400 An encrypted message carries
its attachments inside the encryption`): nothing is sent in the clear beside the ciphertext. A malformed value is
`400 pgp.encrypted must be an armored OpenPGP message` (`pgp.signed must be a MIME entity and its armored
signature`), at most 35 MB of armor.

`/api/mail/draft` takes `pgp: { encrypted }` (see [Encrypted drafts](#encrypted-drafts)).
`/api/mail/scheduled` (POST and PUT) still refuses a non-null `pgp` with
`400 { "error": "Encrypted messages are not supported yet" }`: ignoring it would store a message with an empty body,
and storing the content would defeat the encryption. The Sent copy is the message as sent (without Bcc).
Source: `outgoingMail.js` l. 41-73, 602-633; `frontend/src/utils/pgpSend.js`; new in the signed variant.

Secure (password-protected) messages are removed: the frontend's protected send calls
`/api/secure-messages` first, which fails, so it never reaches `/api/mail/send`.
Source: `frontend/src/utils/secureSend.js` l. 93-128.

### Autocrypt

A send and a scheduled send (not a reaction, not a draft) carry an `Autocrypt:` header (Autocrypt Level 1)
when the user has a usable key for the From address (account or alias), so correspondents' mail programs
learn it. The header is on the message as sent and as filed in Sent, in the outer headers of an OpenPGP
message.

- The key: one of the user's own keys (`pgp_keys`) whose user IDs hold exactly that address, never a stale
  one, a key the user imported before one Plimail generated, then the newest (as the web app chooses it).
- `keydata`: the public key only, cut down to the primary key with its own direct-key signatures, the user ID
  of the From address with its self-certifications, and the current encryption subkey with its binding
  signatures. Other user IDs, third-party certifications and other subkeys stay out. A revoked or expired
  key, one without a valid user ID for the address or nothing to encrypt to gives no header. The bytes are
  read back and refused if any secret key packet is in them.
- Left out above 12 KiB of keydata, when the user turned automatic keys off (`preferences.pgpAutoKeys:
  false`), and for an address that cannot go in the header as is.
- `prefer-encrypt=mutual` only with `preferences.pgpAutoEncrypt: true`; Level 1's default is no preference.
- Folded: `addr=...; [prefer-encrypt=mutual;]`, then `keydata=` and the base64 over lines of 76 characters,
  each continuation starting with a space (at most 78 characters a line). Read back by
  `packages/mime/src/pgp/autocrypt.ts`.
- Never fails a send: preferences that cannot be read, a key lookup that throws or a key that cannot be read
  leave the header out and log a warning; the message still goes.

Source: backend/src/services/autocrypt.js:1-170, backend/src/services/outgoingMail.js:25-27,326.

### WebSocket events emitted here

- `{ "type": "drafts_changed", "accountId": string }` to the user, after a draft save or delete
  (also the delete of a sent draft), plus a folder count refresh of that Drafts folder.
- `{ "type": "scheduled_changed", "id": string, "status": string }` to the user, after every change
  to a scheduled message (`status` is the new status, or `deleted`). Nothing of the message content.
- The Sent folder sync after a send produces the usual sync events (see the WebSocket spec).

Source: `draftCopies.js` l. 39-50; `routes/scheduled.js` l. 87-94; `routes/draft.js` l. 480.

### Sending switched off (`SMTP_DISABLED`)

New in this backend (the old one has no such switch); asked for the shadow run,
which serves real accounts read-only: no message may leave. `SMTP_DISABLED` set to anything but empty,
`0` or `false` switches every outgoing path off. It is read at each use, and fails closed.

- **One point of control**: `packages/smtp/src/guard.ts` is the only code that makes a nodemailer
  transport. A transport that would connect to a server is refused there (`SmtpDisabledError`) before
  nodemailer is called; the in-memory renderer (raw copies for Sent and Drafts) stays allowed.
  `sendWithRetry` checks first, before an injected transport too. A test
  (`packages/smtp/src/guard.arch.test.ts`) fails on any other `createTransport` or runtime `nodemailer`
  import in the repository (`lab/` aside: its own tests, run against the lab only).
- **Answer**: the routes that send refuse before any lookup, lock or write:
  `503 { "error": "Sending mail is turned off on this server (SMTP_DISABLED).", "code": "smtp_disabled" }`.
  `503` because the server, not the request, is the problem; `409` already means a lost hold or a state
  change on the scheduled routes. Refused here: `mailSend.send`, `mailSend.sendReaction`,
  `mailSend.sendHeldNow`, `mailSend.answerReadReceipt` with `action: "send"` (`ignore` still works),
  `mailSend.createScheduled`, `mailSend.sendScheduledNow`, `mailSend.resumeScheduled`,
  `mailSend.sendScheduledAnyway`; and elsewhere `calendar.replyInvitation` for an invitation known
  only from mail, `auth.forgotPassword` (before the address is looked up: it says nothing about
  accounts), `auth.sendEmailOtp`, `admin.testSystemEmail`. Drafts, edits of scheduled messages,
  cancel and the other routes work as usual.
- **Where sending is a side effect** the write stands and the failure is reported as for any
  failed send: a calendar write mailing iTIP (REQUEST, CANCEL, REPLY) answers `inviteError` with
  `inviteErrorCode: "smtp_disabled"`; `admin.createInvite` creates the invite and answers
  `emailSent: false` with `emailError` set; a sign-in that would mail a code falls back to enrollment
  as when the system email fails.
- **Anything that still reaches the transport** (a held send whose window ends, a route added later):
  the SMTP account connector answers `503` with the same body, and a delivery error carries
  `code: "smtp_disabled"` (`503` on send and reaction, `failed` with that code in a held send status).
- **Scheduled sender**: holds still. It claims nothing and recovers nothing (recovery can end in
  `uncertain`), so no row is sent, failed, paused or marked uncertain because of the switch; rows due
  meanwhile wait in `scheduled` and go when the switch is off again (the usual 6 h `overdue` rule then
  applies). A claim that meets the switch anyway is put back as it was (`scheduled`, same due time,
  attempt not counted). Lapsed edit holds are still released and old rows still purged.

### Rule forwards (`apps/api/src/send/ruleForwarder.ts`)

The `forward` action of an inbox rule (V1.1, engine side in `packages/imap/src/rules`). The engine decides
when, and keeps the (rule, message) ledger in `inbox_rule_forwards`; this side is the callback
`RuleForwarder({ accountId, ruleId, messageRowId, recipient }) => 'sent' | 'loop'`, passed to
`createMailEngine({ ruleForwarder })`. It throws whenever nothing left, so the engine releases its reservation.

- **Order**: `SMTP_DISABLED` first (throws `smtp_disabled`, nothing loaded or fetched), then the recipient
  (one plain address, no spaces, brackets, commas or line breaks), the account (owner read from
  `email_accounts`; unknown: throws), the message row of that account (missing: throws), the whole message
  from the server (`fetchRaw`, which checks UIDVALIDITY and Message-ID; gone: throws), the loop check, then SMTP.
- **A forward, not a redirect**: a new message from the account (`sender_name` or `name`, then the address),
  no Reply-To, no Resent-* headers, `X-Mailer: Plimail`. Subject `Fwd: <subject>` (no second prefix). The body
  starts with `---------- Forwarded message ----------` and the original From, Date (UTC), Subject, To and
  Cc, in text and HTML (values escaped), followed by the original text and HTML. The HTML is sanitized again
  as a stored body and the sender's dark-scheme CSS is left out. Original headers are not copied.
- **Attachments**: every attachment part and `text/calendar` part, fetched part by part, 25 MB together
  (checked before any fetch). An inline image the HTML shows by `cid:` stays inline with its cid. A part that
  cannot be fetched stops the forward: a copy missing a file is a silent loss.
- **Loop**: header `X-Plimail-Loop`, a comma-separated list of 16-hex tokens. The token of a mailbox is
  `HMAC-SHA256(address lower-cased)` under the key derived from `ENCRYPTION_KEY` with purpose
  `rule-forward-loop`, cut to 16 hex (same as the old backend), per mailbox, not per rule. A message that
  already carries the mailbox's token returns `'loop'` and sends nothing. A forward carries the newest nine
  received well-formed tokens and its own (at most 10), so tokens a sender adds cannot stop a forward and a
  loop through up to ten mailboxes is caught.
- **Machine mail and cap**: a forward carries `Auto-Submitted: auto-forwarded` (RFC 3834). A message that
  has `Auto-Submitted` other than `no`, or `Precedence: bulk`, `list` or `junk`, is not forwarded: `'automated'`,
  nothing sent. Each rule sends at most 30 forwards per hour (sliding window, in memory, per process: a
  restart resets it); past that the answer is `'capped'` and a
  warning is logged. A forward that fails does not use a slot. After either answer the engine leaves the message
  in the inbox, whatever else the rule does with it (move, archive, delete), and tells the user
  (`rule_failed`); running the rules again tries it again. Only `'loop'` counts as done.
- **Transport**: the account's SMTP connector (admin policy, retry, failover, `guard.ts`); a refused
  recipient at RCPT throws. Logs carry the rule and message ids only, never the recipient or error text.

Source: `backend/src/services/ruleForwarder.js` l. 1-190 (loop and content), l. 190-330 (reservation and send,
which stay on the engine side here).

---

## mailSend.send

`POST /api/mail/send`, session required. Sends a message now, or holds it for the undo window.

**Body**: the send input above, plus:

- `undoSeconds`: integer; `> 0` holds the send for `min(undoSeconds, 30)` seconds; anything else sends
  at once.
- `draft`: `{ uid, folder, accountId }`, the saved draft to delete once delivered (optional).

**Header**: `X-Idempotency-Key` (optional, the frontend always sends one; declared in the contract as `SendHeaders`, so openapi.json lists it as a header parameter). Scheduled sends (`mailSend.createScheduled`) do not read it.

**200** (sent at once): `{ "ok": true, "sentCopySaved"?: false, "rejected"?: string[], "sentFolder"?: string, "messageId"?: string }`.
The frontend reads `sentFolder`, `messageId`, `sentCopySaved === false` and `rejected`.

**202** (held): `{ "ok": true, "pending": true, "pendingId": uuid, "sendAt": ISO date, "remainingMs": number }`.
The frontend reads `pending`, `pendingId` and `remainingMs`. A retry with the same idempotency key
answers this same body with **200** and the current `remainingMs`.

**Errors**:

- `400` input errors (see the send input), `accountId and to required` checked first, before the
  idempotency lookup.
- `403` plain-text SMTP refused by policy; `502` credential that does not decrypt; `502 { error, code }`
  OAuth sign-in to renew (`oauth_reauth`, `oauth_app_config`).
- `404 Account not found`, `404 Forwarded message not found`, `404 Attachment not found in message`.
- `409 This message is already being sent.` (same key in flight).
- `429 { error: "Too many large messages are being sent at the same time. Try again in a minute.", code:
  "rate_limited" }` when the user's messages being sent or held for undo pass a third of what the process
  keeps for them (an eighth of its memory, 128 to 300 MB): 100 MB with 3 GB or more.
- `429 { error: "Too many messages sent in a short time. Try again in a minute.", code: "rate_limited" }`
  with `Retry-After` (seconds): more than **30 sends a minute** per user, held sends and idempotent retries
  included, counted after `accountId and to required` and before the other input checks. In memory, per process. New: the old
  backend had no limit on this route.
- `500 { error, code? }` SMTP failure, with the user-facing wording of the SMTP transport section;
  `code: "smtp_auth_disabled"` for Microsoft's SMTP AUTH refusal. Also any unexpected error.
- `502` a forwarded part or message that could not be fetched.
- `503 { error, code: "smtp_disabled" }` while sending is switched off (see "Sending switched off"), checked first.

**Side effects**: SMTP delivery; draft deletion; contact learning; Sent APPEND or sync; local Sent
row; `drafts_changed` when a draft was deleted.

**Sharp edges**:

- The frontend deletes the draft itself after a 200 (non-held send) too, so the draft delete is tried
  twice; the second one fails quietly or answers 409. Harmless, keep it.
- The send does not check that `accountId` is a UUID; a non-UUID must answer 404, not 500.
- An unknown `aliasId` falls back to the account identity silently (scheduled send refuses it).
- Old backend uses Redis for idempotency and held-send status; the new backend keeps them in memory
  (decided in #52): a crash loses `lost` and answers `unknown`.

Source: `backend/src/routes/send.js` l. 28-140; `backend/src/services/outgoingMail.js` l. 213-282,
287-448, 690-718, 811-971; `frontend/src/components/ComposeModal.jsx` l. 1247-1300, 1376-1520.

## mailSend.sendReaction

`POST /api/mail/send/reaction`, session required. Sends an emoji reaction (RFC 9078 plus Gmail's
JSON part) to a message, at once, no undo.

**Body**: `{ "messageId": uuid, "emoji": string }` (a single emoji sequence).

Everything but the emoji comes from the target message: its account sends it (or the alias the
message was addressed to), to everyone it went to as a reply-all does, minus the user's own addresses,
subject `Re: ...`, `In-Reply-To` and `References` of its thread, no signature. The MIME is
`multipart/alternative`: `text/plain` with `Content-Disposition: reaction` holding only the emoji,
`text/vnd.google.email-reaction+json` `{"version":1,"emoji":...}`, and an HTML sentence
"<name> reacted <emoji> to your message". Sent copy as for any send; the Sent row records the reaction.

**200**: the send result plus `"emoji"`.

**Errors**:

- `400 messageId required`; `400 { error: "emoji must be a single emoji", code: "invalid_emoji" }`.
- `404 Message not found` (not the user's, or deleted).
- `422 { error: "This message cannot be reacted to", code }` with `code` one of `draft`,
  `no_message_id`, `is_reaction`, `mailing_list`, `too_many_recipients`, `not_a_recipient`.
- `409 { error: "Already reacted with this emoji", code: "already_reacted" }`; the same reaction in
  flight (60 s lock) is `409 { error: "This reaction is already being sent.", code: "already_reacted" }`
  (old `send.js` l. 192).
- `503 { error, code: "smtp_disabled" }` while sending is switched off (see "Sending switched off"), checked first.
- `422 { error: "Too many reactions", code: "too_many_reactions" }` (20 distinct emojis per message).
- `422 { error: "Nobody to send the reaction to", code: "no_recipients" }`.
- `500` SMTP failure as for send; `403`/`502` transport errors as for send. The 60 s lock lives in
  process memory (the old backend's `503` when Redis was down cannot happen).

Source: `backend/src/routes/send.js` l. 142-219; `outgoingMail.js` l. 635-674, 707-714;
`backend/src/services/reactions.js` l. 13, 135-170.

## mailSend.sendStatus

`GET /api/mail/send/:id`, session required. Where a held send stands.

**Params**: `id` UUID, else `400 Invalid id`.

**200**: `{ "status": "pending" | "sending" | "cancelled" | "lost" | "unknown" }`,
`{ "status": "sent", "result": <send result> }` or
`{ "status": "failed", "error": string, "code"?: "smtp_auth_disabled" }`.
An id of another user, or one never seen or expired (1 h), is `unknown`, never 404.

Source: `backend/src/routes/send.js` l. 221-226; `backend/src/services/sendHold.js` l. 106-123.

## mailSend.cancelSend

`POST /api/mail/send/:id/cancel`, session required. Undo: cancels a held send that has not started.

**200**: `{ "cancelled": true }`, or `{ "cancelled": false, ...status }` (the sendStatus body) when it
had already started, finished or is unknown. The frontend reads `cancelled` and `status`.

**Errors**: `400 Invalid id`.
**Side effects**: frees the idempotency key.

Source: `backend/src/routes/send.js` l. 228-232; `sendHold.js` l. 79-92.

## mailSend.sendHeldNow

`POST /api/mail/send/:id/now`, session required. Skips what is left of the undo window.

**200**: `{ "started": true, "status": "sending" }`, or `{ "started": false, ...status }` when it was
not pending any more (an Undo that won the race answers `status: "cancelled"`).

**Errors**: `400 Invalid id`; `503 { error, code: "smtp_disabled" }` while sending is switched off (see "Sending switched off").

Source: `backend/src/routes/send.js` l. 234-238; `sendHold.js` l. 94-104.

## mailSend.getReadReceipt

`GET /api/mail/messages/:id/receipt`, session required. Whether the open message asks for a read
receipt (RFC 8098) and may be answered.

**Params**: `id` UUID, else `400 Invalid message id`.

The user's preference `readReceiptReply` (`ask` default, `always`, `never`) is read first: with
`never` the answer is `{ status: "none", mode: "never" }` and the mail server is not asked. Otherwise
headers and flags are fetched from IMAP (never from the client):

- `none`: no `Disposition-Notification-To`.
- `done`: the message has the keyword `$MDNSent` (answered or declined, here or in another client).
- `blocked`: Junk, Spam, Drafts or Sent folder, `X-Spam-Flag`/`X-Spam-Status: yes`, a list or bulk
  message (`List-Id`, `List-Post`, `List-Unsubscribe`, `Precedence: list|bulk|junk`, or `is_bulk`), or
  an automatic message (`multipart/report`, `Auto-Submitted` not `no`).
- `confirm` with `reason: "multiple_addresses"` or `"return_path_mismatch"` (the request address is
  not the `Return-Path`; a missing `Return-Path` is not compared, an empty one is a mismatch).
- `ok`.

**200**: `{ "status", "mode", "reason"?, "address"? }`, `address` only for `ok` and `confirm`.

**Errors**: `404 Message not found` / `404 Account not found`;
`409 This message changed on the mail server. Refresh the folder and try again.` (the uid now holds a
message whose Message-ID differs from the row, or no headers);
`502 Could not read this message from the mail server.`;
`500 Failed to look up the read receipt request`.

Source: `backend/src/routes/readReceipts.js` l. 29-79; `backend/src/services/readReceipts.js` l. 21-80.

## mailSend.answerReadReceipt

`POST /api/mail/messages/:id/receipt`, session required. Sends or declines the receipt.

**Body**: `{ "action": "send" | "ignore", "confirm"?: true }`.

Same state check as `getReadReceipt`. The keyword `$MDNSent` is stored on the message **first**; if
that fails nothing is sent. Then, for `send`, an MDN is built (`multipart/report;
report-type=disposition-notification`, a human text part and a `message/disposition-notification` with
`Reporting-UA`, `Final-Recipient`, `Original-Message-ID`,
`Disposition: manual-action/MDN-sent-manually; displayed`, subject `Read: <subject>`) and sent from
the account address with the account's SMTP transport. If that send fails, `$MDNSent` is removed again
(best effort). Not copied to Sent.

**200**: `{ "status": "done" }` (already answered), `{ "status": "ignored" }` or `{ "status": "sent" }`.

**Errors**:

- `400 Invalid message id`, `400 action must be send or ignore`.
- `409 A read receipt for this message is already being handled.` (in-flight lock per user and
  message, in memory).
- `409 { error: "This message cannot be answered with a read receipt.", status: "none" | "blocked" }`.
- `409 { error: "This request needs your confirmation.", status: "confirm", reason }` for `send`
  without `confirm: true` on a `confirm` request.
- `502 Could not record the answer on the mail server, so nothing was sent.`; transport errors with
  their status; `500 Could not send the read receipt.`; plus the lookup errors of `getReadReceipt`.
- `503 { error, code: "smtp_disabled" }` while sending is switched off (see "Sending switched off") for `action: "send"`, before the lock and the `$MDNSent` flag.

Source: `backend/src/routes/readReceipts.js` l. 81-135; `backend/src/services/readReceipts.js` l. 84-160.

## mailSend.replyDraftIndicators

`POST /api/mail/reply-drafts/indicators`, session required. For Inbox rows, whether a reply draft
exists in a Drafts folder (the list shows a marker).

**Body**: `{ "ids": uuid[] (0 to 100), "accountId"?: uuid, "threaded"?: boolean | "true" }`. An empty
list answers `{ "indicators": {} }`; one id that is not a UUID string refuses the whole list. A falsy
`accountId` means every account.

Only rows in `INBOX`, not deleted, of enabled accounts of the user (and of `accountId` when given)
count. With `threaded`, every Inbox message of the same conversation (`thread_key`) counts, within
the account or the unified-inbox accounts. A draft matches when its `In-Reply-To` or `References`
names a message reachable in the reply chain. Read from the local cache only (Drafts rows), never
from IMAP. A conversation over 10 000 messages answers `{ unknown: true }`.

**200**: `{ "indicators": { [id]: { "exists": boolean, "accountId"?: uuid } | { "unknown": true } } }`;
ids that are not Inbox rows of the user are left out.

**Errors**: `400 At most 100 message IDs required`; `400` invalid account id (answered with the
generic message `Could not check reply drafts`); `503 Could not check reply drafts`.

Source: `backend/src/routes/draft.js` l. 54-190; `backend/src/services/replyDraftLookup.js`.

## mailSend.getQuote

`GET /api/mail/messages/:id/quote`, session required. New (not in the old backend). The original of a reply
or a forward as the composer quotes it: its HTML with the `cid:` references kept, and the inline images they
name, which the send then fetches from the mail server with their own Content-ID (`forwardedAttachments` with
`contentId`, see "Inline images of the quote"), instead of the browser uploading them again.

The stored body cannot serve it (its inline images are `data:` URIs, made for the reading pane): the raw source
is read again from the mail server (`BODY.PEEK[]`: the message is not marked read), one at a time per user like
a forwarded whole message, then parsed and run through the received-mail sanitizer, dark-scheme CSS removed.
Remote images keep their original address: nothing is loaded for the quote, the recipient's mail program
decides (the compose sanitizer later keeps `https:` sources only, as for the body).

**200**: `{ "html": string | null, "inline": [{ "part", "contentId", "type", "size" }] }`. `html` is null for a
message without an HTML part (the composer then quotes the text). `inline`: each PNG, JPEG, GIF or WebP part
whose Content-ID (as written, without angle brackets) the HTML names by `cid:` (compared without case, URL
encoding removed), once per Content-ID, in the message's order; `size` is the decoded size.
**400** `Invalid message ID`. **404** `Message not found` (not a message of the user). **502** `Could not fetch the message`.

## mailSend.getReplyDraft

`GET /api/mail/messages/:id/reply-draft`, session required. Finds the reply draft of an Inbox
message on the mail server (IMAP SEARCH by `In-Reply-To` and `References` in the Drafts folders) and,
with `open=true`, returns its body to reopen it in the composer.

**Query**: `accountId`? uuid, `threaded`? `"true"`, `open`? `"true"`.

**200**: `{ "draft": null }`, `{ "draft": <message row> }` without `open`, or
`{ "draft": <message row>, "body": { "html": string | null, "text": string | null, "attachments": [...] } }` with
`open=true`. `attachments` lists the draft's files as the message body route does (`part`, `filename`,
`type`, `size`): compose forwards them from these parts (`utils/openSavedDraft.js`). With `open=true`
the body also carries `priority` (`high`, `normal` or `low`, from `X-Priority` 1-2 / 4-5, else
`Importance`) and `readReceipt` (the draft has a `Disposition-Notification-To`), read from the draft's
headers on the mail server, so the composer reopens it as saved; both are absent when the headers could
not be read (the draft still opens). New in the new backend: the old one lost them. The row is a stored `messages` row (snake_case): the frontend reads `id`, `account_id`,
`folder`, `uid`, `uid_validity`, `message_id`, `subject`, `from_email`, `to_addresses`,
`cc_addresses`, `bcc_addresses`, `in_reply_to`, `thread_references`, `thread_id`, `has_attachments`,
`attachments_complete`. The body HTML is sanitized keeping the draft signature marker, and remote
images go through the image proxy.

Before answering an `open`, the server re-reads the draft by uid: if its folder, uid, Message-ID or
UIDVALIDITY changed, or it no longer replies to the chain, `409 This reply draft changed on the mail server. Try again.`.

**Errors**: `400 Invalid message ID`; `400 Could not check reply drafts` for an `accountId` that is not
a UUID; `404 Message not found` (not an Inbox row of the user);
`409` as above; `503 Could not check reply drafts` for every other failure (including a too large
conversation, more than 1000 ids or 500 drafts).

**Sharp edges**: IMAP lookups are bounded (one per account at a time, 30 s wait, at most 100 distinct
lookups queued; same lookup shared). Needs an engine call to search Drafts by header, not in
`MailEngine` today.

Source: `backend/src/routes/draft.js` l. 192-237; `backend/src/services/imapManager.js` l. 6359-6440;
`frontend/src/utils/openReplyDraft.js` l. 13-90; `frontend/src/utils/openSavedDraft.js`.

## mailSend.saveDraft

`POST /api/mail/draft`, session required. Saves (autosave or explicit) the composer content as a
draft on IMAP, replacing the previous copy.

**Body**:

- `accountId` (required, `400 accountId required`), `aliasId`?, `to`?, `cc`?, `bcc`? (string or
  string arrays, empty entries dropped), `subject`?, `body`?, `bodyIsHtml`?, `quotedBody`?,
  `quotedBodyHtml`?, `editedSignature`?, `inReplyTo`? (one `<id>`), `references`? (`<id>` list, at
  most 8192 chars; else `400 Invalid reply header`).
- `existingUid`, `existingFolder`, `existingAccountId`: the previous copy to replace.
- `attachments`? `{ filename, contentBase64, contentType? }[]`: at most 5, 15 MB decoded in total,
  filename at most 200 chars without `/`, `\` or control characters. Errors:
  `attachments: 5 files max`, `Invalid attachment`, `Invalid attachment filename`,
  `Invalid attachment content`, `Attachments are too large (15 MB max)`. The web sends small files
  this way with each save, and names the larger ones by id (`uploadedAttachments`).
- `priority`? and `readReceipt`?, as on a send: written to the saved copy (`X-Priority`,
  `Disposition-Notification-To`) so reopening it restores them. The old backend dropped them.
- `includeIdentity`? `true`: the answer carries the new Message-ID.
- `fromScheduled`? `{ id, editToken }`: "Unschedule": the scheduled message being edited is deleted
  once the draft is stored (only while that edit hold is still the caller's).
- `pgp`? `{ encrypted }`, and `existingEncrypted`? `true`: see [Encrypted drafts](#encrypted-drafts). `signed` is
  refused (see "PGP field").

**Behaviour**:

1. The account must be the user's (`404 Account not found`); the Drafts folder is the mapping, else
   the `\Drafts` folder (`422 No Drafts folder found for this account`).
2. The previous copy is pinned down **before** appending: `existingUid` must be a single positive
   integer (never a range: `1:*` would expunge the folder), `existingFolder` a Drafts folder of the
   holder account (`existingAccountId`, which may differ when From was switched, must be the user's),
   and a local row with a Message-ID must exist. Anything else: the old copy is left, with an error in
   the log.
3. The new draft is built like a send (new Message-ID, CRLF, signature in a
   `<div data-plimail-signature="1" style="margin-top:16px;color:#555;font-size:13px">` block, an empty
   block when the signature was turned off, so reopening does not add it twice) and **APPENDed first**
   with flags `\Draft \Seen`.
4. If the server does not return the uid (no UIDPLUS), it is found by SEARCH on the new Message-ID.
5. A local Drafts row is written at once (body kept unless the draft has files).
6. Only then the old copy is expunged, after checking the server copy still has the expected
   Message-ID (otherwise kept and logged), and its row deleted.
7. `fromScheduled`: delete the scheduled row if `status = 'editing'` and the edit token matches;
   `scheduled_changed { status: "deleted" }`.

**200**: `{ "uid": number | null, "folder": string, "messageId"?: string, "scheduledRemoved"?: boolean }`.
`messageId` only with `includeIdentity: true`; `scheduledRemoved` only with `fromScheduled`. The
composer keeps `{ uid, folder, accountId }` as the pointer to replace next time.

**Errors**: as above; `500 { error }` with the error message for IMAP failures. New: at most 60 saves per
minute per user (in memory, per process), checked first:
`429 { "error": "Too many draft saves in a short time. Try again in a minute.", "code": "rate_limited" }`
with `Retry-After` (seconds). A forwarded whole message (`part: "rfc822"`) is fetched as on a send
(see "Forward as attachment" above).

**Side effects**: IMAP APPEND and expunge; `messages` row upsert and delete; `drafts_changed`.

Source: `backend/src/routes/draft.js` l. 25-52, 239-493; `backend/src/services/draftCopies.js`
l. 52-107; `frontend/src/components/ComposeModal.jsx` l. 2120-2210.

### Encrypted drafts

New backend only. A message to be encrypted is never saved in the clear. The web saves it encrypted to the user's own
public key, or not at all when they have none.

- **Save.** `pgp: { encrypted }` with `to`, `cc`, `subject` and the reply headers, which a sent message shows too.
  `body`, `quotedBody`, `quotedBodyHtml`, `editedSignature`, files and `bcc` beside it are `400 An encrypted draft
  carries its content inside the encryption`. The copy in Drafts is `multipart/encrypted` (RFC 3156). Its row has no
  body and the snippet of every encrypted message, so `mail.getBody` says `pgp: "encrypted"`.
- **Inside**, a MIME entity: the text and the HTML of the draft, for any OpenPGP mail program, and a part
  `plimail-draft.json` (`application/json`), what the web's composer goes on from (`apps/web/src/pgp/draft.ts`).
- **A client that cannot read it never takes it away.** `409 { "code": "draft_encrypted" }`, with nothing stored or
  deleted, answers a save that names it as `existingUid` without `existingEncrypted: true`, and `mailSend.deleteDraft`
  without `encrypted=1`. A send whose `draft` names it without `encrypted: true` goes out, and the draft stays.
  `mailSend.getReplyDraft` answers `draft: null` for it. Deleting it from the message list is a move, as for any mail.
- **What a client that cannot read it does.** `pgp: "encrypted"` on a message of Drafts: it opens no composer, and says
  « Ce brouillon est chiffré. Ouvrez-le dans Plimail sur le web, avec votre clé. ». In a list, the snippet
  `-----BEGIN PGP MESSAGE-----` is shown as « Brouillon chiffré ».

## mailSend.deleteDraft

`DELETE /api/mail/draft/:uid?accountId=&folder=`, session required. Discards a draft.

**Params/query**: `uid` positive integer (`400 Invalid uid`, checked first); `accountId` and `folder` required
(`400 accountId and folder required`).

The folder must be a Drafts folder of the account (mapping, any Drafts path, or `\Drafts`):
`400 Folder is not a Drafts folder`. When a local row exists, the server copy must still be that row's
message (Message-ID, date, from, subject) or nothing is deleted: the stale row is dropped, the folder
re-synced, `drafts_changed` sent and `409 This draft changed on the server and was not deleted. Refresh and try again.`.
A uid with no row is deleted unchecked (the composer has it from its own save).

**200**: `{ "ok": true }`.
**Errors**: `404 Account not found`; `500 { error }`.

Source: `backend/src/routes/draft.js` l. 495-535.

## mailSend.createScheduled

`POST /api/mail/scheduled`, session required. Schedules a message.

**Body**: the send input, plus `sendAt` (ISO string or epoch ms), `timeZone`? (IANA, display only,
anything invalid stored as `null`), `clientKey` (UUID, required: `400 clientKey must be a UUID`),
`compose`? (an object the composer gets back on edit, stored as is), `draft`? `{ uid, folder, accountId }`.

**Checks**: `accountId and to required`; `sendAt` at least **1 minute** ahead
(`400 { error: "The scheduled time must be at least a minute from now.", code: "too_soon", serverNow }`)
and at most **366 days** (`code: "too_far"`), a date (`400 sendAt must be a date and time`);
`accountId`/`aliasId` UUIDs; account owned and enabled (`404 Account not found`), alias owned
(`404 Alias not found`); forwarded content fetched **now** and stored; the JSON payload (text, inline
images) at most **10 MB** (`413 { code: "payload_too_large" }`); per user at most **100** pending
(`422 { code: "too_many" }`) and **250 MB** stored (`422 { code: "too_much_storage" }`), checked under
a lock on the user row; at most **30 creates a minute** (`429 { code: "rate_limited" }`).

**Storage** (`scheduled_messages`, `scheduled_message_attachments`): payload, summary and attachments
encrypted with the instance key (purpose `scheduled-send`, bound to id, user and version), attachments
cut into 1 MB chunks each with filename, type, kind, size and SHA-256. The Message-ID is fixed now and
reused on every attempt. The signature and the plain-text choice are fixed now; the From identity is
read at send time.

**201**: `{ "id": uuid, "sendAt": ISO, "status": "scheduled" }`.
**200**: the same shape for a retried create with a known `clientKey` (not rate counted). With another content (as for
[a send](#idempotency-of-a-send)) or another `sendAt`, to the minute: `409 { code: "send_changed" }`. When the first one
was deleted (`cancelled`, purged or not) or refused (`failed`), the key is free: this one is scheduled anew (`201`), the
same or not, and the first stays in the list as it was. So a `200` never has either status. On that 409 an app says that
an earlier version is already scheduled, and offers the way to the scheduled messages, where it can be changed, moved or
deleted: not that scheduling failed, nor to try again.

**Side effects**: deletes `draft` (as a send does) once stored; `scheduled_changed`; wakes the sender.

**Errors** besides the checks: `503 { error, code: "smtp_disabled" }` while sending is switched off (see "Sending switched off"), before any check.

Source: `backend/src/routes/scheduled.js` l. 96-222, 299-354; `backend/src/services/scheduledSend.js`
l. 39-53, 111-168.

## mailSend.listScheduled

`GET /api/mail/scheduled`, session required.

**200** (`Cache-Control: no-store`): `{ "messages": ScheduledMessage[], "moreSent": boolean }`: every
message not sent (any status but `cancelled`/`sent`) and the cancelled ones still restorable, ordered
by `sendAt`, then the 50 most recent sent ones; `moreSent` when there are older sent ones.

`ScheduledMessage`: `id`, `accountId`, `status` (`scheduled`, `editing`, `sending`, `paused`,
`failed`, `uncertain`, `cancelled`, `sent`), `sendAt`, `dueAt`, `timeZone` (null), `version`,
`attempts`, `restoreUntil` (cancelled only, else null), `sendingNow` (a Send now in its window),
`sentAt`, `sentLate`, `pauseReason` (`user`, `overdue`, `needs_reauth`, `account_disabled`,
`edit_abandoned`, `restored`, or null), `failureCode`, `failureDetail` (the server's reply line or a
useful explanation; null for sent, for uncertain without a reply line, and for "try again"),
`summary` (`{ subject, to, ccCount, bccCount, snippet, attachmentCount }`, **null once sent**, its
content deleted), `result` (sent only: `{ sentFolder, messageId, sentCopySaved, sentCopyReason?,
rejected, deferred, lateReason? }`, else null).

Source: `backend/src/routes/scheduled.js` l. 227-276, 356-379; `scheduledSend.js` l. 735-762.

## mailSend.countScheduled

`GET /api/mail/scheduled/count?accountId=`, session required. How many unsent scheduled messages an
account has (deleting the account deletes them).

**200**: `{ "count": number }`. **Errors**: `404 Account not found` (bad UUID or not the user's).

Must be routed before `/api/mail/scheduled/:id`.

Source: `backend/src/routes/scheduled.js` l. 381-393.

## mailSend.getScheduled

`GET /api/mail/scheduled/:id`, session required. One message, to open it in the composer.

**200** (`no-store`): `ScheduledMessage` plus `spec` (the decrypted payload: `v`, `messageId`,
`aliasId`, `to`, `cc`, `bcc`, `subject`, `body`, `bodyIsHtml`, `quotedBody`, `quotedBodyHtml`,
`signature`, `plaintextEmail`, `inReplyTo`, `references`, `priority`, `readReceipt`?, `composeFont`?,
`compose`?; null once sent) and `attachments` (`{ index, filename, contentType, size, kind }[]`,
`kind` one of `upload`, `forwarded`, `message`).

**Errors**: `404 Scheduled message not found` (not a UUID, not the user's, or cancelled past its
restore window); `500 { code: "decrypt_failed" }` when the payload does not decrypt with this key.

Source: `backend/src/routes/scheduled.js` l. 395-405; `scheduledSend.js` l. 219-230.

## mailSend.getScheduledAttachment

`GET /api/mail/scheduled/:id/attachments/:index`, session required. One stored attachment's bytes
(the composer re-encodes them as base64 when the message is edited or restored).

**Params**: `index` 1 to 3 digits.

**200**: the raw bytes, `Content-Type` as stored, `Content-Disposition: attachment; filename=...`,
`X-Content-Type-Options: nosniff`, `Cache-Control: no-store`. As for `mail.getAttachment` (stricter
than the old backend on purpose): `Content-Security-Policy: sandbox; default-src 'none'; base-uri 'none'`,
`Cross-Origin-Resource-Policy: same-origin`, and an active type served as `application/octet-stream`.
**Errors**: `404 Scheduled message not found` (an id that is not a UUID, checked before the index);
`404 Attachment not found` (index not 1 to 3 digits, no such message or attachment); `500 { code: "decrypt_failed" }` (a chunk missing, out of
order, or failing its size or hash check).

Source: `backend/src/routes/scheduled.js` l. 407-427; `scheduledSend.js` l. 172-207.

## mailSend.holdScheduled

`POST /api/mail/scheduled/:id/hold`, session required. Takes or renews the edit hold (30 min lease).

**Body**: `{}` to take a free message (scheduled, paused, failed or uncertain, or editing with a
lapsed lease); `{ "editToken": uuid }` to renew one's own hold; `{ "takeover": true }` to take it from
another window.

**200**: `{ "editToken": uuid, "editLeaseUntil": ISO, "version": number, "statusBefore": string | null }`.

**Errors**: `400 editToken must be a UUID`; `404 Scheduled message not found`;
`409 { code: "held_elsewhere", status: "editing" }`; `409 { code: "hold_lost", status }` (renewal of a
hold that ended); `409 { error: <state text>, status }` for sending, sent or cancelled.

While held, the sender never claims the message. A hold whose lease lapsed is released by the sender:
back to its previous status, or `paused` with `edit_abandoned` (plus a push) when it fell due.

Source: `backend/src/routes/scheduled.js` l. 475-511, 535-539; `scheduledSend.js` l. 921-940.

## mailSend.releaseScheduled

`POST /api/mail/scheduled/:id/release`, session required. Gives the hold back (also sent with
`keepalive` when the page closes).

**Body**: `{ "editToken": uuid, "keepPaused"?: true }`. With `keepPaused` a message that was scheduled
becomes `paused` (`pauseReason: "user"`); failed and uncertain stay so.

**200**: `{ "status": string }`. **Errors**: `400 editToken is required`; `404`; `409 hold_lost`.

Source: `backend/src/routes/scheduled.js` l. 513-533.

## mailSend.updateScheduled

`PUT /api/mail/scheduled/:id`, session required. Saves an edit under the hold.

**Body**: the send input, plus `editToken`, `version` (integer: `400 version is required`),
`keepAttachments` (stored attachment indexes to keep), `sendAt` or `sendNow: true`, `timeZone`?,
`confirm`?, `compose`?.

The Message-ID is kept unless From moved to another domain. Kept and new attachments together at most
25 MB. The row goes back to `scheduled` with attempts reset, under the next version (everything
re-encrypted). With `sendNow`, it is saved and due in 10 s in the same transaction, with an Undo token.

**200**: `{ "id", "version", "sendAt", "status": "scheduled" }`, or with `sendNow`
`{ "id", "version", "status": "scheduled", "sendAt", "undoToken", "undoUntil" }`.

**Errors**: `400` input; `404`; `409 hold_lost`; `409 { code: "version_conflict" }`;
`409 { code: "confirm_uncertain" | "confirm_restored" }` without `confirm`; `413`/`422` limits;
`500 decrypt_failed`.

Source: `backend/src/routes/scheduled.js` l. 541-626.

## mailSend.rescheduleScheduled

`PATCH /api/mail/scheduled/:id`, session required. New time for a scheduled, paused, failed or
uncertain message.

**Body**: `{ "sendAt", "timeZone"?, "confirm"? }`. **200**: `{ "status": "scheduled", "sendAt" }`.
**Errors**: `404`; `400 too_soon/too_far`; `409 confirm_*`; `409 { status }` other states.

Source: `backend/src/routes/scheduled.js` l. 628-655.

## mailSend.sendScheduledNow

`POST /api/mail/scheduled/:id/send-now`, session required. Due in **10 s**, so its Undo has a window.

**Body**: `{ "confirm"?: true, "editToken"?: uuid }` (`editToken`: sent from the composer holding it).

**200**: `{ "status": "scheduled", "sendAt", "undoToken": string, "undoUntil": ISO }`. The undo token
is the previous state (status, times, attempts, failure code, pause reason, SMTP start), sealed with
the instance key and bound to id, user and version: the client cannot forge it.

**Errors**: `400 editToken must be a UUID`; `404`; `409 hold_lost`; `409 { status }`;
`409 confirm_*`; `409 { error: "This message is about to be sent.", code: "sending_now", status: "scheduled" }`
(already due within 10 s); `503 { error, code: "smtp_disabled" }` while sending is switched off (see "Sending switched off").

Source: `backend/src/routes/scheduled.js` l. 429-473, 657-703.

## mailSend.undoScheduledSendNow

`POST /api/mail/scheduled/:id/send-now/undo`, session required.

**Body**: `{ "undoToken": string }`. Puts back the previous state if the row was not claimed nor
changed. A message that would come back due within 60 s comes back `paused` (`user`) instead.

**200**: `{ "status", "sendAt", "pauseReason"? }`.
**Errors**: `404`; `409 { code: "held_elsewhere", status: "editing" }`; `409 { code: "undo_expired" }`.

Source: `backend/src/routes/scheduled.js` l. 705-738.

## mailSend.resumeScheduled

`POST /api/mail/scheduled/:id/resume`, session required. Sends a paused or failed message now.

**Body**: `{ "confirm"?: true }`. Paused for the account (`needs_reauth`, `account_disabled`): only
once the account is enabled (`409 account_disabled`) and signed in (`409 needs_reauth`).
**200**: `{ "status": "scheduled", "sendAt" }`. **Errors**: `404`, `409 { status }`, `409 confirm_*`;
`503 { error, code: "smtp_disabled" }` while sending is switched off (see "Sending switched off").

Source: `backend/src/routes/scheduled.js` l. 740-759.

## mailSend.sendScheduledAnyway

`POST /api/mail/scheduled/:id/send-anyway`, session required. Sends an `uncertain` message again.

**Body**: `{ "confirm": true }` (else `409 confirm_uncertain`). **200**: `{ "status": "scheduled", "sendAt" }`.
**Errors**: `404`, `409 { status }`; `503 { error, code: "smtp_disabled" }` while sending is switched off (see "Sending switched off").

Source: `backend/src/routes/scheduled.js` l. 761-773.

## mailSend.markScheduledSent

`POST /api/mail/scheduled/:id/mark-sent`, session required. The user found the uncertain message in
Sent: recorded as sent, content and attachments deleted, purged at once.

**200**: `{ "status": "sent" }`. **Errors**: `404`, `409 { status }` (not uncertain).

Source: `backend/src/routes/scheduled.js` l. 775-795.

## mailSend.cancelScheduled

`POST /api/mail/scheduled/:id/cancel`, session required. Delete with Undo: kept 10 minutes, then
purged. Cancelling an already cancelled message answers the same body.

**200**: `{ "status": "cancelled", "undoUntil": ISO }`. **Errors**: `404`, `409 { status }`
(sending, sent).

Source: `backend/src/routes/scheduled.js` l. 797-815.

## mailSend.restoreScheduled

`POST /api/mail/scheduled/:id/restore`, session required. Undo of a cancel within its window; back
to its previous status, or `paused` (`user`) when it would be due within 60 s. Counts against the
pending limit again.

**200**: `{ "status", "sendAt", "pauseReason"? }`.
**Errors**: `404`; `409 { status }`; `409 { error: "This can no longer be undone.", status: "cancelled" }`;
`422 too_many`.

Source: `backend/src/routes/scheduled.js` l. 817-856.

## mailSend.deleteScheduled

`DELETE /api/mail/scheduled/:id`, session required. Deletes for good, anything but `sending`.

**204**, no body. **Errors**: `404`, `409 { status: "sending" }`.
**Side effects**: `scheduled_changed { status: "deleted" }`.

Source: `backend/src/routes/scheduled.js` l. 858-868.

### The scheduled sender (no route, feeds `packages/smtp`)

- **Tick**: at the next due time, at most every 30 s, at least 250 ms apart; any route change nudges
  it. At most 6 sends in flight per process (one that only waits for its server's last answer gives its place
  back, up to 24 of them), **one per user** and so **one per account** (a unique partial
  index on `status = 'sending'` per account); the account's earliest due message goes first (`due_at`, `id`),
  claimed with `FOR UPDATE SKIP LOCKED`.
- **Claim** = `status = 'sending'`, a new `claim_token`, `claimed_at`, `attempts + 1`. Every later
  write names the token. A heartbeat refreshes `claimed_at` every 60 s; a claim older than **3 min**
  is stale; no send is refreshed past 33 min, more than the longest send.
- **Recovery** (first tick after start, then every tick): a stale claim is taken with a new token,
  then: `smtp_accepted_at` set → finish the bookkeeping (Sent lookup by Message-ID after 3, 10, 20 s,
  else APPEND), always ends `sent`; `smtp_started_at` set without acceptance → `sent` if found in Sent,
  else **`uncertain`** (never resent without the user); neither → back to `scheduled`.
- **Before sending**: more than **6 h** late → `paused` (`overdue`, push says offline if it was due
  before the sender started); account gone → `failed account_missing`; disabled →
  `paused account_disabled`; alias gone → `failed alias_missing`. `smtp_started_at` is written just
  before SMTP, `smtp_accepted_at` the moment SMTP accepts. More than 5 min late → `sent_late` and a
  `lateReason` (`retried`, `offline`, `delayed`).
- **Error classification**: prepare phase: reauth → `paused needs_reauth`; bad input → `failed
  invalid_message`; config or refused host → `failed config`; anything else → retry `transient`.
  Send phase: SMTP 4xx → retry `smtp_temporary`; 5xx auth → `paused needs_reauth`; 552 or 5.3.4 →
  `failed too_large`; other 5xx → `failed smtp_rejected`; no stage or body started →
  `uncertain connection_lost`; TLS → `failed tls`; envelope or size → `failed`; otherwise retry
  `connection_failed`. SMTP AUTH disabled → `failed smtp_auth_disabled`.
- **Backoff** after attempt n: 1 min, 5 min, 15 min, 1 h, 3 h; the 6th failure is `failed gave_up`.
- **Sent**: content and attachments deleted in the same transaction, result kept encrypted
  (`sentFolder`, `messageId`, `sentCopySaved`, `rejected` (refused for good), `deferred` (4xx at RCPT),
  `lateReason`), purged after 7 days. When the message went out but its Sent copy could not be
  confirmed, `sentCopySaved: false` with `sentCopyReason`: `no_sent_folder` (the account has no Sent
  folder), `not_in_sent` (recovery did not find it in Sent), `sent_lookup_failed` (the search or the
  APPEND failed), `account_missing` or `account_disabled` (the account was deleted or turned off
  before the bookkeeping). Cancelled rows purged after their 10 min window.
- Failed, paused and uncertain outcomes send a Web Push (title = subject, `url: /?scheduled=<id>`),
  only once the outcome is final: a retry (`scheduled` again with backoff) sends none, and a sent
  message sends none. Payload, as the legacy backend sent it:
  `{ title: subject || "Scheduled message", body, icon: "/icon-512.png", badge: "/badge-96.png",
  tag: "scheduled-<id>", url: "/?scheduled=<id>" }`, where `body` is a fixed sentence per failure code,
  pause reason or `uncertain` (never any part of the message body, recipients or attachments: the subject
  is the only message content). It goes to every `push_subscriptions` row of the user (TTL one day);
  404/410 subscriptions are pruned, other device errors are logged (endpoint origin only) and never
  fail the send. Nothing is sent while `PUSH_DISABLED` or `IMAP_READ_ONLY` is set, or without VAPID
  keys. The account's notification mute does not apply: this alerts about the user's own outgoing mail,
  and the legacy backend did not look at the mute either.
- `SMTP_DISABLED`: holds still, see "Sending switched off".
- Shutdown: stops claiming at once and waits for sends in flight (within the 25 s flush).

Source: `backend/src/services/scheduledSend.js` l. 20-110, 296-992;
`backend/src/services/scheduledSendRules.js` l. 1-193.

## mailSend.uploadSignatureImage

`POST /api/signature-images`, session required. Uploads an image into a signature. The body is the
file itself (`Content-Type: image/*`), at most 5 MB.

The type is sniffed from the bytes (PNG, JPEG, GIF, WebP only). PNG and JPEG are re-encoded (metadata
dropped, EXIF rotation applied), WebP becomes PNG (alpha) or JPEG, all scaled to at most 600 px wide;
an animated GIF is kept as is. Stored at most 1 MB; per user at most 50 images and 20 MB. Images no
signature uses are deleted after 7 days (kept while the user has an unsettled scheduled message).

**201**: `{ "id": uuid, "url": "/api/signature-images/<id>", "width": number, "height": number }`.
**Errors**: `400 The image could not be read`; `409 { code: "signature_image_quota" }`;
`413 The image may be at most 5 MB` / `The image is still over 1 MB once scaled down; use a smaller one`;
`415 Use a PNG, JPEG, GIF or WebP image` (also for an empty body: the old raw parser left no buffer); `429 Too many uploads. Try again in a minute.` (30 a minute,
`Retry-After`).

Source: `backend/src/routes/signatureImages.js` l. 15-44; `backend/src/services/signatureImages.js`
l. 12-88, 133-167.

## mailSend.uploadAttachment

`POST /api/mail/attachments`, session required. New in the rewrite (asked on issue #49). Uploads one file so
the composer sends it once, then names it by id (`uploadedAttachments`) in every autosave and in the send. The
body is the file itself; `Content-Type` is the file's type (anything that is not `type/subtype` is kept as
`application/octet-stream`), `X-Filename` its name, `encodeURIComponent` encoded, at most 200 characters, with no
`/`, `\` or control character. The type is never trusted for serving: the file is only ever attached to a
message, never served back.

The file is kept in Postgres, owner only, at most 24 hours after it was last used by a draft, a send or a scheduled
send. A user keeps at most 100 MB at once, the files given to the assistant included ([ai.md](ai.md#files)). A file is
deleted before that:

- when the message that names it has left (a scheduled one marked as sent included). Not while it is held, undone,
  scheduled, refused or perhaps sent (`check_sent`, `uncertain`): the user may open it again. The answer under the
  idempotency key is stored first: a retry that names files gone with its message gets that answer (the same for the
  `clientKey` of a scheduled send), not `Attachment not found`;
- when the composer deletes it (`mailSend.deleteAttachment`): a file taken off, and all of them when the user turns
  encryption on.

A draft that is saved over, deleted or scheduled frees nothing: a composer open on another device, or a send that is
undone, may still name its files.

An app never uses the id of an uploaded file again from one message to another.

**201**: `{ "id": uuid, "filename", "contentType", "size": number, "expiresAt": iso, "inline"?: true }`. `inline` is
there for a PNG, JPEG, GIF or WebP picture: a draft may name it in `inlineUploads`.
**Errors**: `400 Invalid attachment filename`; `413 { error: "Attachment too large", maxBytes: 26214400 }`, or
`code: "attachment_storage_full"` when the user already keeps 100 MB (`error` says what fills them and when room comes
back); `415` for an empty body; `429
{ code: "rate_limited" }` (60 a minute, `Retry-After`).

## mailSend.deleteAttachment

`DELETE /api/mail/attachments/:id`, session required. Cancels an upload or removes a chip. **200** `{ "ok": true }`;
**404** `Attachment not found` for an id that is not the user's, expired, or malformed.

### `uploadedAttachments` and `forwardedAttachments` in drafts

`mailSend.send`, `mailSend.createScheduled`, `mailSend.updateScheduled` and `mailSend.saveDraft` accept
`uploadedAttachments: uuid[]` (at most 100): the files are attached like the ones in `attachments`, count in
the same 25 MB (`400 Total attachment size exceeds 25 MB`), and an id that is not the user's, expired or
unknown is `404 { error: "Attachment not found" }` with nothing sent or saved. Using a file keeps it another
24 hours. A draft that names uploads is held to 100 files and 25 MB together instead of 5 files and 15 MB.

`mailSend.saveDraft` also accepts `inlineUploads: uuid[]` (at most 100): uploaded pictures that `body` shows as
`src="upload:<id>"` instead of a `data:` image, so that an autosave does not carry them again. The draft is saved
exactly as if `body` held their `data:` images. An id that is not a picture, not the user's, expired or unknown is
`404 { error: "Attachment not found" }`, nothing saved; more than 25 MB of them, one shown twice counting twice, is
`400 Total attachment size exceeds 25 MB`. The other routes do not know the field.

`mailSend.saveDraft` also accepts `forwardedAttachments: { messageId, part, contentId? }[]` (at most 100), as `SendInput`
does: the parts are fetched from the mail server and kept in the saved draft, so a forward saved as a draft
does not lose the files of the original (`404 Forwarded message not found`, `502 Could not fetch attachment: <name>`,
within the same 25 MB). `part: "rfc822"` keeps the whole original as a `message/rfc822` attachment of the draft
(see "Forward as attachment" under `mailSend.send`).

## mailSend.getSignatureImage

`GET /api/signature-images/:id`, session required. The owner's image only.

**200**: the bytes with their type, `Cache-Control: private, max-age=31536000, immutable`,
`X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`,
`Cross-Origin-Resource-Policy: same-origin`. **404** with an empty body for another user's id or an
unknown one.

Source: `backend/src/routes/signatureImages.js` l. 46-54; `signatureImages.js` l. 90-98.

---

## Open points

- **No Redis** in the new backend (decided in #52): the send idempotency cache, the held-send status
  and the reaction lock live in process memory; the scheduled create rate limit is counted in Postgres
  from `scheduled_messages.created_at`.
- **Engine calls** the send side needs that `MailEngine` does not have today: append that may return
  no uid (no UIDPLUS) plus a SEARCH by Message-ID; fetch one attachment part; fetch a raw message;
  search Drafts by `In-Reply-To`/`References`; store and remove a keyword (`$MDNSent`) with a
  Message-ID check; write the local Sent and Drafts rows right after an APPEND.
- **Scheduled payload encryption** must stay readable: same key, purpose `scheduled-send`, same
  additional data, same chunking, or messages scheduled before the switch cannot be sent.

## Known differences

Found by the route-by-route audit (#25).

- **Read receipts: closed.** `getReadReceipt` and `answerReadReceipt` read the headers and the flags from
  the server in one FETCH (`MailEngine.fetchHeaders(ref, { withFlags: true })`), never from the synced row:
  a receipt answered here or in another client and not yet synced is `done`. A read that fails (or a server
  that answers no FLAGS) is the `502` above, never a fallback to the row's flags.
- **Reply draft lookup.** `getReplyDraft` searches the local Drafts rows, not the server (old: IMAP
  SEARCH), so a draft saved by another client and not yet synced is missed; `MailEngine.findDrafts` now
  exists and could close it. The opened draft's body is not stored.
- **Local Drafts row.** It stores the HTML of the built message (`cid:` references, no `attachments`),
  where the old route stored the HTML before embedding. To check on a draft with a pasted image.
- **Draft content.** An empty marked signature block is written even without `editedSignature`; drafts
  carry Reply-To, and the `plaintextEmail` preference drops their HTML part (old `buildRawDraft`
  ignored both).
- **saveDraft input.** Checked before the account lookup; `attachments: null` is a 400 (old: `[]`); an
  empty `contentBase64` is accepted; the filename is not trimmed and `contentType` is not checked.
  `fromScheduled` answers `scheduledRemoved: false` for non-UUID values, and a database error there is a
  500 after the draft is saved (old: `false`). The front sends no attachments.
- **deleteDraft** identifies the server copy by Message-ID only (old: also date, sender, subject).
- **restoreScheduled** checks the limits before the expiry (an expired message over the limits gets
  `422 too_many` instead of 409). The scheduled create rate limit is counted from stored rows, after
  validation (old: every attempt, 429 before any 400).
- **Signature images** are not re-encoded, rotated or scaled to 600 px (no image library): a phone
  photo over 1 MB gets "still over 1 MB". The quota 409 text differs (the front reads only `code`), and a
  non-`image/*` Content-Type is sniffed instead of refused with 415.
- **Read receipt details.** The folder role falls back on folder names (old: `special_use` only); the
  Message-ID comparison is case-sensitive (old: lowercased).
- **Sent row snippet** is built from the whole text part, signature and quote included (old: the body
  only).
