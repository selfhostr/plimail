# IMAP server compatibility

The engine is developed against the lab's Dovecot. A server with no provider profile is not a server
without quirks, so `test/compat/engine.compat.test.ts` runs the engine (connect, folder roles, sync, IDLE,
bodies, flags, move, remove, drafts, copy, folders, mark all read) against other open source servers,
each taking the path its capabilities lead to. Results below are from 2026-12-02.

## Running it

```bash
docker compose -f lab/compose.yml up -d --wait postgres          # the suite's throwaway database
docker compose -f lab/compat/compose.yml up -d --wait            # the servers, on 127.0.0.1 only
PLIMAIL_COMPAT_SERVER=stalwart PLIMAIL_COMPAT_HOST=127.0.0.1 PLIMAIL_COMPAT_PORT=1343 \
PLIMAIL_COMPAT_USER=u1 PLIMAIL_COMPAT_PASSWORD=compat-lab-zebra-quartz \
  pnpm --filter @plimail/imap test:compat
docker compose -f lab/compat/compose.yml down -v
```

| Variable                  | Meaning                                                                       |
| ------------------------- | ----------------------------------------------------------------------------- |
| `PLIMAIL_COMPAT_HOST`     | IMAP host. Unset: the main lab's Dovecot, under a user of the run's own.      |
| `PLIMAIL_COMPAT_PORT`     | IMAP port (143).                                                              |
| `PLIMAIL_COMPAT_USER`     | Login. The mailbox is emptied first: never a real account.                    |
| `PLIMAIL_COMPAT_PASSWORD` | Password.                                                                     |
| `PLIMAIL_COMPAT_TLS`      | `1` for implicit TLS. Otherwise STARTTLS when offered, certificate unchecked. |
| `PLIMAIL_COMPAT_SERVER`   | Label for the logs and the report.                                            |
| `PLIMAIL_COMPAT_REPORT`   | Where to write the JSON report: capabilities, folder roles, server notes.     |

Logins of each lab server are in `lab/compat/compose.yml`. The weekly workflow
`.github/workflows/imap-compat.yml` (Monday, or by hand) runs the whole matrix; it never runs on a PR.

The rest of `test/*.lab.test.ts` stays Dovecot only: it makes up users on the fly, delivers through LMTP
and cuts connections through Toxiproxy, none of which the other servers offer the same way.

## Servers

| Server            | Version tested                        | Notes                                                                                                         |
| ----------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Dovecot           | 2.4.5                                 | the lab's own configuration                                                                                   |
| Dovecot "minimal" | 2.4.5                                 | same, announcing only `IMAP4rev1 SASL-IR LITERAL+ ID ENABLE NAMESPACE UNSELECT CHILDREN`: every fallback path |
| Stalwart          | 1.2.2                                 | provisioned through its CLI in recovery mode                                                                  |
| Cyrus             | 3.13.8-650 (master, 2026-11-13 image) | Fastmail's `cyrus-docker-test-server`                                                                         |
| GreenMail         | 2.1.16                                | Java test server                                                                                              |
| Apache James      | 3.9.1                                 | `demo` image, STARTTLS with a self-signed certificate                                                         |

## Capabilities

What the server announces after login, and what the engine does with it. `enabled` is what imapflow
turned on with ENABLE.

| Server          | IMAP4rev2 | IDLE | MOVE | UIDPLUS | CONDSTORE | QRESYNC | SPECIAL-USE | enabled                           | delimiter |
| --------------- | :-------: | :--: | :--: | :-----: | :-------: | :-----: | :---------: | --------------------------------- | :-------: |
| Dovecot         |     -     | yes  | yes  |   yes   |    yes    |   yes   |     yes     | CONDSTORE                         |    `/`    |
| Dovecot minimal |     -     |  -   |  -   |    -    |     -     |    -    |      -      | none                              |    `/`    |
| Stalwart        |    yes    | yes  | yes  |   yes   |    yes    |   yes   |     yes     | CONDSTORE, IMAP4rev2, UTF8=ACCEPT |    `/`    |
| Cyrus           |    yes    | yes  | yes  |   yes   |    yes    |   yes   |     yes     | CONDSTORE, IMAP4rev2, UTF8=ACCEPT |    `/`    |
| GreenMail       |     -     | yes  | yes  |   yes   |     -     |    -    |      -      | none                              |    `.`    |
| James           |     -     | yes  | yes  |   yes   |     -     | yes (1) |     yes     | none                              |    `.`    |

