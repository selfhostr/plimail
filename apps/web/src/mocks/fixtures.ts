// API answers for development without a backend (`vite --mode mock`) and for component tests. Each is
// typed from the contract's response schema and parsed with it in `fixtures.test.ts`, so a contract change
// that they no longer match fails the build. The data is the one of `apps/web/e2e/mockups/Main.dc.html`.
import type {
  Account,
  AccountWithAliases,
  Calendar,
  MailFolder,
  MeUser,
  Occurrence,
  UnreadCounts,
} from '@plimail/contract';
import { CALENDAR_COLORS } from '@plimail/contract';
import type { z } from 'zod';
import { ACCOUNT_COLORS } from '../accounts/palette.ts';

type In<S extends z.ZodType> = z.input<S>;

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const me: In<typeof MeUser> = {
  id: id(1),
  username: 'noe',
  displayName: 'Noé',
  avatar: null,
  avatarColor: 0,
  isAdmin: true,
  totpEnabled: true,
  hasPassword: true,
  hasLockPin: false,
  lockPinLength: null,
  locked: false,
  createKeys: true,
};

function account(n: number, name: string, email: string): In<typeof AccountWithAliases> {
  const base: In<typeof Account> = {
    id: id(100 + n),
    name,
    sender_name: 'Noé',
    email_address: email,
    color: ACCOUNT_COLORS[(n - 1) % ACCOUNT_COLORS.length] ?? '#8a919c',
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

/** A parent that cannot be opened, with two sub-folders: the Association account shows them as a tree. */
const projectFolders: In<typeof MailFolder>[] = [
  { ...folder(4, 6, 'Projets', null, 0), no_select: true },
  folder(4, 7, 'Projets/Copropriété', null, 2),
  folder(4, 8, 'Projets/Rénovation', null, 0),
  // Under the special Archive, two levels deep: the icons of every level stay in one column.
  folder(4, 9, 'Archive/2025', null, 0),
  folder(4, 10, 'Archive/2025/Banque', null, 0),
];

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
      ...(i === 4 ? projectFolders : []),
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
  calendar(1, 'Perso', '#4b6bff'),
  calendar(2, 'selfhostr', '#2fd17c'),
  calendar(3, 'Famille', '#f2b033'),
  calendar(4, 'Jours fériés', '#c9cdd3'),
];
// What the server adds to each: the palette less the colours of the other calendars.
for (const cal of calendars) {
  cal.reminders = true;
  cal.accountReminders = true;
  cal.eventColors = CALENDAR_COLORS.filter((c) => !calendars.some((o) => o.id !== cal.id && o.color === c));
}

function occurrence(
  n: number,
  calendarIndex: number,
  summary: string,
  start: Date,
  minutes: number,
  location: string | null = null,
) {
  const cal = calendars[calendarIndex];
  if (!cal) throw new Error(`no calendar ${calendarIndex}`);
  const value: In<typeof Occurrence> = {
    // As the server builds it: the event, then which occurrence of it (none here).
    id: `${id(6000 + n)}:`,
    eventId: id(6000 + n),
    calendarId: cal.id,
    readOnly: false,
    summary,
    location,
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
    color: null,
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

/** The week of the Agenda mockup (30 November to 6 December 2026, Europe/Zurich), as the agenda shows it. */
export function mockupWeekEvents(): In<typeof Occurrence>[] {
  const zurich = (day: string, time: string) => new Date(`2026-${day}T${time}:00+01:00`);
  const ev = (n: number, cal: number, title: string, day: string, from: string, to: string, loc?: string) =>
    occurrence(
      10 + n,
      cal,
      title,
      zurich(day, from),
      (zurich(day, to).getTime() - zurich(day, from).getTime()) / 60_000,
      loc ?? null,
    );
  return [
    ev(1, 1, 'Revue backend', '11-30', '09:00', '10:00'),
    ev(2, 1, 'Point shadow run', '12-01', '10:00', '11:00', 'Visio'),
    {
      ...ev(3, 0, 'Déjeuner Sophie', '12-01', '12:00', '13:30', 'Café du Marché, Lausanne'),
      attendees: [{ name: 'Sophie Rey', email: 'sophie@example.org', status: 'ACCEPTED' }],
    },
    ev(4, 1, 'Maquettes UI', '12-01', '15:00', '17:00'),
    ev(5, 1, 'Bascule G4, répétition', '12-02', '09:00', '11:30'),
    ev(6, 0, 'Dentiste', '12-03', '14:30', '15:30', 'Rue du Lac 12, Vevey'),
    ev(7, 0, 'Sport', '12-04', '18:00', '19:00'),
    ev(8, 2, 'Repas de famille', '12-06', '12:00', '14:00', 'Chez Maman, Fribourg'),
  ];
}

/** The weeks of the week, day and list mockups (14 to 27 December 2026, Europe/Zurich). */
export function mockupDecemberEvents(): In<typeof Occurrence>[] {
  const zurich = (day: string, time: string) => new Date(`2026-${day}T${time}:00+01:00`);
  const ev = (
    n: number,
    cal: number,
    title: string,
    day: string,
    from: string,
    to: string,
    loc?: string,
    ask = false,
  ) => {
    const o = occurrence(
      100 + n,
      cal,
      title,
      zurich(day, from),
      (zurich(day, to).getTime() - zurich(day, from).getTime()) / 60_000,
      loc ?? null,
    );
    return ask ? { ...o, myStatus: 'NEEDS-ACTION', organizerIsMe: false } : o;
  };
  const whole = (n: number, cal: number, title: string, first: string, last: string) => ({
    ...occurrence(200 + n, cal, title, zurich(first, '00:00'), 60),
    allDay: true,
    start: `2026-${first}`,
    end: `2026-${last}`,
  });
  return [
    ev(1, 1, 'Point hebdo', '12-14', '09:00', '09:30', 'Visio'),
    ev(2, 1, 'Appel fournisseur', '12-14', '11:00', '12:00', 'Visio'),
    ev(3, 1, 'Comptabilité', '12-14', '14:00', '15:30'),
    ev(4, 0, 'Dentiste', '12-15', '08:30', '09:15', 'Sierre'),
    ev(5, 1, 'Atelier maquettes', '12-15', '10:00', '12:00', 'Salle 2'),
    ev(6, 1, 'Facturation', '12-15', '14:00', '15:00'),
    ev(7, 0, 'Cinéma', '12-15', '19:00', '21:00'),
    ev(8, 1, 'Point produit', '12-16', '09:00', '09:30', 'Visio'),
    ev(9, 1, 'Revue de la version', '12-16', '10:00', '11:00', 'Salle 2'),
    ev(10, 0, 'Déjeuner avec Léa', '12-16', '12:00', '13:15', 'Café du Marché'),
    ev(11, 1, 'Préparer la démo', '12-16', '14:30', '16:00'),
    ev(12, 0, 'Sport', '12-16', '18:30', '19:30'),
    ev(13, 1, 'Montage du stand', '12-17', '09:00', '10:00', 'Lausanne'),
    ev(14, 1, 'Réunion client', '12-17', '14:00', '15:30', 'Salle 1', true),
    ev(15, 0, 'Appel banque', '12-17', '14:30', '15:30'),
    ev(16, 1, 'Démo client', '12-18', '10:00', '11:00', 'Visio'),
    ev(17, 0, 'Train pour Sion', '12-18', '16:30', '17:30', 'Voie 4'),
    ev(18, 2, 'Marché de Noël', '12-19', '15:00', '17:00', 'Sion'),
    ev(19, 2, 'Repas de famille', '12-19', '19:30', '21:00'),
    ev(20, 1, 'Point hebdo', '12-21', '09:00', '09:30', 'Visio'),
    ev(21, 1, 'Bilan de l’année', '12-21', '13:30', '14:30', 'Salle 2'),
    ev(22, 2, 'Courses de Noël', '12-22', '18:00', '19:00'),
    ev(23, 2, 'Réveillon', '12-24', '19:00', '22:00', 'Sion'),
    whole(1, 3, 'Salon à Lausanne', '12-17', '12-19'),
    whole(2, 2, 'Anniversaire de Zoé', '12-19', '12-20'),
    whole(3, 3, 'Noël', '12-25', '12-26'),
  ];
}

/**
 * What `GET /api/auth/preferences` answers for the mockups: the dark theme (`selfhostr`), French, threads on,
 * and the effective values the API always adds (checked against the contract by fixtures.test.ts).
 */
export const preferences = {
  theme: 'selfhostr',
  language: 'fr',
  groupByConversation: true,
  // The legacy list tests read the compact conversation rows; the conversations-together tests turn this on.
  keepConversationsTogether: false,
  blockRemoteImages: true,
  remoteImages: 'ask',
  remoteImagesKnown: true,
  markReadBehavior: 'immediate',
  markReadDelay: '1',
  replyDefault: 'reply',
  shortcutsEnabled: true,
  undoSend: true,
  undoSendDelay: 10,
  tasksEnabled: true,
};
