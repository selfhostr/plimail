# Frontend plan

Goal: replace the old frontend (MailFlow-derived, AGPL, React 18 + one Zustand store, shipped today as a
layer copied from `ghcr.io/laupernoe/plimail` in our `Dockerfile`) with an MIT web app in this repo, then
add a desktop PWA and native iOS/Android apps with push. Everything public by **2027-06-01**.

**Start.** No frontend code before the backend cutover is done: F0 starts once **G4 is green plus one
week of stabilisation** (§5). Until then, the only frontend work is reviewing and merging this plan.

**Clean room.** The old frontend (`laupernoe/plimail`, `frontend/`) is read only to list features and
behaviour, as `specs/` did for the backend. No code, CSS, theme values, icons or locale strings are
copied; this includes the old `*.render.test.js`, `themes.js`, `layouts.js` and the locale files.
**Agent worktrees never have `laupernoe/plimail` checked out or available**: agents get behaviour
briefs written from §1 and `specs/`, and a PR checkbox is only a reminder on top of that. Translations
are written again from our own English keys.

UI and i18n follow the selfhostr guidelines (`selfhostr/.github`, `GUIDELINES.md` §3.1 tokens, §6 App
UI).

## 1. Feature inventory of the old frontend

V1 = needed to switch mail.example.com to the new frontend. Later = after the cutover (PWA, native, V1.1
backend groups). Dropped = not rewritten. Backend V1 scope (`docs/PLAN.md`) bounds what V1 can show.

### Shell, routing, session

| Feature                                                                                      | V1                                  |
| -------------------------------------------------------------------------------------------- | ----------------------------------- |
| Login, register (first user, invites), forgot/reset password (`?reset_token=`)               | V1                                  |
| Second factor: TOTP, e-mail OTP, enforced enrollment (`requiresEmailOTP`, `enrollmentSetup`) | V1                                  |
| Passkeys: sign-in and management in settings                                                 | V1                                  |
| Trusted devices (skip the second factor, list and revoke)                                    | V1                                  |
| Profile: name, avatar, recovery e-mail                                                       | V1                                  |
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
| Read receipts: request banner (send or ignore) and the "ask for a receipt" toggle               | V1                                             |
| Message reactions                                                                               | V1                                             |
| Attachments: list, download, risk warning, image/PDF preview                                    | V1 (download, warning), later (PDF preview)    |
| Reply / reply all / forward, reply-default preference                                           | V1                                             |
| Star, archive, delete, move, copy to folder (label picker Ctrl+L), snooze                       | V1                                             |
| Raw headers, download .eml, print, one-click unsubscribe                                        | V1 (headers, print), later (.eml, unsubscribe) |
| Rules prefill from a message, Todoist task, GTD states                                          | later / plugin                                 |

### Compose

| Feature                                                                     | V1                                                   |
| --------------------------------------------------------------------------- | ---------------------------------------------------- |
| Rich text editor (links, images, tables, alignment), paste cleaning         | V1 (no tables)                                       |
| Attachments by picker and drag-drop, inline images                          | V1                                                   |
| Draft autosave, reopen from Drafts, per-message reply drafts with indicator | V1 (autosave, reopen), later (reply-draft indicator) |
| Undo send (server holds the message), send later, scheduled list            | V1                                                   |
| Signatures (editor, per-identity default, per-compose toggle)               | V1                                                   |
| From: identity and alias picker, reply-from the matching alias              | V1                                                   |
| Emoji picker, recipient autocomplete from contacts                          | V1 (autocomplete), later (emoji)                     |
| Markdown rendering, AI assist                                               | dropped                                              |

### Search

