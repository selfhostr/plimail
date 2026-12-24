# Who sent a mail: `sender_verified`

The From of a mail is typed by its sender. A person's decoration (specs/api/chat-decorations.md) around the avatar of
a mail's sender is a way to say "this is them": it may only be drawn when something other than the sender vouches for
it. This page says what the server records, from what, and what it does not claim.

## The field

`messages.sender_verified` (nullable boolean), given as `sender_verified` on every message row of the list, a
conversation and the message (a conversation row: the opener's; `reply_sender_verified`: the newest message's), and as
`senderVerified` by `mail.getBody`. `true`: the server that received the mail vouches for the From domain, or the mail
is one this instance sent (below). `false`: it does not. `null`: not looked at yet, or nothing can be said. A client
treats everything but `true` as no, and draws nothing else for it: no mark, no warning. Only a
failure is said in words ([three states](#three-states)), as on an invitation ([calendar.md](calendar.md#sender-checks)).

It is decided once per message, at the first sync that sees it (or by the backfill, below), and then never changes: a mail
moved by Plimail keeps it. Moved into or out of Junk it is judged again by the next sync.

## Three states

`sender_verified` false says two different things: the server reported a failure, or it said nothing that counts (no
header, `none` results, as Microsoft 365 writes between two people of one organisation). `messages.sender_failed` (nullable
boolean, migration `0105_sender_failed`) keeps them apart: true when the server's own header reports a failure (`fail`,
`softfail`, `hardfail`, `permerror` or `policy` for DMARC or a DKIM signature) and the mail is not verified. It is given beside
the other as `sender_failed`, `reply_sender_failed` and `senderFailed` (`mail.getBody`), optional and nullable. Mail judged before the
column has null and stays so: no backfill.

One function reads the two, `senderState(verified, failed)` of `packages/contract/src/senderState.ts`:

| State      | When                               | What a client or the server does                           |
| ---------- | ---------------------------------- | ---------------------------------------------------------- |
| `verified` | `sender_verified` true             | may say so                                                 |
| `failed`   | not verified, `sender_failed` true | the only one that refuses something or shows a warning     |
| `unknown`  | anything else, null included       | no badge, no warning, no refusal that was not there before |

`mail.getBody` also gives `senderWarning`: true when the state is `failed` and the mail has no header of a mailing list
or of bulk mail (`List-Id`, `List-Post`, `List-Unsubscribe`, `Precedence: list` or `bulk`). A list changes the mails it
passes on, and their signature fails for that alone. A client then shows one plain line under the sender, « Le serveur
n'a pas pu confirmer que ce mail vient bien de cette adresse. », without the look of an alarm, the user's own address
included. For anything else, absent included, it shows nothing. The images of a known sender wait for a click whenever
the state is `failed`, list or not ([mail-read.md](mail-read.md#mailgetbody)); the server does that by itself.

## From the header of the receiving server

Only an `Authentication-Results` header (RFC 8601) written by the server that received the mail counts.

- The server is named once per account, `email_accounts.trusted_authserv_id`: the `by` host of the topmost `Received`
  line that has one, taken from the first mail synced. It never comes from an `Authentication-Results` header, which
  cannot name the server it is judged against. A header counts when its authserv-id is that host or a host of the same
  registrable domain (Public Suffix List). Microsoft 365 writes no authserv-id: such a header counts only on a Microsoft
  server (`outlook.com`, `office365.com`, `exchangelabs.com`).
- Exactly one such header: two mean that one came with the mail, since a server removes the ones that carry its own
  name (RFC 8601, section 5). No `Authentication-Results` header at all, or only other servers' ones: not verified.
- Everything above that header in the block was written by the same server: a `Received` line of another host above
  it means the header was there before the server took the mail in.
- Verified is `dmarc=pass` (with `header.from`, when given, of the From's organisation), or `dkim=pass` for a domain of
  the From domain's organisation (relaxed alignment), the From domain itself or a name above or below it: two names
  side by side may be two customers of one suffix (`a.uk.com`, `b.uk.com`). `spf=pass` alone is not enough. A failure of the server's own
  header is never turned into a yes by anything else.
- A mail in the account's Junk folder is never verified, nor one put there by an import (`X-Plimail-Imported`, written
  on top by [mailTransfer.import](mail-transfer.md#mailtransferimport)): its headers are those of a file. It is no
  vote for the name of the server either.

Only the header block is read, never the body, and nothing is fetched beyond what the sync already asks for.

What remains: a server that neither writes this header nor removes one that came with the mail, and whose host name
the sender knows, can be told lies. Such a server gives no header of its own, so its accounts show `false` for every
mail unless the seal below applies.

## From a seal of this instance

A mail sent between two accounts of one server often has no `Authentication-Results`. A mail this instance itself sent
can still be recognised, without ever believing an address:

- Before the message leaves (`SendBookkeeping.recordSeal`), `sent_seals` gets a row: its Message-ID, a SHA-256
  fingerprint of Message-ID, From, To, Cc, Date (second) and Subject, the sending user, and the SHA-256 of every address
  of the SMTP envelope (To, Cc and Bcc). Only when the From is an address the sending user has verified (accounts.md,
  address verification): an account or an alias takes any address, so the seal of an unproved one would vouch for it.
- At sync, a mail that is not verified by its header (and was not reported as failed by it, nor is junk) is verified when
  a seal of the last 30 days has its Message-ID and the fingerprint recomputed from its own headers, and the hash of THIS
  account's address is among the envelope recipients. Somebody who got a copy outside the envelope never matches.
- A seal serves one message per receiving account (`sent_seal_claims`): a second message with the same Message-ID in
  the account is not verified, and the same mail moved to another folder keeps its result while no other copy is
  left. What stays possible: a forged copy that reaches the account BEFORE the original takes the seal, and the original
  then reads `false`. It needs the real headers of a mail that was sent to that very account, and its sender.
- Seals are deleted after 30 days, with their claims.

A mail sent from another client (Thunderbird, a phone) has no seal: only the header counts for it.

## The mail that was already there

The sync writes the column for what it fetches from now on. For the last 30 days of what is already cached, a
background job per account reads the header block again, 50 messages at a time, newest first and INBOX first, paused
two seconds between batches and while the user is active, backing off when the provider refuses. A mail nothing can be
said about (gone from the server, or whose headers name no server) is written `false`, so the backlog drains. JMAP
accounts do not read the header block in order, so they stay `null`.

## The daily count

Once a day the API logs, per account (its id, never an address or a subject), how many mails were verified, not
verified and left unknown since the last line, and why (`ok`, `sealed`, `junk`, `unknown_server`, `no_header`,
`other_server`, `no_pass`, `not_aligned`, `imported`): `sender check, last day`. It exists so an administrator can see whether a
server gives what is needed, without anybody reading a mail.
