# Inbox rules and block list API

Inbox rules file, flag, categorize or forward new INBOX mail; the block list sends the mail of chosen
addresses to Trash. This file covers the routes the frontend calls (Settings > Rules, Settings > Block
list, the message menus "Create rule", "Block sender" and "Always for this sender") and one route of the
new backend, `rules.test`, which the frontend does not call. Mounted at `/api/rules` and
`/api/block-list`. Every route needs a session (`401 { "error": "Not authenticated" }` otherwise).
Errors are `{ "error": string }`; an unexpected failure is `500 { "error": "Failed to <verb> ..." }` with
the text of each route below.

Contract: `packages/contract/src/api/rules.ts` (`rulesRoutes`, `blockListRoutes`). The engine side (what a
rule does to a message, when it runs on new mail, idempotence, forwards) is `packages/imap/src/rules/`
(PR #87); its behaviour comment in `evaluate.ts` is the spec of evaluation. The routes reach it through
the `RulesRunner` of `apps/api/src/rules/runner.ts`.

Old paths below are in the old backend (`backend/src/...`); "front" paths are in `frontend/src/...`.

## Model

Tables `inbox_rules` (migration 0010), `block_list` (0013) and `inbox_rule_forwards` (0039), unchanged.

- A rule row: `{ id, user_id, account_id, name, enabled, stop_processing, priority, condition_logic,
  conditions, actions, created_at, updated_at }`, every column, as the routes answer it. `account_id` null
  means "every account of the user". `name` is at most 255 characters. `condition_logic` is `AND` or `OR`.
- A condition: `{ field, operator?, value?, headerName? }`. Fields: `from`, `to`, `subject`, `body`,
  `header` (needs `headerName`), `has_attachment` (no value), `read_status` (`read` or `unread`). Operators:
  `contains`, `not_contains`, `equals`, `starts_with`, `ends_with`, `regex`. Conditions are stored as sent,
  after the checks below; a condition the engine does not know never matches.
- An action: `{ type, value? }`. Types: `move` (value: folder path), `archive`, `delete` (to Trash, never an
  expunge), `forward` (value: one address), `mark_read`, `star`, `set_category` (value: one of `primary`,
  `newsletter`, `promotion`, `automated`, `social`), `notify`.
- Order: rules run by `priority` ascending, then `created_at`. The front shows them in that order.
- A block list row: `{ id, user_id, email_address, created_at }`. `email_address` is trimmed and
  lower-cased, unique per user. It is compared whole with the From address of new mail.

### Validation

The same checks on create, update and the unsaved rule of `rules.test`, in this order; the first problem
answers `400` with its message:

1. `conditions` or `actions` is not an array: `conditions and actions must be arrays` (the route's schema
   answers this case).
2. More than 20 conditions: `A rule may have at most 20 conditions` (also from the route's schema). Per
   condition, in order: not an object or no string `field`: `Each condition must have a valid field`;
   `from`, `to`, `subject`, `body` or `header` with a blank value: `Condition value cannot be empty`;
   `header` with a blank `headerName`: `Header name is required for header conditions`; `read_status` with
   a value other than `read` / `unread`: `Read status condition must be "read" or "unread"`; operator
   `regex` with a pattern longer than 200 characters: `A regex pattern may have at most 200 characters`;
   `regex` with a pattern that is invalid or can backtrack exponentially:
   `Regex pattern is invalid or too complex (possible catastrophic backtracking)`.
3. Actions are normalized first: entries that are not objects or have no string `type` are dropped; only
   the first destination (`move`, `archive`, `delete`), the first `forward`, the first `set_category` and
   the first `notify` are kept; `move` and `forward` values are trimmed.
4. Per kept action: `set_category` with an unknown category: `Set category action requires one of:
   primary, newsletter, promotion, automated, social`; `forward` whose value is not one plain address
   (`local@domain.tld`, no space, `<>(),;:`, CR, LF or NUL): `Forward action requires one valid email
   address`.
5. A rule for every account (`accountId` empty) loses its `move` actions silently: a folder path only means
   something on one account. The UI already hides `move` there.

6. On create and update of an enabled rule (`enabled` not `false`), the distinct regex patterns (operator
   `regex`, non-blank value, compared as written) of the user's enabled rules, this rule's included and the
   rule being updated counted once with its new conditions, may not exceed 100:
   `A user may have at most 100 regex conditions across enabled rules`. Identical patterns count once.
   Disabling a rule, deleting one and saving a disabled rule are always allowed. The check is not
   atomic, so two simultaneous saves can overshoot; the engine ignores patterns beyond 100 per run anyway.
   Not applied to the unsaved rule of `rules.test`. There is no import or duplicate route.
   Difference with the old backend, on purpose: it had no cap (the engine of this server stops at 100
   distinct patterns per run and logs `too_many`). No conformance fixture comes near 100.

An empty `conditions` array is accepted (the rule then never matches); the form refuses it before sending.

Source: `backend/src/routes/rules.js` l. 10-91, `backend/src/services/inboxRules.js` l. 24-46, 445;
front `components/AdminPanel.jsx` l. 5744-5760, 5800-5825.

## Effects

- **New mail.** After an incremental sync of INBOX inserts rows, the engine runs the block list, then the
  user's enabled rules for that account and for every account, on those rows only. A blocked sender goes
  to Trash and skips the rules. Forwards go out before any destination; mark_read / star change the flags,
  set_category the row's `category`; the first destination that succeeds wins. Filed and silenced mail is
  not alerted; `notify` alerts for mail filed elsewhere. Nothing is applied with `IMAP_READ_ONLY`. See
  `packages/imap/src/rules/evaluate.ts` and PR #87.
- **Editing rules or the block list changes no message.** Only new mail, `rules.run` and
  `rules.setSenderCategory` act on mail.
- No WebSocket event, except `rules_run_complete` at the end of `rules.run` (`specs/ws.md`).
- Deleting a rule deletes its rows of `inbox_rule_forwards` (cascade); deleting an account deletes its
  rules (cascade); deleting a user deletes both lists.

Source: `backend/src/services/imapManager.js` l. 5136-5160, `backend/src/services/inboxRules.js` l. 153-445,
`backend/migrations/0010_inbox_rules.sql`, `0013_block_list.sql`, `0039_inbox_rule_forwards.sql`.

## rules.list

`GET /api/rules`. Session.

`200`: array of the user's rule rows, by `priority` then `created_at` ascending; `[]` for none.
`500 { "error": "Failed to load rules" }`.

Front: Settings > Rules (`AdminPanel.jsx` l. 5699) stores the array as is and maps over it. It reads `id`,
`name`, `enabled`, `account_id`, `condition_logic`, `conditions`, `actions`, `stop_processing`.

Source: `backend/src/routes/rules.js` l. 93-104.

## rules.create

`POST /api/rules`. Session. Body `{ name?, accountId?, conditionLogic?, conditions: [], actions: [],
enabled?, stopProcessing? }`.

- Checks: see [Validation](#validation). `name` longer than 255 characters: `400 A rule name may be at most 255 characters` (the old backend failed
  with 500).
- `accountId` set and not one of the user's accounts (or not a UUID): `403 { "error": "Account not found" }`.
- A `move` whose folder is not among the account's known folders: `400 { "error": "Move destination
  folder not found for this account" }`. When the account has no folder rows yet, any path is accepted.
- Stored: `name` (`''` when missing), `account_id` (null when empty), `enabled` (true unless `false`),
  `stop_processing` (`!!stopProcessing`: any truthy value), `condition_logic` (`OR` only for exactly `OR`, else `AND`),
  `conditions` as sent, the normalized actions, and `priority` = the number of rules the user has, so the
  new rule goes last.
- `201` the new row. `500 { "error": "Failed to create rule" }`.

Front: the rule form (`AdminPanel.jsx` l. 5828) appends the answer to the list; on error it shows its own
`admin.rules.errorSave` text. Also reached from "Create rule" in the message menu, which opens the form
pre-filled.

Sharp edge: priorities are not renumbered after a delete, so two rules can share a priority; the creation
date then decides.

Source: `backend/src/routes/rules.js` l. 323-381.

## rules.update

`PUT /api/rules/:id`. Session. Same body as `rules.create`.

Same checks, then every field is replaced as in create (a missing `name` becomes `''`, a missing `enabled`
becomes true). `priority` and `created_at` are kept; `updated_at` is now. `200` the row. Not the user's rule,
or an id that is not a UUID: `404 { "error": "Rule not found" }`. `500 { "error": "Failed to update rule" }`.

Front: the form (l. 5831) replaces the row with the answer; the enable switch (l. 5778) sends the whole rule
back with `enabled` flipped and swallows an error.

Source: `backend/src/routes/rules.js` l. 383-436.

## rules.delete

`DELETE /api/rules/:id`. Session.

`200 { "ok": true }`. Not the user's rule, or not a UUID: `404 { "error": "Rule not found" }`.
`500 { "error": "Failed to delete rule" }`. The forward ledger rows of the rule go with it.

Front: the delete button (l. 5793) drops the row on success, swallows an error.

Source: `backend/src/routes/rules.js` l. 438-450.

## rules.reorder

`PATCH /api/rules/reorder`. Session. Body `{ ids: string[] }`, the new order.

- `ids` not an array: `400`.
- Every id must be one of the user's rules, and each one only once: otherwise `403 { "error": "One or more
  rules not found" }` and nothing changes (an id that is not a UUID counts as not found).
- Each listed rule gets `priority` = its index. Rules not listed keep theirs. Done in one transaction.
- `200 { "ok": true }`. `500 { "error": "Failed to reorder rules" }`.

Front: drag to reorder (l. 5850) sends the whole list and restores the local order on error.

Source: `backend/src/routes/rules.js` l. 452-472.

## rules.run

`POST /api/rules/run`. Session. Body `{ accountId? }` (the front sends `{}`: every account).

Runs the rules now on mail already in INBOX ("Run rules now").

- `accountId` set and not one of the user's accounts: `404 { "error": "Account not found" }`.
- No rules engine in this server (no `RulesRunner` wired): `503 { "error": "Rules cannot run on this
  server yet", "code": "rules_unavailable" }`. New backend only, until main.ts sets `deps.rules =
  createEngineRulesRunner(engine)` (`apps/api/src/rules/runner.ts`: `MailEngine.applyInboxRules` with
  `skipBlockList`, and the engine package's `planMessage` and `isUnsafePattern`).
- A run of this user already going on: `409 { "error": "Rules are already running" }`. One run per user.
- Otherwise `202 { "ok": true, "started": true }` at once; the run goes on in the background (a large
  mailbox takes minutes, past any proxy timeout). For each account in turn: skipped when the user has no
  enabled rule for it; otherwise its INBOX rows (not deleted) in batches of 500, by id, go through the
  engine's rules as new mail does, **without the block list**, as the old "run now"
  (`RulesRunner.applyToInbox` with `skipBlockList: true`, the engine's `applyInboxRules` of #141). One
  account failing is logged and the others go on. An account fails when the engine throws or says the
  rules did not run at all (`status: 'not_run'`: an error before any message was handled, such as a
  database timeout reading the rules, read-only mode with mail the rules would have moved, the account
  gone): a failure never reads as "nothing matched". Rows the engine reports as `skipped` (another run, the
  sync's screening or a second "run now", was handling them) count neither as looked at nor as matched.
- At the end, to the user's sockets: `rules_run_complete` with `ok: true, processed, matched` (`processed`
  = rows looked at, `matched` = rows that left INBOX), or `ok: false` if the run itself or any account
  failed.

Differences with the old backend, on purpose:

- The engine re-reads each row and acts at most once per message (forward ledger, identity checks before a
  move), so running twice is safe.

Front: Settings > Rules "Run now" (l. 5677) shows a spinner until `rules_run_complete`; an error answer
shows its text (`runError`).

Source: `backend/src/routes/rules.js` l. 106-149, 242-321; `backend/src/routes/rules.run.test.js`; front
`hooks/useWebSocket.js` l. 312-325.

## rules.test

`POST /api/rules/test`. Session. Body `{ messageId, ruleId?, rule? }`. **New route**, not in the old
backend and not called by the frontend: a dry run for tooling and a later UI.

Answers what the block list and the rules would do to one message of the user, without applying anything:

- `rule` (the form's `conditionLogic`, `conditions`, `actions`, `stopProcessing`): that unsaved rule alone,
  checked as on create (`400` with the same messages); its id in the answer is `draft`.
- else `ruleId`: that saved rule alone, even if disabled. Not the user's: `404 { "error": "Rule not found" }`.
- else: every enabled rule of the user for the message's account, in order, as new mail would see them.
- The block list is always looked at (`blocked`).
- `messageId` not one of the user's messages: `404 { "error": "Message not found" }`.
- No rules engine wired: `503 { "code": "rules_unavailable" }`, as `rules.run`.

`200 { messageId, blocked, matched: [ruleId], forwards: [{ ruleId, recipient }], markRead, star, category,
notify, destinations: [{ kind: "move", folder } | { kind: "archive" } | { kind: "trash" }] }`. A `body`
condition sees the stored text only (empty before the body was fetched); a `header` condition sees the
headers the row keeps (message-id, subject, in-reply-to, references, list-unsubscribe).

Source: none in the old backend; evaluation as in `packages/imap/src/rules/evaluate.ts` (`planMessage`).

## rules.setSenderCategory

`POST /api/rules/sender-category`. Session. Body `{ messageId, scope, category, name? }`.

"Always for this sender / domain" from a message's Categorize menu. Saves the choice as an ordinary rule for
every account, and recategorizes the matching INBOX mail at once.

- `messageId` not a UUID: `400 { "error": "Invalid message id" }`; `scope` not `sender` / `domain`:
  `400 { "error": "scope must be sender or domain" }`; unknown category: `400 { "error": "Invalid category" }`.
- Not the user's message: `404 { "error": "Message not found" }`. Its From address (trimmed, lower-cased)
  has no `@` inside, or a space: `422 { "error": "This message has no sender address to match" }`.
- The condition is `from equals <address>` (`sender`) or `from ends_with @<domain>` (`domain`); the one
  action is `set_category`. The name is `name` trimmed (at most 200 characters), else `<value> → <category>`.
- A rule for every account with exactly that one condition and one `set_category` action already exists:
  it is updated (action, name, enabled) instead of adding one (`created: false`). Otherwise a new rule
  goes first for a domain (priority below every rule) and last for a sender (above every rule), so an
  address wins over its domain (a later `set_category` overwrites an earlier one).
- Then every non-deleted INBOX message of the user's accounts whose From matches (whole address, or the
  address ending with `@domain`, without wildcards) gets the category; for a domain, senders that have
  their own enabled sender rule are left alone. `updated` counts them.
- `200 { ok: true, ruleId, created, scope, value, category, updated }`. `500 { "error": "Failed to save the
  sender category" }`.

Front: `utils/senderCategory.js` re-labels the loaded messages that match `value` and shows a notification;
an error shows `err.message`.

Source: `backend/src/routes/rules.js` l. 151-240; `backend/src/routes/rules.senderCategory.test.js`.

## blockList.list

`GET /api/block-list`. Session.

`200`: array of the user's entries, newest first; `[]` for none. `500 { "error": "Failed to load block
list" }`.

Front: Settings > Block list (`AdminPanel.jsx` l. 6373) stores the array and maps over it; it reads `id` and
`email_address`.

Source: `backend/src/routes/blockList.js` l. 8-19.

## blockList.add

`POST /api/block-list`. Session. Body `{ emailAddress }`.

- `emailAddress` missing, not a string or blank: `400 { "error": "emailAddress is required" }`. Longer than
  500 characters: `400` (the old backend failed with 500). The address is not checked further.
- Stored trimmed and lower-cased. Already there: nothing changes and the existing row is answered.
- `201` the row, in both cases. `500 { "error": "Failed to add to block list" }`.
- Mail already received is not touched; new mail from that address goes to Trash (see [Effects](#effects)).

Front: the Settings form (l. 6385) puts the answer first in the list (a repeat shows the address twice until
the next load); "Block sender" in the message menus (`MessagePane.jsx` l. 1173, `MessageList.jsx` l. 2488)
shows a notification, or an error notification.

Source: `backend/src/routes/blockList.js` l. 21-43.

## blockList.remove

`DELETE /api/block-list/:id`. Session.

`200 { "ok": true }`. Not the user's entry, or not a UUID: `404 { "error": "Entry not found" }`.
`500 { "error": "Failed to remove from block list" }`.

Front: Settings (l. 6397) drops the row on success, swallows an error.

Source: `backend/src/routes/blockList.js` l. 45-57.

## Forwarding to a new address

`rules.create` and `rules.update` with a `forward` action to an address that no rule of the user has yet (without
case or `+tag`), and that is not one of the user's own account or alias addresses, need a fresh
re-authentication: `currentPassword` in the body, or a sign-in of the last 10 minutes. Otherwise `403 {
"code": "reauth_required" }` (or `wrong_password`, `429 rate_limited`), and nothing is stored. Each new target
stored writes an `auth_events` row `mail_forward_added`. Same rule as for server filters:
specs/api/sieve.md#forwarding-to-a-new-address.

Source: new.
