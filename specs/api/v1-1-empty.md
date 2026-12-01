# V1.1 and removed routes the frontend still calls

The frontend ships unchanged, so it keeps calling routes of features that are not in V1 (`docs/PLAN.md`):
V1.1 features (rules, sieve, categories, block-list, pgp, contact-groups, api-tokens, integrations, oauth,
sender-favicons, mail-transfer, backup) and removed features (ai, secure-messages, diagnostics). This file
lists every such call found in `frontend/src/utils/api.js`, the raw `fetch` calls in `frontend/src`, and the
components that read the answers, and fixes the smallest answer the frontend accepts without an error screen
or a broken page. It feeds issue #19. Contract: `packages/contract/src/api/v1-1-empty.ts`.

Old paths below are in the old backend (`backend/src/...`); "front" paths are in `frontend/src/...`.

## Rules for every route here

1. **Never 500, never an unrouted 404 from the framework.** Every route listed here exists and answers as
   written, with the same CSRF and session behaviour as the real one (`401 { "error": "Not authenticated" }`
   without a session, except where a route is marked "No session").
2. **Reads answer empty.** The shape is the old shape with nothing in it, because the screens map over the
   fields without a guard (`setRules(data)` then `.map`). Wrong shape (a bare `{}` for a list) breaks the screen.
3. **Writes answer `404`** with `{ "error": "Not available in this version", "code": "not_available" }`.
   The frontend's `request()` turns any non-OK answer into `Error(error)` carrying `status` and `code`, and
   every call site here is inside a `try` or `.catch` that shows the text or ignores it. The exceptions are
   marked in each route (`409` for `pgp.addKey`, `403` for `apiTokens.create`, `302` for the browser
   navigations, `200` empty for the two real PGP routes).
4. **Nothing is stored.** No table, no migration, no event, no background job.
5. A `404` with a JSON body is deliberate for writes: it is not the framework's HTML 404, so the frontend
   can read the message.

`ErrorBody` plus `code: "not_available"` is the `NotAvailable` schema in the contract.

## Routes that are not empty

Two PGP routes look V1.1 but are used by a V1 screen, so V1 must implement them:

- `pgp.kdf` (`GET /api/pgp/kdf`): a stable per-user salt. Without it the **password change** (a V1 auth
  feature) cannot run, `PasswordChangeSection` fetches it unconditionally.
- `pgp.verifyPassword` (`POST /api/pgp/verify-password`): the password change asks it first. It is a plain
  check of the user's current password against the auth store, with the login rate limiter.

This is a decision for Theroxat: either implement these two in the auth package (same checks as login), or
keep them here. Everything else PGP is empty.

`pgp.addKey` answers `409`, not `404`, to stop the browser from generating a key pair at every login: see
its entry. This depends on the default preference `pgpAutoKeys: true` and on `kdf` being implemented.

## Gating already done by the frontend

Several features are off until the user turns them on, so their routes are called rarely: categories
(`categorizationEnabled` preference or the account flag `categorization_enabled`), sender favicons
(`senderFavicons` preference), PGP encryption (needs own keys), the AI controls (need `ai.status.enabled`),
Sieve (needs `supported`). Settings tabs for rules, block list, categories, API tokens, server filters,
vacation, PGP, email providers, AI, secure messages and backup are still listed by the frontend, since the
server cannot hide them; they open on their empty or error state as described below.

## Other calls found, not in this file

`/api/health`, `/api/update` and `/api/version` (`BackupSettings.jsx` l. 59, `Sidebar.jsx` l. 563,
`AdminPanel.jsx` l. 5566) and `/api/contacts/photo`, `/api/contacts/gravatar` (`utils/senderAvatar.js`) belong to
other specs. `/api/mail/messages/:id/raw.eml` (used by the PGP reader) belongs to the mail-read spec.

## rules.list

`GET /api/rules`. Session.

**V1.1-empty.** `200` `[]`.

Front: Settings > Rules (`AdminPanel.jsx` l. 5699) does `setRules(data)` and maps over it: it must be an array. On error the list stays empty and loading ends.

Source: `backend/src/routes/rules.js` l. 93-104.

## rules.create

