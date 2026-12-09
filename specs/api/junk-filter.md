# Junk filter API

The automatic junk filter moves new INBOX mail it is confident about to the account's Junk folder. This file
covers its settings, what it learned, its journal and the per-message verdict. Mounted at `/api/junk-filter`.
Every route needs a session (`401 { "error": "Not authenticated" }` otherwise). Errors are `{ "error": string }`.

Contract: `packages/contract/src/api/junk-filter.ts` (`junkFilterRoutes`). The filter is the engine's:
`packages/imap/src/antispam/` (features, model, store, the sync step `filterJunk`).

The old backend had a filter of its own (`backend/src/services/spamPipeline.js`, `spamModel.js`,
`routes/spam.js`), dropped by its migration `0082_drop_antispam`. This one is new: nothing of the old tables is
read, and the routes are new paths.

## Model

- **Off by default**, per user (`spam_settings`, no row: off, threshold `0.95`). When it is off, nothing is
  classified, nothing moves; marks still teach it (below), so turning it on later starts with what the user
  already marked.
- **When it runs.** Only on new mail of an incremental INBOX sync, after the block list and the inbox rules,
  on the sync's own IMAP connection (no extra connection). A message a rule matched is left alone (the user's
  rule wins), and so is the first sync of an account (it fills the cache, none of it is new). Run now of the
  rules does not run it.
- **What it reads.** The row the sync wrote: sender address, domain, display name, subject, Reply-To, To and
  Cc, List-Unsubscribe, attachments, Message-ID. Not the body: it is not fetched when mail arrives, and what
  the filter learns must be what it can see again.
- **Score.** A probability of junk from fixed heuristics (no Message-ID, a shouting subject, a display name
  holding another domain's address, a Reply-To elsewhere, mail not addressed to the account, a few scam words;
  a List-Unsubscribe header counts the other way) plus, once there are at least 10 examples of each kind, a
  naive Bayes over the learned tokens (the 15 strongest, each bounded, both kinds weighed equally whatever
  their numbers). Without enough examples the score starts near 5 %: the heuristics alone rarely pass a
  threshold.
- **Threshold.** New mail at or above it moves; `0.7` to `0.99`, default `0.95`.
- **Never moved**, whatever the score: a starred message, a sender among the user's own contacts (not the
  collected ones), a sender the user once marked "not spam", a reply to mail the account sent. Logged as
  spared.
- **The move** is the engine's checked MOVE (UID and Message-ID verified on the server, I6 guard): the same
  path as a rule's move. Nothing is ever deleted or expunged by the filter. A refused move leaves the message
  in INBOX and is journaled `move_failed`. With `IMAP_READ_ONLY` nothing moves and the verdict is journaled
  `read_only`. Mail moved to Junk is not announced (`new_messages` names only what stayed in INBOX), so it
  makes no sound or push.
- **Learning.** Only from the user: `mail.markSpam` and `mail.markHam` add the message as an example (keyed by
  Message-ID, or the row id without one); marking it the other way later moves its tokens to the other side;
  marking it again the same way changes nothing. `junkFilter.learnFromFolders` adds what the user already
  sorted. The filter's own verdicts never train it.
- **"Not spam" undoes a move.** `mail.markHam` moves the message back to INBOX (as before), learns it as ham,
  and marks the filter's journal entries for it `overturnedAt`. Its sender is then never moved again.
- **Journal.** `spam_log`: one entry per message the filter acted on (or would have, read-only, or failed to
  move), kept 90 days.

## junkFilter.getSettings

`GET /api/junk-filter/settings`. Session.

`200 { enabled, threshold, model: { spamExamples, hamExamples, minExamples, learned, lastLearnedAt } }`.
`minExamples` is 10; `learned` is true when both kinds have at least that many; `lastLearnedAt` is the last
time an example was added or changed, `null` without any.

## junkFilter.updateSettings

`PUT /api/junk-filter/settings`. Session. Body `{ enabled?: boolean, threshold?: number }`, nothing else.

- `400 { "error": "Invalid junk filter settings" }`: a field of the wrong type, a threshold outside
  `0.7`..`0.99`, or another field.
- `200`: the settings as `junkFilter.getSettings` answers them after the change. A missing field keeps its
  value. Turning it on does not learn anything by itself: the web asks `junkFilter.learnFromFolders` when the
  model has no example yet.

## junkFilter.learnFromFolders

`POST /api/junk-filter/learn`. Session. No body.

Adds examples from what the user already sorted, over all their accounts: the newest 500 messages of the Junk
folders as spam, the newest 500 INBOX messages at least 3 days old as ham (mail left in the inbox that long is
taken as wanted). A message already learned, or marked by the user, keeps its example.

- `200 { added: { spam, ham }, model }`: the examples this run added, and the model after it.
- `409 { "error": "Already learning" }`: a run of the same user is under way.

## junkFilter.forget

`DELETE /api/junk-filter/model`. Session.

Forgets every example and learned token of the user. The settings and the journal stay. `200`: the settings
as `junkFilter.getSettings` answers them.

## junkFilter.log

`GET /api/junk-filter/log?limit=`. Session. `limit` 1..200, default 50; `400 { "error": "Invalid limit" }`.

`200 { entries: [{ id, at, accountId, messageId, fromEmail, subject, score, outcome, folder, overturnedAt }] }`,
newest first. `messageId` is the row the filter acted on (`messages.id`), possibly gone since. `outcome`:
`moved` (to `folder`), `move_failed`, `read_only`.

## junkFilter.messageVerdict

`GET /api/junk-filter/messages/:id`. Session.

- `400 { "error": "Invalid message id" }`, `404 { "error": "Message not found" }` (not the user's, or gone).
- `200 { autoJunk: { score, at } | null }`: the newest `moved` entry of the journal for this message (by row,
  or by Message-ID on the same account, as the row may have been written again by the Junk folder's sync),
  when the user has not marked it "not spam" since; `null` otherwise. The web shows « Classé indésirable
  automatiquement » from it.
