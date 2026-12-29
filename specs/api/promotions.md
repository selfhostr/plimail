# Promotions API

A real folder on the mail server, « Promotions », where Plimail files the advertising that arrives in the inbox. Off for
everybody until the person turns it on, account by account. Mounted at `/api/promotions`, plus one view of
`mail.listMessages`. New routes, none in the old backend. Every route needs a session, and every id is looked up among the
accounts and the messages of its user (404 otherwise). No route is open to API tokens.

Contract: `packages/contract/src/api/promotions.ts`. New mail is filed by the engine
(`packages/imap/src/promotions/`), the rest by `apps/api/src/mail/promotions.ts`.

## What is filed

Two signs are needed: sent in bulk (`List-Unsubscribe`, `List-Id`, `Precedence`) and a commercial subject, in French,
English, German or Italian (`isPromotion`). A word a paper or a museum uses too (« nouvelle collection ») counts only with
the header of a mailing campaign. A newsletter without a commercial subject stays in the inbox. **Any doubt: the inbox.**
The five categories (`messages.category`) are not read nor changed.

In this order, the first that applies decides:

1. The person keeps this sender in the inbox.
2. Protected, whoever sends it: a contact the person made or wrote to, an address found in a Sent folder, an answer, a
   file (inline too), a sender the receiving server refused (`sender_failed`), a subject or an address about an order, a
   delivery, an invoice, a payment, a ticket, an appointment, a contract, a sign-in or a password.
3. The person sends this sender to Promotions.
4. `isPromotion`. Never guessed: banks, insurers, schools, associations, authorities, discussion lists, job offers.

## New mail

- Last step of the inbox screening: after the filters of the server, the block list and the inbox rules, only on what
  they left, and never a mail a rule matched. When the rules could not run, nothing is filed.
- Only new mail: received after the activation and less than 7 days ago, and with no copy in another folder.
- The structure and a few headers are read from the server just before the move. No answer: the mail stays.
- One `MOVE` (RFC 6851), with the identity checks of INV-02 and the hold of INV-04. A server without it is refused at the
  activation (`no_move`): a `COPY` cut before its delete would leave the mail twice.
- A move that fails leaves the mail in the inbox, announced as usual, with a line in the log (account and counts, never a
  subject or an address). It is not tried again by itself and never stops the sync.
- Filed mail is not announced, except from an important sender (`notifyVips`), which alerts as in the inbox.
- Its unread mail counts beside the folder only: not in the unified inbox, nor on the icon of the apps.

## By hand

- A move by the person to the folder (`mail.bulkMove`, `mail.moveThreads`) teaches its sender: `promotions`. A mail another
  application puts there teaches nothing (it could be a filter of the server).
- A mail that leaves the folder for the inbox, from Plimail or anywhere else, is never filed again: `promotion_moves`
  remembers it by Message-ID. Mail without a Message-ID is never filed.
- `mail.renameFolder` and `mail.moveFolder` keep the setting on the folder; `mail.deleteFolder` turns it off.

## A folder the server sorts into

Some mail providers file advertising themselves, in a folder named Promotions. While Plimail's sorting is not `on`,
`promotions.state` gives as `folder` the one of the setting (after it was turned off), else one named Promotions at the
top of the account (any case, selectable, no special use), synced in both cases. Plimail moves nothing there by itself.
Turning the sorting on uses the same folder.

## Unified view

`mail.listMessages` with `folder=Promotions` and no `accountId` joins the Promotions folders of the accounts of the
unified inbox that are `on`, whatever the path of each. With an `accountId`, `folder` is a path as usual. The web app and
the phone apps no longer show this view: each mailbox shows its own folder, with its icon. Kept for the apps already
installed.

## promotions.state

`GET /api/promotions`, session. The setting of every enabled account.

- 200 `{ accounts: [...], unread, total }`. Per account: `mode` (`off`, `trial`, `on`), `available` with its `reason`
  (`gmail`: it has its own tabs; `jmap`: read-only here; `read_only`: `IMAP_READ_ONLY`), `folder` (the path, null before
  there is none; see above), `folderMissing`, `unread`, `total`, `filed` (what `promotions.putBack` would put back) and
  `trial` (what trial mode noted). The top `unread` and `total` are of the unified view.

## promotions.setMode

`PUT /api/promotions/accounts/:accountId`, session. Body `{ "mode": "off" | "trial" | "on" }`.