`POST /api/rules`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: The rule form (`AdminPanel.jsx` l. 5828) shows its own fixed `admin.rules.errorSave` text (not the server text); the rule is not added. Also reached from the message context menu "Create rule" which opens Settings > Rules pre-filled.

Source: `backend/src/routes/rules.js` l. 323.

## rules.update

`PUT /api/rules/:id`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: The form (l. 5831) shows `admin.rules.errorSave`; the enable switch (l. 5778) swallows the error and the rule keeps its state. Only reachable for a listed rule, so never in practice.

Source: `backend/src/routes/rules.js` l. 383.

## rules.delete

`DELETE /api/rules/:id`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Delete button (l. 5793) swallows the error and the row stays; only reachable for a listed rule, so never in practice.

Source: `backend/src/routes/rules.js` l. 438.

## rules.reorder

`PATCH /api/rules/reorder`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Drag to reorder (l. 5850): the local order is restored on error; only reachable with two or more rules, so never in practice.

Source: `backend/src/routes/rules.js` l. 452.

## rules.run

`POST /api/rules/run`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Run rules now (l. 5680): `runError` shows the error text, the spinner stops.

Source: `backend/src/routes/rules.js` l. 106.

## rules.setSenderCategory

`POST /api/rules/sender-category`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Message list "Always for this sender" (`utils/senderCategory.js`): an error notification, nothing changes.

Source: `backend/src/routes/rules.js` l. 156.

## blockList.list

`GET /api/block-list`. Session.

**V1.1-empty.** `200` `[]`.

Front: Settings > Block list (`AdminPanel.jsx` l. 6373): `setEntries(data)` then `.map`; must be an array.

Source: `backend/src/routes/blockList.js` l. 8-19.

## blockList.add

`POST /api/block-list`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Body `{ emailAddress }`. Settings form (l. 6385): shows `blockList.errorAdd`. The message context menu "Block sender" (`MessagePane.jsx` l. 1170, `MessageList.jsx` l. 2485) shows an error notification.

Source: `backend/src/routes/blockList.js` l. 21.

## blockList.remove

`DELETE /api/block-list/:id`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Settings (l. 6397): error swallowed, the row stays.

Source: `backend/src/routes/blockList.js` l. 45.

## categories.listSources

`GET /api/categories/sources`. Session.

**V1.1-empty.** `200` `{ "sources": [], "builtinSets": [] }`.

Front: Settings > Categories (`AdminPanel.jsx` l. 4040) destructures `{ sources, builtinSets }` and maps both: both keys must be arrays.

Source: `backend/src/routes/categories.js` l. 71-84.

## categories.addSource

`POST /api/categories/sources`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Body `{ sourceType, value }`; the add form (l. 4054-4077) shows the error text (`addError`).

Source: `backend/src/routes/categories.js` l. 86.

## categories.toggleSource

`PATCH /api/categories/sources/:id`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: The error text is shown in the message box of the tab (`setMsg`); only for a listed source, so never called.

Source: `backend/src/routes/categories.js` l. 151.

## categories.deleteSource

`DELETE /api/categories/sources/:id`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Error text in the message box; only for a listed source, so never called.

Source: `backend/src/routes/categories.js` l. 169.

## categories.refreshSource

`POST /api/categories/sources/:id/refresh`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only for a listed source: never called.

Source: `backend/src/routes/categories.js` l. 182.

## categories.recategorize

`POST /api/categories/recategorize/:accountId`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: The Recategorize button (`AdminPanel.jsx` l. 4114) shows the error text in the message box.

Source: `backend/src/routes/categories.js` l. 206.

## categories.aiClassify

`POST /api/categories/ai-classify/:messageId`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only offered when the AI status is enabled (`MessagePane.jsx` l. 1918), which it never is in V1: never called.

Source: `backend/src/routes/categories.js` l. 235.

## categories.counts

`GET /api/mail/category-counts`. Session.

**V1.1-empty.** `200` `{ "counts": {}, "totals": {} }`.

Front: Inbox tab badges (`MessageList.jsx` l. 329, 2538; `MessagePane.jsx` l. 1187). Only called when categorization is active: the user preference `categorizationEnabled` or the account flag `categorization_enabled`, both false by default. The answer feeds `setCategoryCounts(d.counts || {}, d.totals || {})`, so both objects must exist. Query: optional `accountId`. The route belongs to the mail router; only its empty form is pinned here.

