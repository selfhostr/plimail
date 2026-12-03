# Categories API

Mail categories sort the INBOX into five tabs: `primary`, `newsletter`, `promotion`, `automated`,
`social`. This file covers Settings > Categories: the lists of social senders (category sources) and the
Recategorize button. The other category routes are with the mail routes: `mail.categoryCounts`, the
`category` filter of `mail.listMessages` and the `category` field of a message row in
`specs/api/mail-read.md`, `mail.setCategory` in `specs/api/mail-actions.md`, the `set_category` rule
action and `rules.setSenderCategory` in `specs/api/rules.md`. Mounted at `/api/categories`. Every route
needs a session (`401 { "error": "Not authenticated" }` otherwise). Errors are `{ "error": string }`.

Contract: `packages/contract/src/api/categories.ts` (`categoriesRoutes`). The classifier (which category
new mail gets, what Recategorize gives a row) is the engine's: `packages/imap/src/categories/`, reached
through `MailEngine.recategorize` and `MailEngine.invalidateCategories`.

Old paths below are in the old backend (`backend/src/...`); "front" paths are in `frontend/src/...`.

## Model

- `messages.category`: NULL (not chosen yet, shown as `primary`) or one of the five names. Stored in the
  database only, never as an IMAP keyword. A category the user or a rule chose is stored as itself,
  `primary` included, so a resync or Recategorize never changes it.
- Categorization is on for an account when its flag `email_accounts.categorization_enabled` or its owner's
  preference `categorizationEnabled` (`users.preferences`) is true. When it is off, new mail is not
  classified and Recategorize is refused; the lists and tabs still show what is stored.
- `category_list_sources` (old migration, unchanged): one row per source of social senders of a user.
  `source_type` is `manual` (one domain or one address), `builtin` (a named set of the engine,
  `BUILTIN_SOCIAL_SETS`: `social_networks`, `developer_platforms`) or `url` (an HTTPS list of domains,
  fetched into `resolved_domains`). Unique on `(user_id, source_type, value)`. `label` is at most 200
  characters. Mail from an enabled source's domain or address is filed `social`.
- **Cache.** The engine caches each account's switch and social domains for a minute. Every route that
  changes them (the source routes here, `auth.patchPreferences` with `categorizationEnabled`,
  `accounts.update` with `categorization_enabled`) calls `MailEngine.invalidateCategories(userId)` after
  the write, so the next sync reads them again. Old: `invalidateSocialDomainCache(userId)`.
- **Shadow run.** Nothing here touches IMAP: sources are rows, Recategorize writes `messages.category` only.

## categories.listSources

`GET /api/categories/sources`. Session.

`200 { "sources": Source[], "builtinSets": string[] }`. `sources`: the user's rows, ordered by
`source_type` then `created_at`, each `{ id, source_type, value, label, enabled, domain_count,
last_fetched_at, fetch_ok, fetch_error, created_at }`. `domain_count` is the number of
`resolved_domains`, `null` when there are none (never fetched, or an empty list: Postgres
`array_length` of an empty array). `builtinSets`: the names of the built-in sets, in the engine's order.

Front: Settings > Categories (`AdminPanel.jsx` l. 4040) maps both arrays; a set already in `sources`
(`source_type` `builtin`, same `value`) shows as added. `domain_count` is shown for URL sources when not
null.

Source: `backend/src/routes/categories.js` l. 71-82.

## categories.addSource

`POST /api/categories/sources`. Session. Body `{ sourceType, value, label? }`.

Checks, in order, each `400`:

1. `sourceType` not `manual`, `builtin` or `url`: `Invalid sourceType`.
2. `value` missing, not a string or blank: `value is required`. `value` is then trimmed and lowercased
   (a URL too). New: longer than 2048 characters: `value is too long` (the old backend had no cap).
3. `manual`: neither an address (`local@domain.tld`) nor a domain (`domain.tld`), lowercase ASCII letters,
   digits, dots and hyphens, a TLD of two letters or more: `Invalid domain or email address`.
4. `builtin`: not a set name: `Unknown built-in set: <value>`. Only own names count (`constructor` is not a
   set).
5. `url`: not a URL: `Invalid URL`; not `https:`: `URL must use HTTPS`; a host that is private, local or
   resolves to a private address: `URL host not allowed`. New: the user already has 50 other URL sources:
   `Too many URL sources (max 50)` (the old backend had no cap; each holds up to 512 KB of domains).
   New, `manual` and `builtin`: the user already has 5000 other manual and built-in sources (the same
   type and value re-added does not count): `Too many sources (max 5000)` (the old backend had no cap; the
   engine loads them all each time it classifies).
6. New: `label` not a string, or longer than 200 characters after trimming: `Invalid label` (the old
   backend answered 500).

