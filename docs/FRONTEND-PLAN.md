# Frontend plan

Goal: replace the old frontend (MailFlow-derived, AGPL, React 18 + one Zustand store, shipped today as a
layer copied from `ghcr.io/laupernoe/plimail` in our `Dockerfile`) with an MIT web app in this repo, then
add a desktop PWA and native iOS/Android apps with push. Everything public by **2027-06-01**.

**Clean room.** The old frontend (`laupernoe/plimail`, `frontend/`) is read only to list features and
behaviour, as `specs/` did for the backend. No code, CSS, theme values, icons or locale strings are
copied. Translations are written again from our own English keys.

## 1. Feature inventory of the old frontend

V1 = needed to switch mail.kxn.ch to the new frontend. Later = after the cutover (PWA, native, V1.1
backend groups). Dropped = not rewritten. Backend V1 scope (`docs/PLAN.md`) bounds what V1 can show.

### Shell, routing, session

| Feature                                                                                      | V1                                  |
| -------------------------------------------------------------------------------------------- | ----------------------------------- |
| Login, register (first user, invites), forgot/reset password (`?reset_token=`)               | V1                                  |
| Second factor: TOTP, e-mail OTP, enforced enrollment (`requiresEmailOTP`, `enrollmentSetup`) | V1                                  |
| Session expiry (401) and "sign in again" dialog without losing the open compose              | V1                                  |
| Screen lock: PIN, auto-lock after N minutes, server lock (423), compose kept across a lock   | V1                                  |
| Deep links `?m=<id>` (push click), `?mailto=` (protocol handler)                             | V1                                  |
| URL routes: old app has only `/login` and `/*`; folder, message, settings live in state only | V1, new: real URLs                  |
| Command palette (Ctrl/Cmd+K)                                                                 | V1                                  |
| Floating in-app message windows (move, resize, minimize)                                     | later                               |
| Stale build detection, refresh on resume (visibility/online)                                 | V1                                  |
| OAuth sign-in (Google, Microsoft, device code), SSO/OIDC presets                             | later (backend V1.1)                |
| Electron shell, Capacitor Android shell                                                      | dropped (PWA + native replace them) |

### Mail list

| Feature                                                                                             | V1                                                 |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Sidebar: accounts, folder tree, unified inbox, unread counts (server `counts_known`/`counts_stale`) | V1                                                 |
| Favorites, recent, hidden, ordered and collapsed folders; resizable sidebars                        | V1 (favorites, hidden, order), later (recent)      |
| Create, rename, delete, empty folder                                                                | V1                                                 |
| Sort menu, unread-only filter, paged or infinite scroll                                             | V1 (infinite + virtualized only)                   |
| Conversation (threaded) view, expand thread                                                         | V1                                                 |
| Multi-select (`x`, shift-range) and bulk actions                                                    | V1                                                 |
| Hover actions (configurable set), swipe actions on touch (configurable)                             | V1 (fixed set), later (configurable)               |
| Context menu on a row                                                                               | V1                                                 |
| Optimistic read/delete with undo bar (Ctrl+Z)                                                       | V1                                                 |
| Sender avatars (Gravatar, favicons), preview snippets toggle                                        | V1 (snippets, initials), later (Gravatar/favicons) |
| Account error callout, backfill progress                                                            | V1                                                 |
| Category tabs, spam badge and explanation                                                           | later (V1.1 backend)                               |
| Scheduled list, snoozed view and count                                                              | V1                                                 |

### Reading

| Feature                                                                                         | V1                                             |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Sanitized HTML body in a sandbox, text fallback, plaintext toggle                               | V1                                             |
| Remote images blocked by default, per-message load (`i`), sender/domain allow-list, image proxy | V1                                             |
| Dark mode for bodies (server `darkCss`, `lightOnly`)                                            | V1                                             |
| Mark read: immediate, after delay, manual; "after remove" selection rule                        | V1                                             |
| Attachments: list, download, risk warning, image/PDF preview                                    | V1 (download, warning), later (PDF preview)    |
| Reply / reply all / forward, reply-default preference                                           | V1                                             |
| Star, archive, delete, move, copy to folder (label picker Ctrl+L), snooze                       | V1                                             |
| Raw headers, download .eml, print, one-click unsubscribe                                        | V1 (headers, print), later (.eml, unsubscribe) |
| Rules prefill from a message, Todoist task, GTD states                                          | later / plugin                                 |

### Compose