Source: `backend/src/routes/mail.js` l. 2530-2570.

## categories.setMessageCategory

`PATCH /api/mail/messages/:id/category`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Body `{ category }`. Message list and pane (`MessageList.jsx` l. 2529, `MessagePane.jsx` l. 1184): the optimistic change is rolled back and `console.error` logs it. Belongs to the mail router; only its refusal is pinned here.

Source: `backend/src/routes/mail.js` l. 2572.

## sieve.status

`GET /api/sieve/:accountId`. Session.

**V1.1-empty.** `200` `{ "supported": false, "reason": "unreachable" }`.

Front: Settings > Server filters and > Vacation (`ServerFiltersSection.jsx` l. 242, `VacationSection.jsx` l. 68). With `supported: false` both screens show the "unsupported" pill and `reasonText(reason)`: `oauth`, `no_starttls`, `tls_failed` and `no_plain` have their own text, any other value (use `unreachable`) reads as "server unreachable". The forms and every other sieve call are hidden. A non-200 answer shows `loadError` instead, which is also acceptable but noisier. `:accountId` is not checked.

Source: `backend/src/routes/sieve.js` l. 65-92.

## sieve.getScript

`GET /api/sieve/:accountId/scripts/:name`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Unreachable while `supported` is false.

Source: `backend/src/routes/sieve.js` l. 94.

## sieve.check

`POST /api/sieve/:accountId/check`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Unreachable while `supported` is false.

Source: `backend/src/routes/sieve.js` l. 106.

## sieve.saveRules

`PUT /api/sieve/:accountId/rules`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Unreachable while `supported` is false.

Source: `backend/src/routes/sieve.js` l. 162.

## sieve.saveVacation

`PUT /api/sieve/:accountId/vacation`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Unreachable while `supported` is false.

Source: `backend/src/routes/sieve.js` l. 192.

## sieve.saveScript

`PUT /api/sieve/:accountId/scripts/:name`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Unreachable while `supported` is false.

Source: `backend/src/routes/sieve.js` l. 216.

## sieve.setActive

`POST /api/sieve/:accountId/active`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Unreachable while `supported` is false.

Source: `backend/src/routes/sieve.js` l. 230.

## pgp.listKeys

`GET /api/pgp/keys`. Session.

**V1.1-empty.** `200` `{ "keys": [] }`.

Front: Loaded once per page by `loadOwnKeys()` (`utils/pgpOwnKeys.js`, `r.keys || []`): composer, reader, unlock prompt, password change, Settings > PGP, and the background auto-key hook. Sent with `Cache-Control: no-store` in the old backend.

Source: `backend/src/routes/pgp.js` l. 30-33.

## pgp.addKey

`POST /api/pgp/keys`. Session.

**V1.1-empty.** `409` `{ "error": "Not available in this version", "code": "not_available" }` (see below).

Front: Body `{ armoredPrivate, armoredPublic, accountId, protection, auto }`. **Answer 409, not 404.** Once a user has signed in, the browser derives a key secret (`GET /api/pgp/kdf`) and, with the default preference `pgpAutoKeys: true`, generates an OpenPGP key for each of their addresses and posts it (`hooks/usePgpAutoKeys.js`, `utils/pgpKeys.js` `ensureAutoKeys`). Any error other than 409 is logged and the address is retried at every effect run (each run generates a key pair, which is CPU work). A 409 is read as "a key for this address already exists elsewhere": the address is marked settled for the page and the key list is reloaded once (it stays empty). Settings > PGP "Add key" shows the error text.

Source: `backend/src/routes/pgp.js` l. 35.

## pgp.setProtection

`PUT /api/pgp/keys/protection`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Body `{ keys }`. Only sent by a password change when the user has own keys, which is never the case with an empty key list.

Source: `backend/src/routes/pgp.js` l. 45.

## pgp.markStale

`PATCH /api/pgp/keys/:id`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Body `{ stale }`. Only sent for an existing key: never called.

Source: `backend/src/routes/pgp.js` l. 88.

## pgp.removeKey

