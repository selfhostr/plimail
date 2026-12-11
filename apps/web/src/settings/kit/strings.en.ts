import type { Shape } from '../../i18n/core.ts';
import type { kAgo as frAgo, k as frK } from './strings.ts';
export const k: Shape<typeof frK> = {
  cancel: 'Cancel',
  info: 'More information',
  save: 'Save',
  add: 'Add',
  edit: 'Edit',
  remove: 'Remove',
  rename: 'Rename',
  more: (what: string) => `More actions: ${what}`,
  foldShow: (count?: number | null) => (count == null ? 'Show' : `Show (${count})`),
  foldShowLabel: (what: string, count?: number | null) =>
    count == null ? `Show: ${what}` : `Show: ${what} (${count})`,
  foldHide: 'Hide',
  foldHideLabel: (what: string) => `Hide: ${what}`,
  pending: 'One moment…',
  loading: 'Loading…',
  loadError: "Couldn't load this section. Try again in a moment.",
  saveError: "Couldn't save. Try again in a moment.",
  unavailable: 'Not available on this server yet.',
  /** The subtitle under the title of each tab. */
  hints: {
    general: 'Applies to all your accounts, on this device and the others.',
    accounts: 'Your mailboxes, calendars and address books, their sync status, and your data.',
    mail: 'Rules and filters, autoreply, signatures, labels and notifications.',
    calendar: 'The calendars shown, the time zone, and the synced address books.',
    security: 'Password, two-factor authentication, passkeys, tokens and sessions.',
    ai: 'Summarize, translate, write. Nothing is sent while it is turned off.',
    system: 'Version, what is new and sync.',
  },
  /** The subtitle under the title of each page a tab stacks. */
  partHints: {
    behaviour: 'How mail reacts to your actions.',
    compose: 'The font, size and color of the text of each new message.',
    shortcuts: 'The keys for the actions of the message list.',
    accounts: 'Your mailboxes, CalDAV calendars and CardDAV address books, and their sync status.',
    data: 'Export, import, remove an account or delete your Plimail account.',
    signatures: 'A library of signatures, then which one goes with each account and each identity.',
    labels: 'Free-form labels to put on your emails, kept on the IMAP server.',
    rules: 'What happens to incoming mail: Plimail rules and server filters.',
    autoreply: 'An automatic reply while you are away, account by account, once per sender.',
    notifications: 'Notifications from this browser, and the accounts that send them.',
    calendar: 'The calendars shown, the time zone and the first day of the week.',
    contacts: 'The synced address books and what they contain.',
    about: 'The version, licenses and source code.',
    'whats-new': 'What is new in recent versions.',
    advanced: 'The server version, sync and the search index.',
  },
};

export const kAgo: Shape<typeof frAgo> = {
  now: 'just now',
  minutes: (m: number) => `${m} min ago`,
  hours: (h: number) => `${h} h ago`,
  yesterday: 'yesterday',
  days: (d: number) => `${d} days ago`,
};
