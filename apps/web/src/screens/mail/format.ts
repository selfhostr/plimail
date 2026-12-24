// What the list and the reading pane print: day groups, times, senders, recipients, attachment sizes.

import { isEncryptedSnippet } from '@plimail/contract';
import { currentTimeFormat, locale, timeOptions } from '../../i18n/core.ts';
import { dayDiff } from '../../shell/when.ts';
import { t } from '../../strings.ts';

/**
 * The formatters, made once: `toLocaleDateString` builds a new one on each call, which costs tens of
 * microseconds, and the list formats several dates per row over thousands of rows.
 */
const formats = {
  time: { hour: '2-digit', minute: '2-digit' },
  dayMonth: { day: 'numeric', month: 'short' },
  dayMonthYear: { day: 'numeric', month: 'short', year: 'numeric' },
  full: { dateStyle: 'full', timeStyle: 'short' },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

/** Keyed by language too: the formatters made in one language are not the ones of the next. */
const made = new Map<string, Intl.DateTimeFormat>();

function format(date: Date, kind: keyof typeof formats): string {
  const tag = locale();
  const key = `${tag}:${currentTimeFormat()}:${kind}`;
  let f = made.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(tag, { ...formats[kind], ...timeOptions() });
    made.set(key, f);
  }
  return f.format(date);
}

function hhmm(date: Date): string {
  return format(date, 'time');
}

/** The heading of the group a message falls in: today, then everything older (the row carries its own date). */
export function groupLabel(iso: string | null, now: Date): string {
  if (!iso) return t.messages.noDate;
  const date = new Date(iso);
  const diff = dayDiff(date, now);
  if (diff >= 0) return t.today;
  return t.messages.older;
}

/** The time column of a row under its day heading: the hour today and yesterday, the day before that. */
export function rowTime(iso: string | null, now: Date): string {
  if (!iso) return '';
  const date = new Date(iso);
  const diff = dayDiff(date, now);
  if (diff >= 0) return hhmm(date);
  if (diff === -1) return t.messages.yesterday;
  return format(date, 'dayMonth');
}

/** The time of a message of an open thread, which has no day heading of its own. */
export function threadTime(iso: string | null, now: Date): string {
  if (!iso) return '';
  const date = new Date(iso);
  const diff = dayDiff(date, now);
  if (diff >= 0) return hhmm(date);
  if (diff === -1) return t.messages.yesterday;
  return format(date, 'dayMonth');
}

/** The date beside the sender in the reading pane. */
export function readingDate(iso: string | null, now: Date): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (dayDiff(date, now) === 0) return hhmm(date);
  const sameYear = date.getFullYear() === now.getFullYear();
  const day = format(date, sameYear ? 'dayMonth' : 'dayMonthYear');
  return `${day}, ${hhmm(date)}`;
}

/** The full date and time, for the tooltip of a shortened one. */
const fullDates = new Map<string, string>();

/** The `title` of every row: the long date format is the dearest one, and a scroll draws each row again. */
export function fullDate(iso: string | null): string | undefined {
  if (!iso) return undefined;
  let text = fullDates.get(iso);
  if (text === undefined) {
    if (fullDates.size >= 5000) fullDates.clear();
    text = format(new Date(iso), 'full');
    fullDates.set(iso, text);
  }
  return text;
}

export type Sender = { name: string | null; email: string | null };

/**
 * A display name as the person would write it. Mail imported from the old backend carries names such as
 * "no-reply@x.com (Infomaniak)" or "Martin Élodie (rebecca@x.ch)": the address is shown on its own already, so
 * it is dropped from the name (the part in parentheses is the name when the address comes first).
 */
export function cleanName(name: string | null | undefined): string {
  const raw = (name ?? '').trim();
  const lead = /^<?[^\s<>()@]+@[^\s<>()@]+>?\s*\((.+)\)$/.exec(raw);
  if (lead?.[1]) return lead[1].trim();
  const trail = /^(.+?)\s*[(<][^\s<>()@]+@[^\s<>()@]+[)>]$/.exec(raw);
  if (trail?.[1]) return trail[1].trim();
  return raw;
}

