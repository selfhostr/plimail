# Changelog

## Unreleased

- Team chat: each channel's mark has its own colour; a message that is just a link is one block with its preview.
- Emoji are no longer animated.
- iPhone: the number on the app icon goes away by itself once everything was read on another device. Update the server
  and the push relay; the relay first or last, either works.
- The decorations around the chat photos are removed (their images could not be licensed).
- The push relay can change its name without losing a phone (`PUSH_RELAY_PREVIOUS_URLS`).
- Web: a dragged folder or favorite shows where it will land, as a faded row that opens at that place. "Move up" and
  "Move down" left the folder menu; Alt + arrows still reorder.

## 0.2.0 (2026-12-28)

### Mail

- **Newsletters**: one page lists every sender of the last 90 days that can be unsubscribed from. Plimail asks for it
  itself when the sender allows a one-click request; otherwise it opens the sender's page or prepares the mail.
  "Unsubscribed" is shown only when it is true.
- **Promotions**: an optional folder for advertising, off by default and per account. Contacts, replies, orders,
  invoices, codes and mail with an attachment always stay in the inbox, and nothing is ever deleted. A trial mode shows
  what would be moved. Needs a mail server with the IMAP `MOVE` command.
- After an answer lost on the way, a mail is no longer sent twice, and a scheduled one is no longer lost.
- Much faster search on large mailboxes, conversations with all their mails together, encrypted drafts.

### Calendar

- New week view with one row per calendar for all-day events, new month and list views, and a new event window.
- Click the date to jump to a day, search always visible, the last calendar used is kept.

### Team chat and voice

- Team chat for an organisation: channels, direct messages, posts, replies, reactions, files and incoming webhooks.
- Voice rooms with camera and screen sharing, with an optional LiveKit server.

### Assistant

- An optional assistant for mail, calendar and writing, with the provider and key set by the administrator.

### Administration and security

- A **setup code**, written in the server log, is asked for the first account of a new server.
- Settings are a full page, simpler, with a search that finds every setting.
- Backups can be encrypted and include the team chat; private messages are left out of a backup without secrets.
- Identity confirmation before sensitive changes, a recovery address, and many limits against abuse.

### Apps

- Native apps for iPhone (0.1.40) and Android (0.1.37), in testing: mail, calendar, contacts, team chat, voice rooms,
  offline mail, scheduled mails, newsletters and Promotions.
- The push relay is now written in Rust. Phones that are already registered keep working.

### Upgrading

- Back up the database first. The migrations run by themselves at the first start and only add to the schema.
- A server that already has an account is never asked for a setup code.

## 0.1.1 (2026-12-11)

- First public versions: unified inbox, CalDAV and CardDAV, rules, PGP, passkeys and the admin page.
