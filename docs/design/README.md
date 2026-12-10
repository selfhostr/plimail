# Design reference

The validated mockups of the web app (French UI, dark theme, 1440 × 900). They are the visual reference
for every screen: colours, Inter, sizes, spacing and icons are taken from them as they are. Where they
disagree with the tokens of the selfhostr guidelines, the mockups win.

| File                      | Screen                                                                 |
| ------------------------- | ---------------------------------------------------------------------- |
| `Main.dc.html`            | Mail: left column, message list, reading pane                          |
| `Ecrire.dc.html`          | Compose, in place of the reading pane                                  |
| `Agenda.dc.html`          | Calendar                                                               |
| `Contacts.dc.html`        | Contacts                                                               |
| `Taches.dc.html`          | Tasks                                                                  |
| `Reglages.dc.html`        | Settings as a full page                                                |
| `ReglagesPanneau.dc.html` | Settings as a panel on the right: dropped, settings are a full page    |
| `canvas.json`             | The design canvas that lays the boards out; not needed to read a board |

The other boards of the canvas (Focus, Triage, Comptes) were dropped and are not kept here.

The boards follow the type scale and spacing of `packages/tokens`: five font sizes (11, 12, 13, 14 and
18 px, by role), padding, margin and gap on a 4 px grid, one height per kind of control (32, 28, 24 px). They
were moved to it together with the app, one step smaller and denser than the first drawings, at the user's
request. Avatar initials, emoji and file-type plates keep the size of their glyph.

## Reading a mockup

Each file is a board of the design tool: plain HTML and inline styles, with `<sc-for>`, `<sc-if>` and
`{{…}}` templates filled by the `<script type="text/x-dc">` at the bottom (its `renderVals()` holds the
sample data and the default state). Opened directly in a browser, the templates show unexpanded.
`apps/web/e2e/dc-render.ts` expands them the way the tool does, which is what the visual test uses.

## How the app uses them

- `packages/tokens` holds the values read off these files (`tokens.ts`, generated `tokens.css`), with a
  contrast test of every text pair they use.
- `packages/ui` icons are the SVG paths of these files; a test fails if an icon is not drawn here
  (except `Folder` and `Spam`, which the mockups do not show).
- `apps/web/e2e/shell.spec.ts` renders `Main.dc.html` and the app's left column at 1440 × 900 in
  Chromium, with the same Inter files, and compares them pixel by pixel (`test-results/visual/`).

A new screen starts from its board here, uses the tokens and `packages/ui`, and adds the same kind of
visual comparison for its own area.

## Captures

`captures/` holds what the F0 shell looked like when it was merged: the left column of the mockup, of the
app and their pixel diff side by side (`f0-left-column-mockup-app-diff.png`, 0 differing pixels at
1440 × 900), and the whole app on `/mail` (`f0-shell-mail.png`). The test regenerates them in
`apps/web/test-results/visual/`.

`compose-app-mockup-diff.png`: the compose pane of the app, of `Ecrire.dc.html` and their pixel diff
(`apps/web/e2e/compose.spec.ts`, regenerated in `apps/web/test-results/visual-compose/`).
The complete composer has no mockup of its own: `compose-*.png` (suggestions with a recent recipient, an
invalid address, the sender's signature and a file being read, the check before sending, a draft reopened
from Brouillons, a reply with its quote unfolded, a forward with the original's files, a pasted picture, the
light theme) come from the same spec, in `apps/web/test-results/compose-complete/`.
The agenda: `captures/calendar-mockup-app-diff.png` (mockup, app, pixel diff; 0.005 % of pixels differ at 1440 × 900 with the mockup's week injected by fixtures) and `captures/calendar-app.png`, from `apps/web/e2e/calendar.spec.ts`.
The agenda: `captures/calendar-mockup-app-diff.png` (mockup, app, pixel diff; 0.005 % of pixels differ at 1440 × 900 with the mockup's week injected by fixtures) and `captures/calendar-app.png`, from `apps/web/e2e/calendar.spec.ts`. The day and month views, the event form and the search are in `captures/calendar-day.png`, `calendar-month.png`, `calendar-form.png` and `calendar-search.png`.
The agenda: `captures/calendar-mockup-app-diff.png` (mockup, app, pixel diff; 0.056 % of pixels differ at 1440 × 900 with the mockup's week injected by fixtures, once what was added on purpose is masked out of both: Liste, print and search buttons, the calendars' colours and menus, the events' calendar colours, the hours past 19:00. The test fails above 1 %) and `captures/calendar-app.png`, from `apps/web/e2e/calendar.spec.ts`. The day and month views, the event form and the search are in `captures/calendar-day.png`, `calendar-month.png`, `calendar-form.png` and `calendar-search.png`.

`mail-app-mockup-diff.png` is the mail screen (`apps/web/e2e/mail.spec.ts`): the app on the mockup's open
thread, the mockup and their pixel diff, at 1440 × 900. The test regenerates it in
`apps/web/test-results/visual-mail/`.

`captures/mail-extras/` shows the mail screen's additions, which have no mockup of their own and reuse the
Main mockup's surfaces, menus and rows: the selection bar, the undo bar, the move menu, a folder's menu,
the whole thread under the open message, the remote images bar, a PDF preview, the original headers, the
snooze menu and the snoozed view, and the scheduled sends. `apps/web/e2e/mail-extras.spec.ts` and
`mail-pdf.spec.ts` regenerate them in `apps/web/test-results/mail-extras/`, with axe on each state.

The AI assistant (`apps/web/e2e/ai.spec.ts`): `captures/ai-menu-mockup-app-diff.png` is its menu against
`aiOpen` of `Main.dc.html` (mockup, app, pixel diff; 2.58 % of the menu's pixels differ, all in the
antialiasing of its text). `ai-summary.png`, `ai-tasks.png` and `ai-event.png` show the answer panel under the
mail's header, `ai-settings.png` Réglages › Assistant IA. No mockup draws those.

The sign-in screens (no mockup: the visual language of the boards above): `captures/auth-*.png`, sign-in, wrong
password, too many attempts, expired session, TOTP, forced authenticator setup, invitation, forgot and reset
password, lock screen, from `apps/web/e2e/auth.spec.ts` (which also runs axe on each, in both themes).