/** "Moi" for the user's own addresses, else the display name, else the address. */
export function senderLabel(sender: Sender, ownAddresses: ReadonlySet<string>): string {
  const email = sender.email?.trim().toLowerCase() ?? '';
  if (email && ownAddresses.has(email)) return t.messages.me;
  return cleanName(sender.name) || sender.email?.trim() || t.messages.noSender;
}

/**
 * The address a list row's avatar stands for. For mail the user sent it is the first recipient who is not the
 * user (their own domain's favicon would be the same on every row of Envoyés); otherwise the sender.
 */
export function avatarEmail(
  sender: string | null,
  to: readonly { email: string }[] | null | undefined,
  ownAddresses: ReadonlySet<string>,
): string | null {
  if (!sender || !ownAddresses.has(sender.trim().toLowerCase())) return sender;
  const other = (to ?? []).find((a) => a.email.trim() && !ownAddresses.has(a.email.trim().toLowerCase()));
  return other?.email.trim() ?? sender;
}

/**
 * Whether the mailbox chip of an open mail says something the recipient line does not: it does not when the mail was
 * sent to the mailbox's own address (or one of its aliases), nor when the mailbox is simply named by its address.
 */
export function accountMarkAddsInfo(
  mark: { name: string } | undefined,
  recipients: readonly { email: string }[],
  accountAddresses: readonly string[],
): boolean {
  if (!mark) return false;
  const to = new Set(recipients.map((r) => r.email.trim().toLowerCase()));
  if (to.has(mark.name.trim().toLowerCase())) return false;
  return !accountAddresses.some((a) => to.has(a.trim().toLowerCase()));
}

/**
 * The name a list row shows. Mail the user sent shows who it went to ("Mathieu, Sophie"), not "Moi": in Envoyés
 * every row would otherwise read the same. Mail sent only to the user's own addresses stays "Moi".
 */
export function rowLabel(
  sender: Sender,
  to: { name: string; email: string }[] | null | undefined,
  ownAddresses: ReadonlySet<string>,
): string {
  const email = sender.email?.trim().toLowerCase() ?? '';
  if (email && ownAddresses.has(email)) {
    const others = (to ?? []).filter((a) => !ownAddresses.has(a.email.trim().toLowerCase()));
    if (others.length > 0) return recipientList([others], ownAddresses).join(', ');
  }
  return senderLabel(sender, ownAddresses);
}

/**
 * The people of a conversation, for its list row: who opened it, who wrote last, and everyone that last mail went
 * to ("Claire, moi, Marc"). First names when there are several, the user as "moi", at most `max` and then "+n".
 * The row carries no more than these: the senders in between are only known once the conversation is opened.
 */
export function participants(
  people: { opener: Sender; newest: Sender; recipients: ({ name: string; email: string }[] | null)[] },
  own: ReadonlySet<string>,
  max = 4,
): string {
  const seen = new Map<string, { name: string; email: string; me: boolean }>();
  const add = (name: string | null, email: string | null) => {
    const address = email?.trim().toLowerCase() ?? '';
    const me = !!address && own.has(address);
    const label = cleanName(name);
    const key = me ? 'me' : address || label.toLowerCase();
    if (!key || seen.has(key)) return;
    seen.set(key, { name: label, email: email?.trim() ?? '', me });
  };
  add(people.opener.name, people.opener.email);
  add(people.newest.name, people.newest.email);
  for (const a of people.recipients.flatMap((l) => l ?? [])) add(a.name, a.email);
  const all = [...seen.values()];
  if (all.length === 0) return t.messages.noSender;
  if (all.length === 1) {
    const [only] = all;
    return only?.me ? t.messages.me : only?.name || only?.email || t.messages.noSender;
  }
  const names = all.slice(0, max).map((p, i) => {
    if (p.me) return i === 0 ? t.messages.me : t.messages.meInList;
    return p.name ? (p.name.split(/\s+/)[0] ?? p.name).replace(/,$/, '') : p.email;
  });
  const more = all.length - names.length;
  return more > 0 ? `${names.join(', ')} +${more}` : names.join(', ');
}