How the engine copes with each one missing:

- **IDLE**: the account stays on its sync interval; the health check expects IDLE only from a server that
  announces it, so no `idle_not_running` warning.
- **MOVE**: `UID COPY` then an expunge of exactly the moved UIDs (imapflow's own emulation would expunge even
  after a failed COPY).
- **UIDPLUS**: the new UID of a move is found from the destination's UIDNEXT taken before the move, an
  APPEND's from a search on its Message-ID. Without `UID EXPUNGE`, other clients' `\Deleted` messages are
  unflagged for the length of the EXPUNGE and flagged again, so only ours go.
- **CONDSTORE**: flags are re-read on a window of the newest messages plus the UNSEEN repair.
- **QRESYNC**: never used; expunges are found by UID set comparison.
- **SPECIAL-USE**: roles by name at the top level (imapflow's guess, then the engine's names).

(1) James announces QRESYNC without CONDSTORE. QRESYNC implies CONDSTORE (RFC 7162 3.2), but imapflow
enables CONDSTORE only when it is announced, so James runs the no-CONDSTORE path: slower, not wrong.

## Results

| Step                                                      | Dovecot |       Dovecot minimal        |    Stalwart    | Cyrus |   GreenMail    |  James   |
| --------------------------------------------------------- | :-----: | :--------------------------: | :------------: | :---: | :------------: | :------: |
| connect, folder list, the five roles                      |  pass   |             pass             |      pass      | pass  |    pass (2)    |   pass   |
| INBOX sync matches the server, encoded-word headers       |  pass   |             pass             |      pass      | pass  |    pass (3)    | pass (3) |
| new mail: pushed over IDLE (poll without IDLE)            |  pass   |         pass (poll)          |      pass      | pass  |      pass      |   pass   |
| body fetched and sanitized                                |  pass   |             pass             |      pass      | pass  |      pass      |   pass   |
| nested multipart: cid image inlined, attachment bytes     |  pass   |             pass             |      pass      | pass  | **server bug** |   pass   |
| 8-bit ISO-8859-1 body decoded by its charset              |  pass   |             pass             |      pass      | pass  |      pass      |   pass   |
| find by Message-ID, find a draft by In-Reply-To           |  pass   |             pass             | **server bug** | pass  |      pass      |   pass   |
| backfill of 450 messages (3 batches)                      |  pass   |             pass             |      pass      | pass  |      pass      |   pass   |
| own flags reach the server, others' reach the cache       |  pass   |             pass             |      pass      | pass  |      pass      |   pass   |
| expunge by another client drops the row                   |  pass   |             pass             |      pass      | pass  |      pass      |   pass   |
| move names the new UID                                    |  pass   | pass (COPY+EXPUNGE, UIDNEXT) |    pass (4)    | pass  |      pass      |   pass   |
| remove: refusals, then only that message, `\Deleted` kept |  pass   |    pass (no UID EXPUNGE)     |      pass      | pass  |      pass      |   pass   |
| draft APPEND names its UID, removeDraft                   |  pass   |        pass (search)         |      pass      | pass  |      pass      |   pass   |
| copy                                                      |  pass   |             pass             |      pass      | pass  |      pass      |   pass   |
| non-ASCII folder: create, sync, rename, delete            |  pass   |             pass             |      pass      | pass  |      pass      |   pass   |
| mark all read                                             |  pass   |             pass             |      pass      | pass  |      pass      |   pass   |
| no `account_error`, health without problem                |  pass   |             pass             |      pass      | pass  |      pass      |   pass   |

