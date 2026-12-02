// API answers for development without a backend (`vite --mode mock`) and for component tests. Each is
// typed from the contract's response schema and parsed with it in `fixtures.test.ts`, so a contract change
// that they no longer match fails the build. The data is the one of `docs/design/Main.dc.html`.
import type {
  Account,
  AccountWithAliases,
  Calendar,
  MailFolder,
  MeUser,
  Occurrence,
  UnreadCounts,
} from '@plimail/contract';
import type { z } from 'zod';

type In<S extends z.ZodType> = z.input<S>;

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const me: In<typeof MeUser> = {
  id: id(1),
  username: 'noe',
  displayName: 'Noé',
  avatar: null,
  isAdmin: true,
  totpEnabled: true,
  hasPassword: true,
  hasLockPin: false,
  locked: false,
};

function account(n: number, name: string, email: string): In<typeof AccountWithAliases> {
  const base: In<typeof Account> = {
    id: id(100 + n),
    name,
    sender_name: 'Noé',
    email_address: email,
    color: '#8a919c',
    icon: null,
    protocol: 'imap',
    imap_host: 'imap.example.test',
    imap_port: 993,
    imap_tls: true,
    imap_skip_tls_verify: false,
    smtp_host: 'smtp.example.test',
    smtp_port: 465,
    smtp_tls: 'SSL',
    auth_user: email,
    smtp_auth_user: null,
    oauth_provider: null,
    oauth_public_client: false,
    enabled: true,
    include_in_unified_inbox: true,
    notifications_muted: false,
    last_sync: '2026-11-30T08:00:00.000Z',
    sync_error: null,
    sync_error_code: null,
    sort_order: n,
    folder_mappings: {},
    signature: null,
    signature_id: null,
    signature_enabled: false,
    created_at: '2026-01-01T00:00:00.000Z',
    categorization_enabled: false,
    auto_cc_addresses: [],
    auto_bcc_addresses: [],
  };
  return { ...base, aliases: [] };
}

export const accounts: In<typeof AccountWithAliases>[] = [
  account(1, 'Perso', 'noe@perso.test'),
  account(2, 'selfhostr', 'noe@selfhostr.test'),
  account(3, 'Gmail', 'noe@gmail.test'),
  account(4, 'Proton', 'noe@proton.test'),
  account(5, 'Association', 'noe@asso.test'),
  account(6, 'Factures', 'factures@perso.test'),
];

const unreadByAccount = [3, 2, 5, 1, 1, 0];

export const unreadCounts: In<typeof UnreadCounts> = {
  total: unreadByAccount.reduce((a, b) => a + b, 0),
  byAccount: Object.fromEntries(accounts.map((a, i) => [a.id, unreadByAccount[i] ?? 0])),
  snapshots: {},
  complete: true,
  snoozed: 0,
  scheduled: { pending: 0, attention: 0 },
};

function folder(
  accountIndex: number,
  n: number,
  path: string,
  specialUse: string | null,
  unread: number,
): In<typeof MailFolder> {
  const acc = accounts[accountIndex];
  if (!acc) throw new Error(`no account ${accountIndex}`);
  return {
    id: id(1000 + accountIndex * 100 + n),
    account_id: acc.id,
    path,
    name: path.split('/').at(-1) ?? path,
    delimiter: '/',
    special_use: specialUse,
    no_select: false,
    total_count: 40 + n,
    unread_count: unread,
    cached_total_count: 40 + n,
    cached_unread_count: unread,
    counts_known: true,
    counts_stale: false,
  };
}

/** Folders by account id. Listed in server order, which is not the display order. */
export const folders: Record<string, In<typeof MailFolder>[]> = Object.fromEntries(
  accounts.map((a, i) => [
    a.id,
    [
      folder(i, 5, 'Trash', '\\Trash', 0),
      folder(i, 1, 'INBOX', '\\Inbox', unreadByAccount[i] ?? 0),
      folder(i, 3, 'Drafts', '\\Drafts', 0),
      folder(i, 2, 'Sent', '\\Sent', 0),
      folder(i, 4, 'Archive', '\\Archive', 0),
    ],
  ]),
);

function calendar(n: number, name: string, color: string): In<typeof Calendar> {
  return {
    id: id(5000 + n),
    accountId: id(4000),
    accountName: 'Radicale',
    name,
    serverName: name,
    displayName: null,
    ignored: false,
    color,
    visible: true,
    readOnly: false,
  };
}

export const calendars: In<typeof Calendar>[] = [
  calendar(1, 'Travail', '#4b6bff'),
  calendar(2, 'Perso', '#2fd17c'),
];

function occurrence(n: number, calendarIndex: number, summary: string, start: Date, minutes: number) {
  const cal = calendars[calendarIndex];
  if (!cal) throw new Error(`no calendar ${calendarIndex}`);
  const value: In<typeof Occurrence> = {
    id: id(6000 + n),
    eventId: id(6000 + n),
    calendarId: cal.id,
    readOnly: false,
    summary,
    location: null,
    description: null,
    url: null,
    allDay: false,
    start: start.toISOString(),
    end: new Date(start.getTime() + minutes * 60_000).toISOString(),
    timezone: null,
    status: 'CONFIRMED',
    organizer: null,
    attendees: [],
    reminderMinutes: null,
    recurrenceId: null,
    isRecurring: false,
    recurrence: null,
    recurrenceCustom: false,
    organizerIsMe: true,
    myStatus: null,
  };
  return value;
}

function at(now: Date, daysAhead: number, hours: number, minutes: number): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + daysAhead);
  d.setHours(hours, minutes, 0, 0);
  return d;
}

/** Tomorrow at 10:00, and the next Thursday at least two days away at 14:30, in local time. */
export function upcomingEvents(now: Date): In<typeof Occurrence>[] {
  const toThursday = (4 - now.getDay() + 7) % 7;
  const thursday = toThursday >= 2 ? toThursday : toThursday + 7;
  return [
    occurrence(1, 0, 'Point shadow run', at(now, 1, 10, 0), 30),
    occurrence(2, 1, 'Dentiste', at(now, thursday, 14, 30), 60),
  ];
}

/** The stored preferences of the mockups: dark theme, French, threads on, remote images blocked. */
export const preferences = {
  theme: 'dark',
  language: 'fr',
  threadedView: true,
  blockRemoteImages: true,
};