Plain text and operators `from: to: subject: has:attachment is:unread is:starred after: before: in:all`,
negation `-`, "all folders" toggle, `/` to focus. **V1**, same grammar (it is the backend's).

### Calendar and contacts

| Feature                                                                          | V1    |
| -------------------------------------------------------------------------------- | ----- |
| Month, week/day time grid, agenda; drag to move/resize; event form; series scope | V1    |
| CalDAV accounts and calendars in Settings, rename/hide calendar, manual sync     | V1    |
| Attendees, answer invitations (mailed invitations, #105)                         | V1    |
| Upcoming events in the sidebar                                                   | later |
| Contacts page (CardDAV), hidden in the current fork                              | later |

### Settings and admin

| Section                                                                                                  | V1                                             |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Accounts (IMAP add/edit/remove, errors, sync interval)                                                   | V1                                             |
| Appearance: dark (default) and light themes from the selfhostr tokens, density, list position, font size | V1 (D5; old themes and fonts not carried over) |
| Behaviour: conversation mode, mark-read, after-remove, reply default, previews, dark bodies              | V1                                             |
| Notifications: web push, sound, app/favicon badge                                                        | V1                                             |
| Notifications per account (on, muted, off)                                                               | V1                                             |
| Shortcuts: list, **off switch for single-key shortcuts** (WCAG 2.1.4); rebinding                         | V1 (list, off switch), later (rebinding)       |
| Security: password, TOTP, passkeys, trusted devices, recovery e-mail, screen lock PIN                    | V1                                             |
| Privacy: remote images, allow-list, read receipts                                                        | V1                                             |
| Signatures                                                                                               | V1                                             |
| Calendar accounts, calendars                                                                             | V1                                             |
| Admin: users and invitations, TLS/private-host policy, system e-mail                                     | V1 (users, policy), later (system e-mail)      |
| Rules, block list, categories, anti-spam, cleanup, API tokens, integrations, plugins, SSO, backup        | later (V1.1 backend)                           |
| AI, AI actions, diagnostics                                                                              | dropped                                        |
| About (version, build sha)                                                                               | V1                                             |

### Keyboard shortcuts (V1, same defaults so muscle memory carries over)

| Area       | Keys                                                                                                                                                                                                           |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Global     | `c` compose, `/` search, `?` help, Ctrl/Cmd+K palette, Ctrl+\ / Ctrl+/ toggle sidebars                                                                                                                         |
| Navigation | `j`/`k` next/previous, `o` open, `g i` inbox, Ctrl+1..9 n-th visible mailbox                                                                                                                                   |
| Message    | `r` reply, `a` reply all, `f` forward, `e` archive, `#` delete, `s` star, `u` unread, `m` toggle read, `x` select, `i` load images, Ctrl+Z undo, Ctrl+P print, Ctrl+L copy to folder, Ctrl+Shift+U unsubscribe |
| GTD        | `t w d v b`, Shift+E, later, with the plugin                                                                                                                                                                   |

Single-key shortcuts can be turned off in settings (WCAG 2.1.4 Character Key Shortcuts).

### Offline, PWA, notifications

Old app: minimal service worker (push and notification click only, no caching, so **no offline
mode**), manifest with a `mailto` handler, Web Push, unread badge in favicon and app icon. V1 keeps the
manifest, Web Push and badge; the PWA milestone adds caching, offline reading and the outbox.

### i18n and accessibility

- Old app: i18next, 11 locales (cs, de, en, es, fr, it, ko, pl, pt-BR, ru, zh-CN), ~2 400 keys.
  Guidelines §6: an end-user app ships **nine locales**, keys named `zone_component_meaning`, one key per
  whole sentence with `{variables}`, and a CI check that each locale has every key with the same
  variables. **en + fr at F3 is a stated deviation**; the nine locales are targeted at F6, through
  Weblate, never copied from the old files.
- Old app: ~400 `aria-*` attributes, no automated a11y checks, `prefers-reduced-motion` in a few
  places. **V1 target: WCAG 2.2 AA** on every screen, axe check in every Playwright journey, full
  keyboard use, visible focus, roles for list (grid), tree (folders), dialogs; tap targets 40 px, no
  horizontal overflow at 390 px, reduced motion turns every animation off.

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
more than code reuse. What has to be identical (API calls, WebSocket handling, cache rules, i18n) is
headless and shared. No `apps/mobile` before F3; Capacitor (A) stays the fallback, decided at the F2
check (D1).

| Layer        | Choice                                                                                    | Why                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework    | React 19 + TypeScript (repo's TS 7)                                                       | Same language as the backend and contract; React is the only framework that also gives us React Native, so the shared packages are written once. React Compiler on, no manual memo work.                                                                                                                                                                                                                   |
| Server state | TanStack Query 5                                                                          | The backend is the read model; the frontend is a cache of it. Query keys per route id, WebSocket events update or invalidate them, the persister gives offline reading, and it runs unchanged in React Native. Replaces the hand-written 1 500-line store.                                                                                                                                                 |
| Client state | Zustand 5, small slices                                                                   | Only what the server does not own: selection, open compose sessions, panes, undo bar. Works in RN. Kept tiny on purpose; nothing server-derived goes there.                                                                                                                                                                                                                                                |
| Routing      | TanStack Router                                                                           | Typed routes and zod-validated search params (`/mail/$account/$folder?q=&m=`), so folder, message, search and settings get real URLs, back button and deep links (guidelines: filters live in the URL). Code-split per screen.                                                                                                                                                                             |
| Styling      | Tokens as CSS variables + CSS Modules, React Aria Components for behaviour                | Tokens from guidelines §3.1 in `packages/tokens` (CSS variables for web, a theme object for RN). Dark default, light optional with the same token names, no brand hue, Inter and JetBrains Mono self-hosted, base text 13 px, contrast test of every token pair. React Aria (Apache-2.0) gives accessible listbox, tree, menu, dialog and keyboard handling. No Tailwind: static CSS suits the strict CSP. |
| Editor       | Tiptap 3 (MIT core and extensions only, no Pro)                                           | ProseMirror underneath, mature paste handling, output is HTML the backend already sends. Lexical is the alternative; Tiptap wins on link/image extensions.                                                                                                                                                                                                                                                 |
| Testing      | Vitest 5 + Testing Library (components in jsdom), Playwright (journeys, screenshots, axe) | Vitest is already the repo's runner; Playwright already drives `e2e/har`. MSW mocks the API from the zod contract for component tests.                                                                                                                                                                                                                                                                     |
| Build        | Vite (current major, Rolldown), `vite-plugin-pwa` (Workbox, MIT) in the PWA milestone     | Fast dev server with proxy to `apps/api`, static output that `apps/api` serves. Biome as for the rest of the repo.                                                                                                                                                                                                                                                                                         |
| i18n         | i18next + react-i18next                                                                   | Works on web and RN, plurals via `Intl`; typed keys from the English catalogue; the guidelines' key and variable check runs in CI.                                                                                                                                                                                                                                                                         |
| Native       | Expo (SDK current), expo-router, expo-notifications, `react-native-webview` for bodies    | EAS builds, OTA updates, config plugins for the iOS Notification Service Extension.                                                                                                                                                                                                                                                                                                                        |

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
  reported rather than swallowed: silent drift between front and back is the failure we want loud.
- Precondition for the contract: browser-safe imports only (it is today: zod and types). A test in
  `packages/client` fails if the contract pulls `node:*`.
- **The contract is additive only until F3.** Rollback by image tag works only if the old frontend
  still runs on the new contract. Cleaning legacy shapes (snake_case, `counts_known`, mixed error
  bodies) is a contract v2 task after F3.

### WebSocket event store

- One connection manager: connect after `auth.me`, `ping` every 25 s, backoff 1 s to 30 s with jitter,
  revive on `visibilitychange`/`online`, stop on 4001/4003 or logout. Every frame parsed with
  `WsServerEvent`; an unknown or invalid frame is logged, never applied.
- A pure reducer `applyEvent(queryClient, event)` maps each event to cache updates
  (`message_flags` patches rows, `new_messages` prepends to INBOX/unified lists, `folder_counts` sets
  counts, `folders_synced` refetches the tree, `account_error` sets account status, `sync_complete`
  invalidates that folder…). Table-driven unit test per event of `specs/ws.md`.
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

- **Render route first (D3, prerequisite of F1).** `mail.renderBody`, `GET /api/mail/messages/:id/render`,
  returns the wrapped body (sanitized `html` + `darkCss`) as `text/html` with its own CSP:
  `sandbox allow-same-origin allow-popups allow-popups-to-escape-sandbox; default-src 'none';
  script-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:;
  form-action 'none'; base-uri 'none'; frame-ancestors 'self'`. The `sandbox` directive keeps the body inert when the URL
  is opened directly in a tab, where the iframe attribute does not apply. A `srcdoc` body would inherit
  the app CSP below and lose all its inline styles, so there is no `srcdoc` fallback.
- The iframe: `<iframe src=… title="Message body" sandbox="allow-same-origin allow-popups
  allow-popups-to-escape-sandbox">`. **Never `allow-scripts`, never `allow-forms`**, both asserted by a
  unit test and a Playwright check. `allow-same-origin` only lets the parent measure height, intercept
  link clicks (open in a new tab with `noopener`) and forward shortcut keys. Axe excludes the iframe
  content (third-party markup), not the iframe itself.
- The frontend does **no sanitizing of its own and never renders `html` outside the iframe** (D4); a
  corpus test checks the backend sanitizer's output.
- Native: the same document in `react-native-webview`. JavaScript cannot be turned off there while
  keeping a height probe, so JavaScript is on with a nonce-based CSP that allows only our probe script;
  navigation is intercepted to the system browser.

### Security

- App CSP (served by `apps/api`): `default-src 'self'; script-src 'self'; style-src 'self';
  img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self';
  object-src 'none'; base-uri 'self'; form-action 'self'`, tighter than today's (no `https:` images:
  remote images always go through the proxy; no inline styles, thanks to the render route).
  As served today: `style-src 'self' 'unsafe-inline'`, `img-src` still with `https:` (the images people write
  or keep in Écrire and in signatures are shown as written), `connect-src 'self'` plus the WebSocket origin of
  `APP_URL` (any `wss:` only without `APP_URL`), `font-src 'self' data:`.
- No `dangerouslySetInnerHTML` anywhere (Biome rule + grep test). Only HTML that came sanitized from the
  backend is ever rendered, and only inside the iframe.
- No tokens in `localStorage`; session cookie only on web. Logout clears IndexedDB and caches.
- Attachments open through the backend's `Content-Disposition: attachment` + `sandbox` CSP routes.
- Dependencies: `pnpm audit --prod --audit-level=high` in CI for the web app as for the backend.

## 4. Layout, ownership, parallel work

```
apps/web            React app (Vite), served by apps/api in the Docker image
apps/mobile         Expo app (not before F3)
apps/push-relay     plimail push relay, APNs/FCM forwarder (§5)
packages/client     API client, WS manager + reducer, query keys/hooks, Zustand slices, offline outbox
packages/ui         web primitives on React Aria + CSS Modules (Button, Panel, Badge, EmptyState, ErrorNotice, Skeleton, Toast, Tabs, Field, list, tree, dialog, menu)
packages/tokens     guidelines §3.1 tokens: CSS variables (web) and a TS theme (native), contrast test
packages/i18n       catalogues, typed keys, key/variable check, shared by web and mobile
e2e/web             Playwright journeys, visual snapshots, axe, the HAR parity gate
```

Dependencies one way: `contract` ← `client` ← `apps/web`, `apps/mobile`; `tokens` ← `ui` ← `apps/web`.
`packages/client` has no DOM or React Native import (tested), so it is shared as is.

### Ownership (D7)

| Area                                                                          | Owner                             |
| ----------------------------------------------------------------------------- | --------------------------------- |
| `packages/client`: WS reducer, sync state, offline cache, outbox              | laupernoe                         |
| Mail list, reading pane, render sandbox, keyboard model                       | laupernoe                         |
| Search, command palette, shortcuts (help, toggle)                             | laupernoe                         |
| Folders (create, rename, delete, empty), snooze, scheduled list               | laupernoe                         |
| Calendar UI                                                                   | laupernoe                         |
| PWA, `apps/push-relay`, native push                                           | laupernoe                         |
| `packages/tokens`, `packages/ui`, design direction                            | laupernoe leads, Theroxat reviews |
| `packages/client`: typed `call()` and its contract tests, `packages/contract` | Theroxat                          |
| Auth screens, lock, 2FA, passkeys, settings, admin                            | Theroxat                          |
| Compose, send, undo, schedule, signatures                                     | Theroxat                          |
| Calendar data and contract                                                    | Theroxat                          |
| App CSP, serving `apps/web` from `apps/api`, `Dockerfile` switch (F3)         | Theroxat                          |
| `packages/i18n` and the fr catalogue                                          | Theroxat                          |
| `e2e/web`, HAR parity gate                                                    | Theroxat                          |
| `apps/mobile` screens                                                         | split later by the same areas     |

### How agents work in parallel

1. **Foundations first, by hand-reviewed PRs** (F0): scaffold, tokens, the base `ui` primitives,
   `packages/client` with the WS reducer, the render route (D3), routing skeleton, CI (Biome,
   typecheck, Vitest, Playwright).
2. **Then one screen per agent**, each in its own worktree and PR, with no checkout of the old repo
   available. A screen brief lists: route, the contract route ids it calls, the WS events it reacts to,
   behaviour from §1, and its acceptance tests.
3. **Each screen PR carries**: component tests (MSW from the contract), one Playwright journey against
   `apps/api` + lab, an axe check with zero violations, and visual snapshots: dark and light at
   1280 px, plus dark at 390 px for list, reading and compose only. Snapshots are reviewed as images in
   the PR; a changed snapshot needs a sentence in the PR body.
4. Agents do not touch `packages/ui` or `packages/client` in a screen PR; a missing component or hook is
   its own small PR first (or a local component, promoted later).
5. **Parity gate**: the steps of `e2e/har/tests/journey.e2e.ts` (register, TOTP, allow lab, add account,
   read, reply + undo + send, move, delete, search, CalDAV event) are rewritten with role-based
   selectors for the new UI and must pass on the new backend. `e2e/diff` gets a new mode that compares
   **the set of routes called by two frontends** (not call counts; today it compares one frontend on
   two backends): every route the old frontend called in the HAR is called by the new one, and the new
   one calls no route outside the contract. Unexplained gaps block the cutover.

## 5. Milestones

F0 starts at **G4 green + 7 days**. The dates below assume G4 green by 2026-12-28, so F0 starts on
2027-01-04; each week G4 slips moves F0 to F3 by a week and is taken out of F4 and F5 scope, never out
of the end date. Compared with the first draft, three things are compressed: F1 (6 weeks to 4),
the PWA (4.5 weeks to 3) and native (no `apps/mobile` before F3, so 7 weeks for the beta, with a
2.5-week buffer to the release).

| Date       | Milestone                     | Done when                                                                                                                                                                                                                                                    |
| ---------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| until G4+7 | **Plan only**                 | This plan reviewed and merged; old frontend layer in the `Dockerfile` pinned by digest (stays pinned until F3, so a rollback is reproducible)                                                                                                                |
| 2027-01-15 | **F0 foundations**            | Scaffold merged, tokens + contrast test, `ui` primitives, `packages/client` + WS reducer tested, render route (D3) merged, CI green                                                                                                                          |
| 2027-02-12 | **F1 core mail**              | Login/2FA/passkeys/lock, sidebar, list, reading, compose (send, undo, drafts), search, shortcuts; daily use on staging by laupernoe                                                                                                                          |
| 2027-03-12 | **F2 V1 parity**              | Every V1 item of §1 (calendar, settings, admin, schedule, snooze, receipts, reactions), en + fr, axe clean, parity gate green. D1 decided here                                                                                                               |
| 2027-03-26 | **F3 cutover on mail.example.com** | Two weeks on staging (:9443) first; `Dockerfile` frontend stage switched to `apps/web`; **`users.preferences` written by the new app still read correctly by the old one** (rollback check); rollback = previous image tag. The image is then MIT end to end |
| 2027-04-16 | **F4 desktop PWA**            | Installable, `mailto:` handler, offline reading, outbox, push actions (Mark read/Archive), app badge                                                                                                                                                         |
| 2027-05-14 | **F5 native beta**            | Organisation developer accounts ready; TestFlight + Play internal track: accounts, unified inbox, read, compose, search, push (UnifiedPush first on Android, relay for iOS and FCM)                                                                          |
| 2027-06-01 | **F6 public release**         | Web + PWA tagged release, nine locales, store listings submitted (store review may land a few days later), docs                                                                                                                                              |

If F2 slips past 2027-03-19, F5 shrinks to push + inbox + read, and Capacitor (option A) becomes the
native path.

### Native push: what changes from `packages/push`

`packages/push` sends **Web Push** (RFC 8030 + aes128gcm, VAPID) to the `endpoint/p256dh/auth` rows of
`push_subscriptions`. Native apps cannot be reached that way directly, and a self-hosted instance cannot
hold the app publisher's APNs/FCM keys. So:

- **Keep Web Push as the only wire format.** Each native device registers a normal subscription
  (`auth.pushSubscribe`) whose endpoint is the **plimail push relay**
  (`https://push.plimail.selfhostr.io/v1/<device>`), with its own p256dh/auth keys generated on the
  device.
- The relay (`apps/push-relay`, MIT, run by selfhostr; self-hosters who build their own app run their
  own) accepts the Web Push POST, checks the VAPID JWT (rate limit per instance), and forwards the
  **still-encrypted** payload to APNs or FCM. It never sees content.
- The app decrypts: iOS in a Notification Service Extension, Android in the FCM service. Android uses
  **UnifiedPush** first, which is Web Push already and needs no relay.
- **No schema change**: the device kind (browser, relay, UnifiedPush) is derived from the endpoint
  host when needed, not stored. Small changes: payload stays under 4 KB encrypted (it does: title,
  sender, subject); the notification actions (mark read, archive) call the API with the app's
  credentials (D2); the subscribe route accepts the relay host (it is a URL like any other).
- **Limits.** The relay sees metadata: which instance pushes, when, and to which device token. It is
  documented as such, and Web Push and UnifiedPush users do not go through it.

## 6. Risks and open decisions

### Risks

| Risk                                                    | Mitigation                                                                                                                                     |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| G4 slips and eats into the frontend window              | F0 waits for G4 + 7 days; the slip comes out of F4/F5 scope, the end date holds                                                                |
| Parity takes longer than 2 months for 2 people          | Strict V1/later split above; one screen per agent; F2 is a gate: cut scope, not tests                                                          |
| Clean-room leak (copying old code, CSS or locale text)  | Old repo never available in agent worktrees; behaviour briefs only; strings rewritten                                                          |
| Rollback breaks (contract or preferences changed)       | Contract additive only until F3; preferences round-trip check in F3; old layer pinned by digest                                                |
| Silent staleness (WS gaps, cache shows old data)        | Invalidate on reconnect, visible sync state, parse every frame, response schema checks                                                         |
| Rendering regressions (bodies that looked right before) | `e2e/diff` render corpus screenshotted in both frontends before cutover                                                                        |
| Store accounts expose personal details                  | Individual Apple accounts show the seller's legal name, Google Play publishes contact details: organisation accounts (D-U-N-S) before F5 (D10) |
| Store review (Apple) for a client needing a server      | Demo instance + test account in the submission; start TestFlight review at F5, not F6                                                          |
| Push relay is a central service                         | Content-free (encrypted), open source, self-hostable, metadata documented; Web Push and UnifiedPush need none                                  |
| Flaky visual snapshots                                  | Reduced matrix (§4), fonts self-hosted, animations off in tests                                                                                |

### Decisions

| #   | Decision                                       | Position                                                                                                                                                                                            |
| --- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Web + Expo (B) vs PWA wrapped in Capacitor (A) | B as the direction. No `apps/mobile` before F3. Decided for real at F2 (2027-03-12), A as the fallback                                                                                              |
| D2  | Native auth                                    | Per-device Bearer token on the existing `api_tokens` table (hash, scopes, expiry, last use, no migration), revocable in settings, after F3. It bypasses the `X-Requested-With` CSRF check by design |
| D3  | `mail.renderBody` route with its own CSP       | Yes, before F1, CSP of §3. Contract change by Theroxat                                                                                                                                              |
| D4  | Second sanitizing pass in the frontend         | No: one sanitizer, the backend's, plus a corpus test of its output and the `allow-scripts`/`allow-forms` checks                                                                                     |
| D5  | Themes and layouts                             | Guidelines §6: tokens §3.1, dark default, light optional, density, list position. Preferences compatible with the old frontend                                                                      |
| D6  | Languages                                      | en + fr at F3 as a stated deviation, nine locales at F6 through Weblate                                                                                                                             |
| D7  | Ownership                                      | Table in §4                                                                                                                                                                                         |
| D8  | Plugins (GTD) in the new frontend              | Not before the public release                                                                                                                                                                       |
| D9  | Push relay                                     | `push.plimail.selfhostr.io`, run by selfhostr, metadata in Limits (§5). UnifiedPush first on Android. Decided after F3, with D10                                                                    |
| D10 | Store developer accounts                       | Organisation accounts (D-U-N-S) and who pays: open, to settle before F5                                                                                                                             |
