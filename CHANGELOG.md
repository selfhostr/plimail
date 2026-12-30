# Changelog

## 0.3.1 (2026-12-31)

### Team chat

- Mark a conversation as unread, leave a channel, and delete a direct message. Deleting one clears it for you only:
  the other person keeps theirs. If they write again, it opens with the new messages only.
- Web: people come before the channels. Each person can put the channels first again.
- Web: a picture opens large in the middle again. It opened tiny, in a corner, in 0.3.0.

### PIN screen

- Web and iPhone: signing out from the PIN screen asks first.
- Web: once the PIN is typed, the keyboard goes back to the window that was open.

### iPhone 0.1.42 and Android 0.1.39 (in testing)

- Mark as unread, leave or delete a channel, and delete a direct message, from a long press or from the conversation.

## 0.3.0 (2026-12-30)

### Mail

- The Promotions folder belongs to its mailbox, the provider's own one too, with one icon everywhere.
- Web: a dragged folder or favorite shows where it will land, as a faded row that opens at that place. "Move up" and
  "Move down" left the folder menu; Alt + arrows still reorder.

### Calendar

- Invitation routes refuse a message id that is not valid, and the name of an exported calendar is escaped.

### Team chat

- Each channel's mark has its own colour, the same on every device. People and bots are rows like the channels, bots
  last.
- A message that is just a link is one block with its preview.
- Emoji are no longer animated.
- The decorations around the chat photos are removed (their images could not be licensed).

### Push relay

- The relay can change its name without losing a phone (`PUSH_RELAY_PREVIOUS_URLS`).
- iPhone: the number on the app icon goes away by itself once everything was read on another device. Update the server
  and the push relay, in either order.

### iPhone 0.1.41 and Android 0.1.38 (in testing)

- Folders as a tree, one mailbox at a time, also when moving a mail.
- The agenda is kept on the phone and shows before the server answers.
- Plimail's contacts can show in the phone's own contacts, one way only, off by default.
- An event or a contact being moved to another account survives the end of the app.
- A phone set to a language Plimail does not have reads English.
- iPhone: many fixes for stability, the keyboard, previews, large text and the PIN screen.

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