`DELETE /api/pgp/keys/:id`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only sent for an existing key: never called.

Source: `backend/src/routes/pgp.js` l. 95.

## pgp.kdf

`GET /api/pgp/kdf`. Session.

**V1 route, not empty.** `200` `{ "salt": "q83vEjRWeJq83vEjRWeJqw==" }`.

Front: **Not empty, V1 must implement it.** Returns the user's stable key-derivation salt: base64 of at least 16 random bytes, created on first call, stored per user and never changed afterwards. The login page (`LoginPage.jsx` l. 97) fetches it in the background (a failure is only a console warning and means no key secret), but the password change (`PasswordChangeSection.jsx` l. 94-98, `utils/pgpPasswordChange.js` l. 51) calls it unconditionally and fails the whole change if it does not answer. Old backend: `Cache-Control: no-store`.

Source: `backend/src/routes/pgp.js` l. 55-63.

## pgp.verifyPassword

`POST /api/pgp/verify-password`. Session.

**V1 route, not empty.** `200` `{ "ok": true, "hasPassword": true }`.

Front: **Not empty, V1 must implement it.** Body `{ password: string }` (1 to 1024 chars, else `400 password is required`). Answers `{ ok, hasPassword }`: `ok` is whether the password is the signed-in user's account password; `hasPassword` is false (and `ok` false) for an SSO-only user with no local password. A wrong password counts as a failed sign-in against the login limiter, same budget as the login form (keyed by lowercase username and IP), `429 { error, code: "rate_limited" }` with `Retry-After` when exhausted; a right one resets it. The password change screen (`PasswordChangeSection.jsx` l. 94) calls it first and aborts with "wrong password" if `ok` is false: a 404 here would make changing the password impossible.

Source: `backend/src/routes/pgp.js` l. 71-86.

## pgp.listKeyring

`GET /api/pgp/keyring`. Session.

**V1.1-empty.** `200` `{ "keys": [] }`.

Front: Settings > PGP (`PgpSettingsSection.jsx` l. 525) loads keys and keyring together; `.keys` must be an array.

Source: `backend/src/routes/pgp.js` l. 101-104.

## pgp.addToKeyring

`POST /api/pgp/keyring`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Import of a public key from the settings screen or from a received key attachment: error text shown.

Source: `backend/src/routes/pgp.js` l. 106.

## pgp.setVerified

`PATCH /api/pgp/keyring/:fingerprint`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only for an existing keyring entry: never called.

Source: `backend/src/routes/pgp.js` l. 117.

## pgp.removeFromKeyring

`DELETE /api/pgp/keyring/:fingerprint`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only for an existing keyring entry: never called.

Source: `backend/src/routes/pgp.js` l. 125.

## pgp.lookup

`POST /api/pgp/lookup`. Session.

**V1.1-empty.** `200` `{ "results": { "ann@example.org": { "source": null, "keys": [] } } }`.

Front: Body `{ emails: string[] (at most 50, 320 chars each), local?: true }`, else `400`. The composer (`ComposeModal.jsx` l. 1548, `PgpSendPanel.jsx` l. 29) and the reader (`utils/pgpReader.js` `senderKeysFor`) read `results[<address>]` with `keys` and `source`. Answer one entry per requested address with no key: `{ source: null, keys: [] }`, keyed by the address exactly as sent and, if different, its lowercase form (the reader looks up the lowercase one, the composer the one it sent). Never set `error: true` (the composer reads it as a failed lookup and blocks encryption with an error, instead of "no key found").

Source: `backend/src/routes/pgp.js` l. 138-170.

## contactGroups.list

`GET /api/contact-groups`. Session.

**V1.1-empty.** `200` `{ "groups": [] }`.

Front: Contacts > Groups (`ContactGroups.jsx` l. 106): `setGroups(res.groups)`, must be an array. A failure shows `listError`.

Source: `backend/src/routes/contactGroups.js` l. 20-28.

## contactGroups.suggest

`GET /api/contact-groups/suggest`. Session.

**V1.1-empty.** `200` `{ "groups": [] }`.