(2) GreenMail starts with INBOX only: the suite creates Archive, Trash, Drafts, Sent and Junk, found by name.
Stalwart has no Archive either (its roles are `Deleted Items`, `Sent Items`, `Junk Mail`, by SPECIAL-USE).
(3) The raw 8-bit header fixture is rewritten by the server (below); the encoded-word one passes.
(4) The session that APPENDed the message does not see it leave (below); the engine's sync does.

`pass`: the engine did what the test asks. `server bug`: the server answers against the RFC, the step is
skipped and the deviation recorded (below); the engine is not at fault and has no safe workaround to add.

## Findings

### Engine: a pooled session closed by the server was handed out again (fixed)

Dovecot closes every other session that has a mailbox selected when that mailbox is renamed or deleted:

```
C: 7 NOOP
S: * BYE IMAP session state is inconsistent, please relogin.
```

(after a rename the socket is just closed). The pool refreshes a selected session with NOOP before handing
it out, but imapflow's `noop()` swallows the BYE and resolves, so the pool handed out the closed session and
the caller's command failed with `Connection not available` (in the suite: deleting a folder another pooled
session had synced). `AccountPool.refresh` now checks `usable` after the NOOP; the
unit test `never hands out a session the server closed in answer to the refresh NOOP` replays it.

### Stalwart: a session is never told of the expunge of a message it APPENDed

A session with INBOX selected APPENDs a message (`* 18 EXISTS`), another session moves it away; NOOP after
NOOP, the first session gets no `EXPUNGE`, still counts 18 and still lists the UID in `UID SEARCH ALL`.
A NOOP between the APPEND and the move, or a new SELECT, puts it right. Server bug (RFC 9051 5.2: size
changes are reported once observed). The engine is not misled: its sync SELECTs the folder again before
reading EXISTS, UIDNEXT and the UID set, and every action checks UID and Message-ID on the server.
No workaround added.

### Stalwart: `SEARCH HEADER MESSAGE-ID` matches nothing

`UID SEARCH HEADER MESSAGE-ID <id>` and `HEADER IN-REPLY-TO <id>` return nothing, even after waiting, even
`HEADER MESSAGE-ID ""` which must match every message with the header (RFC 9051 6.4.4); `HEADER SUBJECT`
works. Server bug. Effects: `findUidByMessageId` answers null (the Sent row written after a server-side
copy waits for the next sync; drafts are unaffected while Stalwart has UIDPLUS), `findDrafts` finds
nothing (an older draft of the same reply is not replaced). Nothing is deleted on the strength of a
search, so there is no data at risk; no workaround added (the fallback would be a FETCH of every envelope).

### GreenMail: `BODY[n.m.MIME]` answers the parent's header

```
C: UID FETCH 7 (BODY.PEEK[1.2.MIME])
S: * 1 FETCH (UID 7 BODY[1.2.MIME] {...}
S: Content-Type: multipart/related; boundary="REL")
```

Dovecot, Stalwart, Cyrus and James answer the part's own header (`Content-Type: image/png ...
Content-Transfer-Encoding: base64`). imapflow decodes a downloaded part by that header, so on GreenMail
nested parts come back still in base64: an inline image is listed as an attachment and an attachment
downloads as base64 text. Server bug (RFC 9051 6.4.5). GreenMail is a test server, not a mail host; no
workaround added.

### GreenMail and James: raw 8-bit header bytes are replaced by `?` on APPEND

`Subject: Caf\xe9 r\xe9sum\xe9` is stored as `Subject: Caf? r?sum?`. Raw 8-bit headers are outside RFC 5322
and a server may refuse or rewrite them; the engine decodes whatever bytes the server keeps (checked on the
servers that keep them).