- 200 `{ "account": <as in promotions.state> }`. Same mode again: no effect, but `on` makes a missing folder again.
- `on` uses the folder named Promotions at the top of the account, or creates it. A folder left out of the sync is synced
  again. `folders_synced` goes out on the WebSocket.
- `trial` files nothing: it notes what would be filed (`promotions.trial`), to measure first. Leaving it clears the notes.
- `off` moves nothing and keeps the folder. Offer `promotions.putBack` when `filed` > 0.
- 400 malformed, or a JMAP account. 404 `Account not found`. 409 with `code`: `gmail`, `read_only`, `no_move`. 429: 20 a
  minute. 502 `unreachable`: nothing changed.

## promotions.recent

`GET /api/promotions/accounts/:accountId/recent`, session. The inbox mail of the last 30 days that would be filed, in any
mode: count it before asking, or read it before turning the folder on. Nothing moves.

- 200 `{ days: 30, count, messages }`, the 100 newest with their `reason` (`sender`, `subject`, `campaign`). Starred, pinned
  and answered mail is left out. `count` can be a little high: the files and headers on the server are read at the move.
- An account that is not `available` counts 0. 429: 30 a minute.

## promotions.fileRecent

`POST /api/promotions/accounts/:accountId/recent`, session, no body. Files them, 200 a request, oldest first.

- 200 `{ moved, kept, remaining }`. Ask again while `remaining` > 0 and `moved + kept` > 0; what then remains could not be
  moved and is still in the inbox. `kept`: looked at closely and left in the inbox for good.
- 409 `off`, `no_folder`, `no_move`, `gmail`, `read_only`. 429: 60 a minute. 502 `unreachable`.

## promotions.trial

`GET /api/promotions/accounts/:accountId/trial`, session. What trial mode noted and is still in the inbox, for its owner
only.

- 200 `{ since, count, messages }`, the 100 newest. `since` is null when trial mode is off.

## promotions.putBack

`POST /api/promotions/accounts/:accountId/put-back`, session, no body. Puts what Plimail filed, and is still in the folder,
back in the inbox, 200 a request; on or off. Never the mail the person or another application put there.

- 200 `{ moved, failed, remaining }`. Ask again while `remaining` > 0 and `moved` > 0.
- 409 `gmail`, `read_only`. 429: 60 a minute.

## promotions.notPromotion

`POST /api/promotions/messages/:id/not-promotion`, session, no body. « Ce n'est pas une promotion »: the mail goes back to
the inbox and, when the sorting is `on`, its sender stays there. Otherwise nothing is kept about the sender (`sender`
null): the provider sorts its next mails as before. On a mail of the inbox (trial mode), only the sender is kept.

- 200 `{ id, folder: "INBOX", moved, sender: { address, place: "inbox" } | null }`. `id` is the same id, or null when the
  server did not say where the mail went (the list brings it under a new id).
- 404 `Message not found`. 409 `not_filed`: neither in the folder nor in the inbox. 429: 120 a minute. 502 `unreachable`:
  the mail did not move and the sender is as before.

## promotions.undoNotPromotion

`POST /api/promotions/messages/:id/not-promotion/undo`, session. Body `{ "refile": boolean }`: the `moved` of the answer
above. The sender goes back to what it was; with `refile` the mail goes back to the folder (and, when the sorting is not
`on`, `sender` is null).

- 200 as above, `sender.place` null when the sender is judged like any other again. Twice is harmless.
- 404, 429, 502 as above.

## promotions.senders

`GET /api/promotions/senders`, session. 200 `{ senders: [{ address, place, updatedAt }] }`, newest first: what was learnt, for
every account of the person.

## promotions.forgetSender

`DELETE /api/promotions/senders/:address`, session. The sender is judged like any other again; no mail moves.

- 200 `{ "ok": true }`. 404 `Sender not found`.

## Storage

Migration `0110_promotions`, three new tables an older image ignores (it files nothing). All three are in a backup.

- `account_promotions`: the mode, the folder and when it was turned on. No row: off.
- `promotion_senders`: per person and address, `inbox` or `promotions`, and the place before (for the undo).
- `promotion_moves`: per account and Message-ID, written **before** each move, so two runs cannot take the same mail and a
  crash leaves a line. `trial`, `moving`, `moved`, `failed`, `returned`, `kept`. A mail with a line is not filed by itself
  again. A line goes once its mail has been in no folder for 180 days.

## Not covered

- Another application watching the inbox can notify before the mail is filed.
- `mailTransfer.import` into the inbox is new mail: a recent advert among the imported mails can be filed.