Front: Query `q`. The composer recipient autocomplete (`ComposeModal.jsx` l. 396, `utils/groupRecipients.js`) merges `groups.groups` above the contact suggestions; it already tolerates a failure (`.catch(() => ({ groups: [] }))`), so this route is called on every recipient keystroke: answer empty rather than 404 to keep the console clean. The old backend answered empty for `q` shorter than 2 and `400 Query too long` above 100; V1.1 may answer empty for all.

Source: `backend/src/routes/contactGroups.js` l. 30-40.

## contactGroups.get

`GET /api/contact-groups/:id`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only for a listed group: never called.

Source: `backend/src/routes/contactGroups.js` l. 42.

## contactGroups.create

`POST /api/contact-groups`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Body `{ name }`. The "New group" form (`ContactGroups.jsx` l. 147, wrapped in `run`) shows the error text.

Source: `backend/src/routes/contactGroups.js` l. 51.

## contactGroups.rename

`PATCH /api/contact-groups/:id`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only for a listed group: never called.

Source: `backend/src/routes/contactGroups.js` l. 60.

## contactGroups.delete

`DELETE /api/contact-groups/:id`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only for a listed group: never called.

Source: `backend/src/routes/contactGroups.js` l. 69.

## contactGroups.addMembers

`POST /api/contact-groups/:id/members`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only for a listed group: never called.

Source: `backend/src/routes/contactGroups.js` l. 79.

## contactGroups.removeMember

`DELETE /api/contact-groups/:id/members/:contactId`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only for a listed group: never called.

Source: `backend/src/routes/contactGroups.js` l. 89.

## apiTokens.list

`GET /api/api-tokens`. Session.

**V1.1-empty.** `200` `{ "enabled": false, "reauth": "password", "expiryChoices": [], "maxTokens": 20, "tokens": [] }`.

Front: Settings > API tokens (`ApiTokensSection.jsx` l. 137). With `enabled: false` the card shows the "turned off" notice and no form; `tokens` must be an array, `expiryChoices` an array, `maxTokens` a finite number. `reauth` is `password`, `totp`, `totpSetup` or `oidc` (what confirms a new token); use `password`. The card also shows an admin switch that PATCHes the admin setting `api_tokens_enabled` (admin spec, out of V1): it will fail there, which leaves the card on "off".

Source: `backend/src/routes/apiTokens.js` l. 32-46.

## apiTokens.create

`POST /api/api-tokens`. Session.