New: a `url` source counts against the user's list fetch budget, shared with `categories.refreshSource`:
10 per minute, then `429 { "error": "Too many list fetches, try again in a minute" }` with `Retry-After`
(seconds) and nothing stored. The server does the fetching, so the old backend's unlimited adds and
refreshes let any user make it fetch public URLs at will.

Then the row is inserted with `label` trimmed (blank is `null`). An existing row with the same
`(user, sourceType, value)` is turned back on instead (`enabled = true`, label unchanged) and returned: the
answer is the same `201`. `invalidateCategories(userId)`.

`201 { "source": { id, source_type, value, label, enabled, last_fetched_at, fetch_ok, fetch_error,
created_at } }` (no `domain_count`). A unique violation racing the insert: `409 { "error": "This entry
already exists" }`.

`url` only: after the answer, the list is fetched in the background (as `categories.refreshSource`), its
outcome stored, then `invalidateCategories(userId)` again. A failure is stored in `fetch_error`, never
answered. At shutdown the background fetches and Recategorize runs get the mail drain's
budget while the engine still runs, then are aborted (a fetch that ends afterwards stores nothing) and
waited for at most 3 s before the pool closes.

Front: the three add forms (`AdminPanel.jsx` l. 4048-4083) append `source` and show the error text.

Source: `backend/src/routes/categories.js` l. 86-147, 16-23.

## categories.toggleSource

`PATCH /api/categories/sources/:id`. Session. Body `{ enabled: boolean }`.

`enabled` not a boolean: `400 { "error": "enabled must be boolean" }`. Not the user's source, or `id` not
a UUID: `404 { "error": "Source not found" }` (the old backend answered 500 for a non-UUID). Then
`invalidateCategories(userId)` and `200 { "source": { id, source_type, value, label, enabled,
last_fetched_at, fetch_ok, fetch_error } }` (no `domain_count`, no `created_at`).

Front: the switch of a row replaces the row with `source`; an error goes to the message box.

Source: `backend/src/routes/categories.js` l. 151-165.

## categories.deleteSource

`DELETE /api/categories/sources/:id`. Session.

Not the user's source, or not a UUID: `404 { "error": "Source not found" }`. Else the row is deleted,
`invalidateCategories(userId)`, `200 { "ok": true }`. Mail already filed `social` keeps its category.

Front: the delete button (after a confirm) drops the row; an error goes to the message box.

Source: `backend/src/routes/categories.js` l. 169-178.

## categories.refreshSource

`POST /api/categories/sources/:id/refresh`. Session.

Not the user's source, or not a UUID: `404 { "error": "Source not found" }`. Not a `url` source:
`400 { "error": "Only URL sources can be refreshed" }`. New: past the list fetch budget (10 per minute,
shared with `categories.addSource`): `429 { "error": "Too many list fetches, try again in a minute" }` with
`Retry-After`. Else the list is fetched now (the request waits):

- HTTPS only, every hop and redirect checked against private addresses (the host check is done again, the
  URL was stored long ago), at most 3 redirects, 8 s in all, at most 512 KB.
- Each line: a `#` comment is dropped, the rest trimmed and lowercased; kept when it is a domain (same
  pattern as a manual domain) of at most 253 characters.
- The row gets `resolved_domains` (empty on failure), `last_fetched_at = now()`, `fetch_ok`, `fetch_error`.
  `invalidateCategories(userId)`.

`200 { "ok": true, "domainCount": number, "error": string | null }`: a failed fetch is still `200`, with
`domainCount: 0` and the reason: `HTTP <status>`, `Response too large (max 512 KB)`, `Request timed out`,
`URL host not allowed`, or the network error's text.

Front: `AdminPanel.jsx` l. 4100-4108 sets `domain_count` and shows `error`, or the count.

Source: `backend/src/routes/categories.js` l. 182-202, 25-67.

## categories.recategorize

`POST /api/categories/recategorize/:accountId`. Session.

`404 { "error": "Account not found or categorization not enabled" }` when the account is not the user's,
`accountId` is not a UUID, or categorization is off for it (see Model). Else `202 { "ok": true }` at once,
and `MailEngine.recategorize(accountId)` runs in the background: every live row of the account with no
category (NULL) gets what the row alone says (a social source's domain, else the bulk verdict); rows with a
category are left as they are. Database only, no IMAP. Its outcome is logged (rows examined), never sent
to the browser. A second call for the same account while one runs joins it (`202`, nothing more started).
If the engine answers `null` (categorization turned off between the check and the run), it is logged.

Front: the Recategorize button (`AdminPanel.jsx` l. 4110-4118) shows a success text on `202`, the error
text otherwise. Only accounts with categorization on are offered.

Source: `backend/src/routes/categories.js` l. 206-229; `backend/src/services/categorizer.js`
(`backfillCategories`).
