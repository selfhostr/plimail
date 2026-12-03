// What the list and the reading pane print: day groups, times, senders, recipients, attachment sizes.
import { dayDiff } from '../../shell/when.ts';
import { t } from '../../strings.ts';

const LOCALE = 'fr';

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function hhmm(date: Date): string {
  return date.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
}

/** The heading of the day group a message falls in. */
export function groupLabel(iso: string | null, now: Date): string {
  if (!iso) return t.messages.noDate;
  const date = new Date(iso);
  const diff = dayDiff(date, now);
  if (diff >= 0) return t.today;
  if (diff === -1) return t.messages.yesterday;
  if (diff > -7) return capitalize(date.toLocaleDateString(LOCALE, { weekday: 'long' }));
  const sameYear = date.getFullYear() === now.getFullYear();
  return capitalize(
    date.toLocaleDateString(LOCALE, sameYear ? { month: 'long' } : { month: 'long', year: 'numeric' }),
  );
}

/** The time column of a row under its day heading: the hour today and yesterday, the day before that. */
export function rowTime(iso: string | null, now: Date): string {
  if (!iso) return '';
  const date = new Date(iso);
  const diff = dayDiff(date, now);
  if (diff >= -1) return hhmm(date);
  return date.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });
}

/** The time of a message of an open thread, which has no day heading of its own. */
export function threadTime(iso: string | null, now: Date): string {
  if (!iso) return '';
  const date = new Date(iso);
  const diff = dayDiff(date, now);
  if (diff >= 0) return hhmm(date);
  if (diff === -1) return t.messages.yesterday;
  return date.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });
}

/** The date beside the sender in the reading pane. */
export function readingDate(iso: string | null, now: Date): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (dayDiff(date, now) === 0) return hhmm(date);
  const sameYear = date.getFullYear() === now.getFullYear();
  const day = date.toLocaleDateString(
    LOCALE,
    sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' },
  );
  return `${day}, ${hhmm(date)}`;
}

/** The full date and time, for the tooltip of a shortened one. */
export function fullDate(iso: string | null): string | undefined {
  if (!iso) return undefined;
  return new Date(iso).toLocaleString(LOCALE, { dateStyle: 'full', timeStyle: 'short' });
}

export type Sender = { name: string | null; email: string | null };

/** "Moi" for the user's own addresses, else the display name, else the address. */
export function senderLabel(sender: Sender, ownAddresses: ReadonlySet<string>): string {
  const email = sender.email?.trim().toLowerCase() ?? '';
  if (email && ownAddresses.has(email)) return t.messages.me;
  return sender.name?.trim() || sender.email?.trim() || t.messages.noSender;
}

/** The letter of the reading pane's avatar. */
export function initial(label: string): string {
  const letter = [...label.trim()][0];
  return letter ? letter.toLocaleUpperCase(LOCALE) : '?';
}

/** "noe@selfhostr.ch, Sophie Martin": names when known, else addresses. */
export function recipients(lists: ({ name: string; email: string }[] | null)[]): string {
  return lists
    .flatMap((l) => l ?? [])
    .map((a) => a.name.trim() || a.email)
    .filter(Boolean)
    .join(', ');
}

/** "240 Ko", "1,2 Mo": binary units under French names, as file managers print them. */
export function fileSize(bytes: number): string {
  if (!(bytes > 0)) return '';
  if (bytes < 1024) return `${bytes} o`;
  const fmt = (n: number, digits: number) =>
    n.toLocaleString(LOCALE, { maximumFractionDigits: digits, minimumFractionDigits: 0 });
  const kb = bytes / 1024;
  if (kb < 1024) return `${fmt(Math.round(kb), 0)} Ko`;
  const mb = kb / 1024;
  if (mb < 1024) return `${fmt(mb, mb < 10 ? 1 : 0)} Mo`;
  return `${fmt(mb / 1024, 1)} Go`;
}

/** "PDF", "LOG": the extension of an attachment, at most four letters, for its chip. */
export function extLabel(filename: string, type: string): string {
  const ext = /\.([A-Za-z0-9]{1,4})$/.exec(filename)?.[1];
  if (ext) return ext.toUpperCase();
  const sub = type.split('/')[1]?.replace(/^x-/, '') ?? '';
  return sub.slice(0, 4).toUpperCase();
}

/** The domain to ask a favicon for, or null when the sender is a person on a mail provider. */
export function faviconDomain(email: string | null): string | null {
  const domain = email?.split('@')[1]?.trim().toLowerCase();
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return null;
  return personalProviders.has(domain) ? null : domain;
}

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