**V1.1-empty.** `403` `{ "error": "API tokens are turned off on this server" }` (the old backend's own answer when tokens are off).

Front: The old backend already answers `403 { "error": "API tokens are turned off on this server" }` when tokens are disabled; keep that exact answer. The form is not shown while `enabled` is false.

Source: `backend/src/routes/apiTokens.js` l. 48-51.

## apiTokens.revoke

`DELETE /api/api-tokens/:id`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only for a listed token: never called.

Source: `backend/src/routes/apiTokens.js` l. 88.

## integrations.list

`GET /api/integrations`. Session, admin only.

**V1.1-empty.** `200` `{}`.

Front: Admin only (a non-admin keeps getting `403 { "error": "Admin access required" }`). Settings > Email providers (`AdminPanel.jsx` l. 2486) does `setConfigs(data || {})` and reads `data.microsoft` and `data.google` optionally: `{}` shows empty forms.

Source: `backend/src/routes/integrations.js` l. 104-117.

## integrations.status

`GET /api/integrations/status`. Session.

**V1.1-empty.** `200` `{ "microsoft": { "configured": false, "builtinApp": false, "builtinAppShipped": false, "personalAccounts": false, "personalVia": null, "workAccounts": false, "workRedirect": false, "personalRedirect": false }, "google": { "configured": false, "signIn": false, "envRedirectUri": false } }`.

Front: Any signed-in user. Read at account creation (`AdminPanel.jsx` l. 200, 814) and by the sign-in-again dialog (`SignInAgainDialog.jsx` l. 32). With nothing configured the add-account screen offers the app-password form for Gmail and Microsoft instead of the provider sign-in. The front reads `microsoft.builtinAppShipped`, `personalAccounts`, `workAccounts`, `workRedirect`, `configured`, `google.signIn`, `google.configured`, `google.envRedirectUri`; every one false. Both objects are always present (the front also tolerates `{}`).

Source: `backend/src/routes/integrations.js` l. 130-160.

## integrations.save

`POST /api/integrations/:provider`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Body is the provider form. The form shows `common.error` with the server text (`AdminPanel.jsx` l. 2514; a `code` of `redirect_uri_required` has its own text).

Source: `backend/src/routes/integrations.js` l. 176.

## integrations.delete

`DELETE /api/integrations/:provider`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only for a configured provider: never called.

Source: `backend/src/routes/integrations.js` l. 217.

## integrations.setMicrosoftBuiltinApp

`PUT /api/integrations/microsoft/builtin-app`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Body `{ enabled }`. Error text shown in the provider card.

Source: `backend/src/routes/integrations.js` l. 162.

## oauth.result

`GET /oauth/result`. Session.

**V1.1-empty.** `200` `{ "result": null }`.

Front: Path is `/oauth`, not `/api/oauth`. Called only when the URL carries `oauth_result` (`App.jsx` l. 49, `MailApp.jsx` l. 680, 692) and always `.catch`ed. `result` is read once and forgotten in the old backend; `401 { "error": "Not authenticated" }` without a session. Answer `{ "result": null }`.

Source: `backend/src/routes/oauth.js` l. 69-74.

## oauth.microsoftStart

`GET /oauth/microsoft`. Session.

**V1.1-empty.** `302` to `/?oauth_error=not_available`.

Front: A browser navigation (`MicrosoftSignIn.jsx` l. 48, `SignInAgainDialog.jsx` l. 103 with `?accountId=`), never a fetch. Answer `302` to `/?oauth_error=not_available`. `App.jsx` l. 44 / `MailApp.jsx` l. 665 read `oauth_error` and show the generic "sign-in failed" notification (`accountErrors.signInFailed`); `not_available` is not a value the front knows and it falls to the generic text. The button is only offered when `integrations.status` says the provider is configured, so this is a safety net.

Source: `backend/src/routes/oauth.js` l. 88.

## oauth.googleStart

`GET /oauth/google`. Session.

**V1.1-empty.** `302` to `/?oauth_error=not_available`.

Front: Same as `oauth.microsoftStart`.

Source: `backend/src/routes/oauth.js` l. 588.

## oauth.microsoftCallback

`GET /oauth/microsoft/callback`. Session.

**V1.1-empty.** `302` to `/?oauth_error=not_available`.

Front: The provider's redirect, not a front call. Same redirect answer.

Source: `backend/src/routes/oauth.js` l. 123.

## oauth.googleCallback

`GET /oauth/google/callback`. Session.

**V1.1-empty.** `302` to `/?oauth_error=not_available`.

Front: The provider's redirect, not a front call. Same redirect answer.

Source: `backend/src/routes/oauth.js` l. 622.

## oauth.microsoftDeviceStart

`POST /oauth/microsoft/device`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Raw `fetch` in `api.startMsDeviceFlow`, body `{ accountId?, kind? }`. On a non-OK answer it throws `new Error(data.error || "Failed to start device code flow")`: the sign-in dialog shows that text. Only offered when `integrations.status` reports `personalAccounts` or `workAccounts`.

Source: `backend/src/routes/oauth.js` l. 343.

## oauth.microsoftDevicePoll

`GET /oauth/microsoft/device/poll`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Raw `fetch` in `api.pollMsDeviceFlow`, returns the JSON as is. Never reached because the start call fails first.

Source: `backend/src/routes/oauth.js` l. 394.

## senderFavicons.get

`GET /api/sender-favicons/:domain`. Session.

**V1.1-empty.** `404` with an empty body.

Front: An `<img src>` candidate in the avatar (`utils/senderAvatar.js` l. 30), only when the user preference `senderFavicons` is on. A 404 with an empty body is what the old backend answered for a domain with no usable icon, and the avatar falls through to the next candidate (Gravatar, then initials). Not JSON: `res.status(404).end()`.

Source: `backend/src/routes/senderFavicons.js` l. 47; services/senderFavicon.js l. 131-134.

## mailTransfer.export

`GET /api/mail-transfer/export`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Query `accountId`, `folder`, `format`. Triggered by an anchor click with `download` (`utils/mailTransfer.js` `downloadExport`), so the browser saves the JSON error as a file instead of the mailbox: the front cannot show the text. Only a folder-menu entry leads here.

Source: `backend/src/routes/mailTransfer.js` l. 105.

## mailTransfer.exportSelection

`POST /api/mail-transfer/export-selection`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Body `{ ids }`. Raw `fetch` in `api.exportSelection`, which throws `Error(err.error)`; `MessageList.jsx` l. 2480 shows it as an error notification.

Source: `backend/src/routes/mailTransfer.js` l. 127.

## mailTransfer.import

`POST /api/mail-transfer/import`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: The body is the file itself (`application/octet-stream`), query `accountId`, `folder`, `format`, `markSeen`, `importId`, `label`. `MailTransferDialog.jsx` counts the file as failed and shows the error text. Respond without reading the body.

Source: `backend/src/routes/mailTransfer.js` l. 166.

## ai.status

`GET /api/ai/status`. Session.

**Removed.** `200` `{ "enabled": false, "provider": null, "features": { "compose": false, "summarize": false }, "reconnectRequired": false }`.

Front: Called on every message pane, conversation pane and composer mount (`MessagePane.jsx` l. 717, `ConversationPane.jsx` l. 83, `ComposeModal.jsx` l. 709) and by the AI actions settings (`AdminPanel.jsx` l. 3941); each `.catch`es to "AI off". Every AI control reads `aiStatus?.enabled` and `features.compose` / `features.summarize`, so `enabled: false` hides all of them (write-with-AI, summaries, translate, scam check, reply with AI, writing style, AI categorization). A 404 has the same effect but logs a failed request on every mount, so answer 200 with the disabled status. Removed feature: this is the only AI route that answers 200.

Source: `backend/src/routes/ai.js` l. 187-208.

## ai.adminGetConfig

`GET /api/admin/ai`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Settings > AI loads this and the Codex status together (`AdminPanel.jsx` l. 3496): on failure the tab shows the error text and an unusable form. The tab is still listed by the front (cannot be hidden from the server).

Source: `backend/src/routes/ai.js` l. 92.

## ai.adminSaveConfig

`PATCH /api/admin/ai`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Error text shown.

Source: `backend/src/routes/ai.js` l. 102.

## ai.adminDeleteConfig

`DELETE /api/admin/ai`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Error text shown.

Source: `backend/src/routes/ai.js` l. 112.

## ai.adminTest

`POST /api/admin/ai/test`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Error text shown.

Source: `backend/src/routes/ai.js` l. 121.

## ai.adminOpenrouterModels

`GET /api/admin/ai/openrouter/models`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Error text shown.

Source: `backend/src/routes/ai.js` l. 129.

## ai.codexStart

`POST /api/admin/ai/codex/device`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Error text shown.

Source: `backend/src/routes/ai.js` l. 139.

## ai.codexPoll

`POST /api/admin/ai/codex/device/poll`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Never reached.

Source: `backend/src/routes/ai.js` l. 147.

## ai.codexStatus

`GET /api/admin/ai/codex/status`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Loaded with the config (`AdminPanel.jsx` l. 3456): the AI tab shows the error. Default state in the old backend was `{ connected: false, state: "disconnected", reconnectRequired: false }` if a quieter answer is wanted.

Source: `backend/src/routes/ai.js` l. 167.

## ai.codexCancel

`DELETE /api/admin/ai/codex/device`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Never reached.

Source: `backend/src/routes/ai.js` l. 157.

## ai.codexDisconnect

`DELETE /api/admin/ai/codex`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Never reached.

Source: `backend/src/routes/ai.js` l. 175.

## ai.chat

`POST /api/ai/chat`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Streaming (server-sent events) in the old backend; read by `streamAiSse` (`utils/api.js` l. 108). On a non-OK answer it throws `Error(error.error)` with `status`, `code`, `feature`. Never reached because `ai.status` says disabled.

Source: `backend/src/routes/ai.js` l. 273.

## ai.translateMessage

`POST /api/ai/messages/:id/translate`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Never reached (same gate).

Source: `backend/src/routes/aiMessages.js` l. 132.

## ai.scamCheck

`POST /api/ai/messages/:id/scam-check`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Never reached (same gate).

Source: `backend/src/routes/aiMessages.js` l. 200.

## ai.writingStyleGet

`GET /api/ai/writing-style`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only requested when AI is available: never reached.

Source: `backend/src/routes/aiWritingStyle.js` l. 42.

## ai.writingStylePut

`PUT /api/ai/writing-style`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Never reached.

Source: `backend/src/routes/aiWritingStyle.js` l. 50.

## ai.writingStyleLearn

`POST /api/ai/writing-style/learn`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Never reached.

Source: `backend/src/routes/aiWritingStyle.js` l. 137.

## secureMessages.list

`GET /api/secure-messages`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Settings > Secure messages (`SecureMessagesSection.jsx` l. 193) sets `loadFailed` and shows its "could not load" line (a `{ "messages": [] }` answer would show the empty state instead; the 404 is chosen so the removal is visible).

Source: `backend/src/routes/secureMessages.js` l. 45.

## secureMessages.get

`GET /api/secure-messages/:id`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Only for a listed message: never called.

Source: `backend/src/routes/secureMessages.js` l. 50.

## secureMessages.create

`POST /api/secure-messages`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: The composer's "password-protected message" send path (`utils/secureSend.js` l. 101) creates the secure message **before** posting the notice mail, so the failure stops the send: the composer shows its error and nothing leaves. The mail is not sent in clear.

Source: `backend/src/routes/secureMessages.js` l. 24.

## secureMessages.markRead

`POST /api/secure-messages/:id/read`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Never called.

Source: `backend/src/routes/secureMessages.js` l. 57.

## secureMessages.revoke

`POST /api/secure-messages/:id/revoke`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Never called.

Source: `backend/src/routes/secureMessages.js` l. 62.

## secureMessages.remove

`DELETE /api/secure-messages/:id`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Never called (`secureSend.js` l. 126 calls it to clean up after a failed send, with `.catch`).

Source: `backend/src/routes/secureMessages.js` l. 67.

## secureMessages.publicMeta

`GET /api/s/:token/meta`. No session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: No session. The recipient page (`frontend/src/secure/api.js`, base `/api/s/`) of an old emailed link shows its error state.

Source: `backend/src/routes/secureMessagesPublic.js` l. 88.

## secureMessages.publicOpen

`POST /api/s/:token/open`. No session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: No session. Never reached after `meta` fails.

Source: `backend/src/routes/secureMessagesPublic.js` l. 95.

## secureMessages.publicReply

`POST /api/s/:token/reply`. No session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: No session. Never reached after `meta` fails.

Source: `backend/src/routes/secureMessagesPublic.js` l. 110.

## diagnostics.report

`POST /api/diagnostics/report`. Session.

**Removed.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Body `{ salt }`. The "Diagnostics report" modal (`DiagnosticsReportModal.jsx`, `utils/diagnostics.js` l. 95) generates it on open and shows its error state with the error text; no report can be produced since the server part is the base of it.

Source: `backend/src/routes/diagnostics.js` l. 13.

## backup.reauth

`GET /api/admin/backup/reauth`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Settings > Backup (admin, `BackupSettings.jsx` l. 124): the tab opens (it only reads admin settings on mount); pressing Download or Restore calls this first and shows the error as a notification.

Source: `backend/src/routes/backup.js` l. 28.

## backup.confirm

`POST /api/admin/backup/confirm`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Never reached after `reauth` fails.

Source: `backend/src/routes/backup.js` l. 39.

## backup.check

`GET /api/admin/backup/check`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Query `scope`. Called before the download (`BackupSettings.jsx` l. 135): error notification.

Source: `backend/src/routes/backup.js` l. 53.

## backup.download

`GET /api/admin/backup`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Navigation to a download link, only after `check` passed: never reached.

Source: `backend/src/routes/backup.js` l. 61.

## backup.restore

`POST /api/admin/backup/restore`. Session.

**V1.1-empty.** `404` `{ "error": "Not available in this version", "code": "not_available" }`.

Front: Raw `fetch` of the gzip file (`api.admin.restoreBackup`): a non-OK answer throws `Error(err.error)` with `status` and `code`; the tab shows it as a failed restore.

Source: `backend/src/routes/backup.js` l. 109.