| Feature                                                                               | V1                                                   |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Rich text editor (links, images, tables, alignment), paste cleaning                   | V1 (no tables)                                       |
| Attachments by picker and drag-drop, inline images                                    | V1                                                   |
| Draft autosave, reopen from Drafts, per-message reply drafts with indicator           | V1 (autosave, reopen), later (reply-draft indicator) |
| Undo send (server holds the message), send later, scheduled list, `scheduled_changed` | V1                                                   |
| Signatures (editor, per-identity default, per-compose toggle)                         | V1                                                   |
| From: identity and alias picker, reply-from the matching alias                        | V1                                                   |
| Emoji picker, recipient autocomplete from contacts                                    | V1 (autocomplete), later (emoji)                     |
| Markdown rendering, AI assist                                                         | dropped                                              |

### Search

Plain text and operators `from: to: subject: has:attachment is:unread is:starred after: before: in:all`,
negation `-`, "all folders" toggle, `/` to focus. **V1**, same grammar (it is the backend's).

### Calendar and contacts

| Feature                                                                                 | V1    |
| --------------------------------------------------------------------------------------- | ----- |
| Month, week/day time grid, agenda; drag to move/resize; event form; series scope dialog | V1    |
| CalDAV accounts and calendars in Settings, rename/hide calendar, manual sync            | V1    |
| Attendees, answer invitations (mailed invitations, #105)                                | V1    |
| Upcoming events in the sidebar                                                          | later |
| Contacts page (CardDAV) — hidden in the current fork                                    | later |

### Settings and admin

| Section                                                                                                 | V1                                                                          |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Accounts (IMAP add/edit/remove, errors, sync interval)                                                  | V1                                                                          |
| Appearance: light/dark/system + 2–3 own themes, density (compact/comfortable), list position, font size | V1 (17 themes, 6 layouts, 40 font sets of the old app are not carried over) |
| Behaviour: conversation mode, mark-read, after-remove, reply default, previews, dark bodies             | V1                                                                          |
| Notifications: web push (the backend has it), sound, app/favicon badge                                  | V1                                                                          |
| Shortcuts: list; rebinding                                                                              | V1 (list), later (rebinding)                                                |
| Security: password, TOTP, recovery e-mail, screen lock PIN; Privacy: remote images, allow-list          | V1                                                                          |
| Signatures                                                                                              | V1                                                                          |
| Calendar accounts, calendars                                                                            | V1                                                                          |
| Admin: users and invitations, TLS/private-host policy, system e-mail                                    | V1 (users, policy), later (system e-mail)                                   |
| Rules, block list, categories, anti-spam, cleanup, API tokens, integrations, plugins, SSO, backup       | later (V1.1 backend)                                                        |
| AI, AI actions, diagnostics                                                                             | dropped                                                                     |
| About (version, build sha)                                                                              | V1                                                                          |

### Keyboard shortcuts (V1, same defaults so muscle memory carries over)

| Area       | Keys                                                                                                                                                                                                           |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Global     | `c` compose, `/` search, `?` help, Ctrl/Cmd+K palette, Ctrl+\ / Ctrl+/ toggle sidebars                                                                                                                         |
| Navigation | `j`/`k` next/previous, `o` open, `g i` inbox, Ctrl+1..9 n-th visible mailbox                                                                                                                                   |
| Message    | `r` reply, `a` reply all, `f` forward, `e` archive, `#` delete, `s` star, `u` unread, `m` toggle read, `x` select, `i` load images, Ctrl+Z undo, Ctrl+P print, Ctrl+L copy to folder, Ctrl+Shift+U unsubscribe |
| GTD        | `t w d v b`, Shift+E — later, with the plugin                                                                                                                                                                  |

### Offline, PWA, notifications

Old app: minimal service worker (push and notification click only, no caching, so **no offline
mode**), manifest with a `mailto` handler, Web Push, unread badge in favicon and app icon. V1 keeps the
manifest, Web Push and badge; the PWA milestone adds caching, offline reading and the outbox.

### i18n and accessibility

- Old app: i18next, 11 locales (cs, de, en, es, fr, it, ko, pl, pt-BR, ru, zh-CN), ~2 400 keys.
  **V1: en + fr** written by us. Others later, through a translation platform (Weblate hosted for free
  software), never copied from the old files.
- Old app: ~400 `aria-*` attributes, no automated a11y checks, `prefers-reduced-motion` in a few
  places. **V1 target: WCAG 2.2 AA** on every screen, axe check in every Playwright journey, full
  keyboard use, visible focus, roles for list (grid), tree (folders), dialogs.

## 2. Stack

**Web-first, React everywhere, shared headless packages.** The three options:

| Option                                 | Code shared with native              | Desktop mail UX                                        | Push / OS integration | Effort      |
| -------------------------------------- | ------------------------------------ | ------------------------------------------------------ | --------------------- | ----------- |
| A. PWA wrapped later (Capacitor)       | ~100 %                               | good                                                   | plugin, web view feel | low         |
| B. React web + Expo app, shared logic  | client, stores, i18n, tokens (~40 %) | best                                                   | native                | medium      |
| C. One Expo universal app (RN for web) | ~90 %                                | weak (iframe, contenteditable, keyboard-heavy 3 panes) | native                | high on web |

**Recommendation: B.** The web app is the product people use on desktops and must be excellent there
(keyboard, three panes, rich text, sandboxed iframes); RN for web is weak at exactly those. Native apps
are a smaller, phone-first surface (inbox, read, compose, push) where a native list and gestures matter
more than code reuse. What has to be identical — API calls, WebSocket handling, cache rules, i18n — is
headless and shared. Capacitor (A) stays the fallback if native slips: the PWA already runs on phones.

| Layer        | Choice                                                                                                     | Why                                                                                                                                                                                                                                                                                                                               |
| ------------ | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework    | React 19 + TypeScript (repo's TS 7)                                                                        | Same language as the backend and contract; React is the only framework that also gives us React Native, so the shared packages are written once. React Compiler on, no manual memo work.                                                                                                                                          |
| Server state | TanStack Query 5                                                                                           | The backend is the read model; the frontend is a cache of it. Query keys per route id, WebSocket events update or invalidate them, the persister gives offline reading, and it runs unchanged in React Native. Replaces the hand-written 1 500-line store.                                                                        |
| Client state | Zustand 5, small slices                                                                                    | Only what the server does not own: selection, open compose sessions, panes, undo bar. Works in RN. Kept tiny on purpose; nothing server-derived goes there.                                                                                                                                                                       |
| Routing      | TanStack Router                                                                                            | Typed routes and zod-validated search params (`/mail/$account/$folder?q=&m=`), so folder, message, search and settings get real URLs, back button and deep links for free (the old app faked them with `history.pushState`). File routes, code-split per screen.                                                                  |
| Styling      | CSS variables tokens + CSS Modules, React Aria Components for behaviour                                    | Tokens in `packages/tokens` (JSON → CSS variables for web, a theme object for RN), so the native app has the same colours and spacing. React Aria (Apache-2.0) gives accessible listbox, tree, menu, dialog and keyboard handling we would otherwise get wrong. No Tailwind: one less convention, strict CSP-friendly static CSS. |
| Editor       | Tiptap 3 (MIT core and extensions only, no Pro)                                                            | ProseMirror underneath, mature paste handling, output is HTML the backend already sends. Lexical is the alternative; Tiptap wins on table/link/image extensions.                                                                                                                                                                  |
| Testing      | Vitest 5 + Testing Library (units, components in jsdom/happy-dom), Playwright (journeys, screenshots, axe) | Vitest is already the repo's runner; Playwright already drives `e2e/har`. MSW mocks the API from the zod contract for component tests.                                                                                                                                                                                            |
| Build        | Vite (current major, Rolldown), `vite-plugin-pwa` (Workbox, MIT) in the PWA milestone                      | Fast dev server with proxy to `apps/api`, static output that `apps/api` serves from `public/`. Biome as for the rest of the repo.                                                                                                                                                                                                 |
| i18n         | i18next + react-i18next                                                                                    | Works on web and RN, plurals via `Intl`; typed keys from the English catalogue.                                                                                                                                                                                                                                                   |
| Native       | Expo (SDK current), expo-router, expo-notifications, `react-native-webview` for bodies                     | EAS builds, OTA updates, config plugins for the iOS Notification Service Extension.                                                                                                                                                                                                                                               |

All MIT/Apache-2.0/ISC. Latest stable at scaffold time, pinned by the lockfile, Renovate after that.
Dates: `Intl` + Temporal polyfill only where the calendar needs it (no date-fns/moment).

## 3. Architecture

### Typed API client (`packages/client`)

- No code generation step: `packages/contract` routes are already typed (`id`, `method`, `path`,
  `params`/`query`/`body`/`responses` as zod). The client is one generic
  `call(route, { params, query, body })` whose types come from `z.infer`, plus `routes.mail.listMessages`
  style accessors built from the `*Routes` exports. Adding a route to the contract makes it callable,
  typed, with no client change.
- Sends `X-Requested-With: Plimail` on mutations, cookie credentials, maps `401` to "session expired",
  `423` to "locked", other errors to the contract's `ErrorBody`.
- Responses are **parsed with the route's schema in dev and tests**, and in production a mismatch is
  reported (console + `/api` log endpoint if we add one) rather than swallowed: silent drift between
  front and back is the failure we want loud.
- Precondition for the contract: browser-safe imports only (it is today: zod and types). A test in
  `packages/client` fails if the contract pulls `node:*`.

### WebSocket event store

- One connection manager: connect after `auth.me`, `ping` every 25 s, backoff 1 s → 30 s with jitter,
  revive on `visibilitychange`/`online`, stop on 4001/4003 or logout. Every frame parsed with
  `WsServerEvent`; an unknown or invalid frame is logged, never applied.
- A pure reducer `applyEvent(queryClient, event)` maps each event to cache updates
  (`message_flags` → patch rows, `new_messages` → prepend to INBOX/unified lists, `folder_counts` →
  counts, `folders_synced` → refetch the tree, `account_error` → account status, `sync_complete` →
  invalidate that folder…). Table-driven unit test per event of `specs/ws.md`.
- **After any reconnect, all active queries are invalidated**: events missed while offline are not
  replayed, and a list that stays stale without a sign is the silent failure the backend avoids too.
  The UI shows "reconnecting" after 5 s down, and the last successful sync time per account.

### Offline cache

| Stage | What                                                                                                                                                                                                                                                                                                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| V1    | Memory cache only; offline banner; mutations disabled while offline (no hidden queue)                                                                                                                                                                                                                              |
| PWA   | TanStack Query persisted in IndexedDB: folder tree, first page of each visited folder, last 200 opened bodies (sanitized HTML as served), 50 MB cap, wiped on logout and on user change. App shell precached by the service worker                                                                                 |
| PWA   | Outbox for **drafts and sends only**: a compose written offline is saved locally, shown in a visible "Outbox", sent when back online with undo-send. Flag changes may queue (idempotent); **move/delete never queue** (the backend checks UID + Message-ID at execution, a stale offline intent must not reach it) |

### Mail rendering

**Decision: one renderer, the sandboxed iframe. The div renderer is not carried over.** Rendering
untrusted HTML in the app's own DOM depends on CSS scoping to stop a message restyling or overlaying the
UI (fake buttons, hidden text); an iframe isolates by construction.

- The body is shown in `<iframe sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox">`,
  **never `allow-scripts`** (asserted by a unit test and a Playwright check). `allow-same-origin` only
  lets the parent measure height, intercept link clicks (open in a new tab with `noopener`) and forward
  shortcut keys.
- The iframe document is built from the backend's sanitized `html` and `darkCss` only; the frontend does
  **no sanitizing of its own and never renders `html` outside the iframe**. One defence-in-depth pass with
  DOMPurify is an open decision (D4).
- Proposed contract addition (Theroxat): `GET /api/mail/messages/:id/render` returning the wrapped body
  as `text/html` with its own CSP (`default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline';
  font-src 'self' data:; form-action 'none'`). The iframe then uses `src` instead of `srcdoc`, so the
  app's CSP can drop `style-src 'unsafe-inline'`. Until then, `srcdoc` under the app CSP.
- Native: the same wrapped document in `react-native-webview` with JavaScript off except our height
  probe, navigation intercepted to the system browser.

### Security

- App CSP (served by `apps/api`): `default-src 'self'; script-src 'self'; style-src 'self';
  img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self';
  object-src 'none'; base-uri 'self'; form-action 'self'` — tighter than today's (no `https:` images:
  remote images always go through the proxy). Fonts self-hosted.
- No `dangerouslySetInnerHTML` anywhere outside the body wrapper (Biome rule + grep test). Only HTML
  that came sanitized from the backend is ever rendered.
- No tokens in `localStorage`; session cookie only on web. Logout clears IndexedDB and caches.
- Attachments open through the backend's `Content-Disposition: attachment` + `sandbox` CSP routes.
- Dependencies: `pnpm audit --prod --audit-level=high` in CI for the web app as for the backend.

## 4. Layout, ownership, parallel work

```
apps/web            React app (Vite), built into apps/api's public/ in the Docker image
apps/mobile         Expo app (from the native milestone)
apps/push-relay     small Hono service, APNs/FCM forwarder (native milestone, see §5)
packages/client     API client, WS manager + reducer, query keys/hooks, Zustand slices, offline outbox
packages/ui         web components on React Aria + CSS Modules (button, list, tree, dialog, menu, toast…)
packages/tokens     design tokens → CSS variables (web) and a TS theme (native)
packages/i18n       catalogues (en, fr), typed keys, shared by web and mobile
e2e/web             Playwright journeys, visual snapshots, axe, the HAR parity gate
```

Dependencies one way: `contract` ← `client` ← `apps/web`, `apps/mobile`; `tokens` ← `ui` ← `apps/web`.
`packages/client` has no DOM or React Native import (tested), so it is shared as is.

### Ownership (proposal — Theroxat picks)

| Area                                                             | Owner                         | Why                                                |
| ---------------------------------------------------------------- | ----------------------------- | -------------------------------------------------- |
| `packages/client`: WS reducer, sync state, offline cache, outbox | laupernoe                     | mirrors the engine's events and invariants         |
| Mail list, reading pane, render sandbox, keyboard model          | laupernoe                     | closest to engine semantics (flags, moves, counts) |
| PWA (service worker, offline), `apps/push-relay`, native push    | laupernoe                     |                                                    |
| `packages/client`: typed `call()` and contract tests of it       | Theroxat                      | owns `contract`                                    |
| Auth screens, lock, settings, admin                              | Theroxat                      | owns auth and admin routes                         |
| Compose, send, undo, schedule, signatures                        | Theroxat                      | owns `smtp` and the send routes                    |
| Calendar (and contacts later)                                    | Theroxat                      | owns `calendar`                                    |
| `e2e/web`, HAR parity gate                                       | Theroxat                      | owns `e2e/har`, `e2e/diff`                         |
| `packages/tokens`, `packages/ui`, design direction               | shared, laupernoe leads       |                                                    |
| `apps/mobile` screens                                            | split later by the same areas |                                                    |

### How agents work in parallel

1. **Foundations first, by hand-reviewed PRs** (week 1): scaffold, tokens, the 12 base `ui` components,
   `packages/client` with the WS reducer, routing skeleton, CI (Biome, typecheck, Vitest, Playwright).
2. **Then one screen per agent**, each in its own worktree and PR. A screen brief lists: route, the
   contract route ids it calls, the WS events it reacts to, behaviour from §1, and its acceptance tests.
3. **Each screen PR carries**: component tests (MSW from the contract), one Playwright journey against
   `apps/api` + lab, visual snapshots (light/dark × 1280 px/390 px), an axe check with zero violations.
   Snapshots are reviewed as images in the PR; a changed snapshot needs a sentence in the PR body.
4. Agents do not touch `packages/ui` or `packages/client` in a screen PR; a missing component or hook is
   its own small PR first (or a local component, promoted later).
5. **Parity gate**: the steps of `e2e/har/tests/journey.e2e.ts` (register, TOTP, allow lab, add account,
   read, reply + undo + send, move, delete, search, CalDAV event) are rewritten with role-based
   selectors for the new UI and must pass on the new backend; the `e2e/diff` comparator then checks
   that every route the old frontend called in the HAR is called by the new one, and that the new one
   calls no route outside the contract. Unexplained gaps block the cutover.

## 5. Milestones

| Date       | Milestone                     | Done when                                                                                                                                                                  |
| ---------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-15 | **F0 foundations**            | Plan agreed, scaffold merged, `packages/client` + WS reducer tested, `ui` base set, design direction (2 themes) approved, CI green                                         |
| 2027-01-31 | **F1 core mail**              | Login/2FA/lock, sidebar, list, reading, compose (send, undo, drafts), search, shortcuts; daily use on staging by laupernoe                                                 |
| 2027-02-28 | **F2 V1 parity**              | Every V1 item of §1 (calendar, settings, admin, schedule, snooze), en + fr, axe clean, parity gate green                                                                   |
| 2027-03-15 | **F3 cutover on mail.kxn.ch** | Two weeks on staging (:9443) first; `Dockerfile` frontend stage switched from the old image to `apps/web`; rollback = previous image tag. The image is then MIT end to end |
| 2027-04-15 | **F4 desktop PWA**            | Installable, `mailto:` handler, offline reading, outbox, push actions (Mark read/Archive), app badge                                                                       |
| 2027-05-15 | **F5 native beta**            | TestFlight + Play internal track: accounts, unified inbox, read, compose, search, push via the relay                                                                       |
| 2027-06-01 | **F6 public release**         | Web + PWA tagged release, store listings submitted (store review may land a few days later), docs, translation platform open                                               |

Slack: F1 and F2 carry most of the risk; if F2 slips past 2027-03-07, F5 shrinks to Android + iOS push
only, and Capacitor (option A) becomes the native path.

### Native push: what changes from `packages/push`

`packages/push` sends **Web Push** (RFC 8030 + aes128gcm, VAPID) to the `endpoint/p256dh/auth` rows of
`push_subscriptions`. Native apps cannot be reached that way directly, and a self-hosted instance cannot
hold the app publisher's APNs/FCM keys. So:

- **Keep Web Push as the only wire format.** Each native device registers a normal subscription
  (`auth.pushSubscribe`) whose endpoint is the **Plimail push relay**
  (`https://push.<domain>/v1/<device>`), with its own p256dh/auth keys generated on the device.
- The relay (`apps/push-relay`, MIT, run by the project; self-hosters who build their own app run their
  own) accepts the Web Push POST, checks the VAPID JWT (rate limit per instance), and forwards the
  **still-encrypted** payload to APNs or FCM. It never sees content.
- The app decrypts: iOS in a Notification Service Extension, Android in the FCM service; Android can
  also use **UnifiedPush**, which is Web Push already and needs no relay.
- Backend changes: none to the schema or sender. Small ones: payload must stay under 4 KB encrypted
  (it does: title, sender, subject); the notification actions (mark read, archive) call the API with
  the app's credentials; optional `kind` (`browser`/`relay`) for diagnostics; the subscribe route must
  accept the relay host (it is a URL like any other).
- Native auth (open, D2): cookies work in RN fetch but are fragile across app restarts and the
  extension; a per-device token in the OS keychain is cleaner and needs a backend change.

## 6. Risks and open decisions

### Risks

| Risk                                                    | Mitigation                                                                                               |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Parity takes longer than 3 months for 2 people          | Strict V1/later split above; one screen per agent; F2 date is a gate, not a wish: cut scope, not tests   |
| Clean-room leak (copying old code, CSS or locale text)  | Agents get behaviour briefs from §1 and `specs/`, not old files; PR template checkbox; strings rewritten |
| Silent staleness (WS gaps, cache shows old data)        | Invalidate on reconnect, visible sync state, parse every frame, response schema checks                   |
| Rendering regressions (bodies that looked right before) | `e2e/diff` render corpus screenshotted in both frontends before cutover                                  |
| Store review (Apple) for a client needing a server      | Demo instance + test account in the submission; start TestFlight review at F5 not F6                     |
| Push relay is a central service                         | Content-free (encrypted), open source, self-hostable; Web Push and UnifiedPush need none                 |
| Contract churn while the backend is still settling      | Client typed from the contract: a change fails typecheck in `apps/web` in the same CI run                |

### Open decisions (laupernoe + Theroxat)

| #   | Decision                                                                                              | Proposal                                                                        |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| D1  | Web + Expo (B) vs PWA wrapped in Capacitor (A)                                                        | B, A as fallback at the 2027-03-07 check                                        |
| D2  | Native auth: session cookie vs per-device token (`Authorization: Bearer`, revocable list in settings) | device token, backend change in the F4 window                                   |
| D3  | `mail.renderBody` route with its own CSP, so the app CSP drops `unsafe-inline` styles                 | yes, small contract addition by Theroxat                                        |
| D4  | Second sanitizing pass (DOMPurify) in the frontend                                                    | no: one sanitizer, the backend's; the iframe without scripts is the second wall |
| D5  | Themes and layouts carried over (17 themes, 6 layouts, 40 font sets)                                  | 2–3 themes + density + list position; more only on demand                       |
| D6  | Languages at V1                                                                                       | en + fr; others through Weblate after F3                                        |
| D7  | Who owns which area (§4)                                                                              | Theroxat chooses                                                                |
| D8  | Plugins (GTD) in the new frontend                                                                     | not before the public release; keep the slot idea out of V1                     |
| D9  | Push relay domain and operator (selfhostr)                                                            | `push.selfhostr…`, run on the project's infra                                   |