/** The letter of the reading pane's avatar. */
export function initial(label: string): string {
  const letter = [...label.trim()][0];
  return letter ? letter.toLocaleUpperCase(locale()) : '?';
}

/**
 * "noe@selfhostr.ch, Sophie Martin": names when known, else addresses. One of the user's own addresses is always
 * the address: that is the mailbox that received the mail, not the name the account carries.
 */
export function recipients(
  lists: ({ name: string; email: string }[] | null)[],
  own: ReadonlySet<string> = new Set(),
): string {
  return recipientList(lists, own).join(', ');
}

/** The same labels as `recipients`, one per person, with the address the label stands for. */
export function recipientPeople(
  lists: ({ name: string; email: string }[] | null)[],
  own: ReadonlySet<string> = new Set(),
): { label: string; email: string }[] {
  return lists
    .flatMap((l) => l ?? [])
    .map((a) => ({
      label: own.has(a.email.trim().toLowerCase()) ? a.email : cleanName(a.name) || a.email,
      email: a.email.trim(),
    }))
    .filter((p) => p.label);
}

/** The same labels as `recipients`, one per person: the reading header shows the first and counts the rest. */
export function recipientList(
  lists: ({ name: string; email: string }[] | null)[],
  own: ReadonlySet<string> = new Set(),
): string[] {
  return recipientPeople(lists, own).map((p) => p.label);
}

/** "240 Ko", "1,2 Mo": binary units under French names, as file managers print them. */
export function fileSize(bytes: number): string {
  if (!(bytes > 0)) return '';
  if (bytes < 1024) return `${bytes} o`;
  const fmt = (n: number, digits: number) =>
    n.toLocaleString(locale(), { maximumFractionDigits: digits, minimumFractionDigits: 0 });
  const kb = bytes / 1024;
  if (kb < 1024) return `${fmt(Math.round(kb), 0)} Ko`;
  const mb = kb / 1024;
  if (mb < 1024) return `${fmt(mb, mb < 10 ? 1 : 0)} Mo`;
  return `${fmt(mb / 1024, 1)} Go`;
}

/** The domain to ask a favicon for, or null when the sender is a person on a mail provider. */
export function faviconDomain(email: string | null): string | null {
  const domain = email?.split('@')[1]?.trim().toLowerCase();
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return null;
  // The server refuses these last labels with a 400 (specs/api/sender-favicons.md): not asking keeps the
  // console and the network log free of an error that is the answer by design.
  if (reservedLabels.has(domain.split('.').at(-1) ?? '') || domain.endsWith('.home.arpa')) return null;
  return personalProviders.has(domain) ? null : domain;
}

const reservedLabels = new Set([
  'localhost',
  'local',
  'localdomain',
  'internal',
  'intranet',
  'lan',
  'home',
  'corp',
  'invalid',
  'test',
  'example',
  'onion',
  'arpa',
]);

/** Mail providers whose favicon says nothing about the sender. */
export const personalProviders = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'hotmail.fr',
  'live.com',
  'msn.com',
  'yahoo.com',
  'yahoo.fr',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'gmx.ch',
  'gmx.net',
  'gmx.de',
  'gmx.fr',
  'bluewin.ch',
  'orange.fr',
  'free.fr',
  'laposte.net',
  'wanadoo.fr',
  'sfr.fr',
  'aol.com',
  'mail.com',
  'fastmail.com',
  'tutanota.com',
  'tuta.io',
  'infomaniak.com',
  'ik.me',
]);

/** The start of a mail's text as a person reads it: an encrypted one has none, and says so. */
export const shownSnippet = (snippet: string | null | undefined): string =>
  isEncryptedSnippet(snippet) ? t.messages.encrypted : (snippet ?? '');
