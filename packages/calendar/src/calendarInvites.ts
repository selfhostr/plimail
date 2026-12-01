// Invitations for calendar events. A server that schedules (RFC 6638 calendar-auto-schedule)
// delivers them itself once the event is saved with an ORGANIZER it knows; for any other server
// Plimail mails them (RFC 6047) from the user's own mail account for the organizer's address.
//
// Ported from the old backend's services/calendarInvites.js (written by laupernoe). Changes: the
// SQL goes through an InviteStore, and the mail goes out through an injected InviteMailer
// (packages/smtp, wired in apps/api) instead of the old SMTP transport module.

import { randomUUID } from 'node:crypto';
import type { CaldavClient, CaldavCredentials, SchedulingInfo } from './caldavClient.ts';
import { CalendarCodeError, isCostly } from './errors.ts';
import {
  expandResource,
  FAR_FUTURE_MS,
  type ItipMethod,
  itipMessage,
  type Occurrence,
} from './icalEvents.ts';

const DAY_MS = 86400000;
const SCHEDULING_CACHE_MS = 60 * 60_000;

/** One of the user's own sending addresses: a mail account, or an alias of one. */
export type OwnAddress = { account_id: string; email: string; name: string | null; alias_id: string | null };

export interface InviteStore {
  /** Every enabled mail account and alias of the user, addresses lowercased, empty ones left out. */
  ownAddresses(userId: string): Promise<OwnAddress[]>;
  /** The user's CalDAV logins (lowercased) and the calendar addresses their servers listed. */
  caldavIdentities(userId: string): Promise<{ username: string; calendar_addresses: string[] | null }[]>;
  /** Stores the addresses a server listed for an account, when they changed. */
  setCalendarAddresses(accountId: string, addresses: string[]): Promise<void>;
}

/** One iTIP message, ready for SMTP. `content` goes both inline (text/calendar) and as invite.ics. */
export type ItipMail = {
  userId: string;
  /** The mail account that sends: the one owning the organizer's address or alias. */
  accountId: string;
  from: { address: string; name: string | null };
  to: string[];
  subject: string;
  text: string;
  messageId: string;
  icalEvent: { method: ItipMethod; content: string; filename: 'invite.ics' };
};

/**
 * Sends through the user's own SMTP account (packages/smtp). Returns the recipients the server
 * refused; throws an Error whose message can be shown to the user (credentials stripped).
 */
export interface InviteMailer {
  sendItip(mail: ItipMail): Promise<{ rejected: string[] }>;
}

export type InviteDeps = {
  store: InviteStore;
  client: CaldavClient;
  mailer: InviteMailer;
  log?: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void };
};

export type MailLabels = Record<
  'invite' | 'update' | 'cancel' | 'accepted' | 'declined' | 'tentative' | 'when' | 'where',
  string
>;
export type MailKind = Exclude<keyof MailLabels, 'when' | 'where'>;

const LABEL_KEYS: (keyof MailLabels)[] = [
  'invite',
  'update',
  'cancel',
  'accepted',
  'declined',
  'tentative',
  'when',
  'where',
];
const DEFAULT_LABELS: MailLabels = {
  invite: 'Invitation: {title}',
  update: 'Updated invitation: {title}',
  cancel: 'Cancelled: {title}',
  accepted: 'Accepted: {title}',
  declined: 'Declined: {title}',
  tentative: 'Tentative: {title}',
  when: 'When',
  where: 'Where',
};

/** Labels the browser sends in the user's language; anything missing or odd falls back to English. */
export function mailLabels(raw: unknown): MailLabels {
  const out = { ...DEFAULT_LABELS };
  if (raw && typeof raw === 'object') {
    for (const key of LABEL_KEYS) {
      const v = (raw as Record<string, unknown>)[key];
      if (typeof v === 'string' && v.trim() && v.length <= 200 && !/[\r\n]/.test(v)) out[key] = v;
    }
  }
  return out;
}

function firstOccurrence(ics: string, nowMs: number): Occurrence | null {
  try {
    return (
      expandResource(ics, nowMs - DAY_MS, nowMs + 5 * 365 * DAY_MS, { limit: 1 })[0] ??
      expandResource(ics, 0, FAR_FUTURE_MS, { limit: 1 })[0] ??
      null
    );
  } catch (err) {
    if (isCostly(err)) return null;
    throw err;
  }
}

/** The "when" line of an invitation mail, in the reader's language and zone. */
export function whenText(
  occ: Pick<Occurrence, 'allDay' | 'start' | 'end'> | null,
  { lang, timeZone }: { lang?: string | null; timeZone?: string | null },
): string {
  if (!occ) return '';
  let locale = 'en';
  try {
    locale = Intl.getCanonicalLocales(lang ?? 'en')[0] ?? 'en';
  } catch {
    locale = 'en';
  }
  if (occ.allDay) {
    const f = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' });
    const last = new Date(Date.parse(`${occ.end}T00:00:00Z`) - DAY_MS);
    const first = new Date(`${occ.start}T00:00:00Z`);
    return last > first ? `${f.format(first)} – ${f.format(last)}` : f.format(first);
  }
  let zone = 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: timeZone ?? 'UTC' });
    zone = timeZone ?? 'UTC';
  } catch {
    zone = 'UTC';
  }
  const f = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'short', timeZone: zone });
  // timeStyle cannot be combined with timeZoneName: Intl throws.
  const t = new Intl.DateTimeFormat(locale, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: zone,
    timeZoneName: 'short',
  });
  return `${f.format(new Date(occ.start))} – ${t.format(new Date(occ.end))}`;
}

export type InvitePlan = {
  mode: 'server' | 'mail';
  organizer: { email: string; name: string | null } | null;
  myEmails: string[];
};

export type ItipRequest = {
  userId: string;
  /** The organizer's (or, for a REPLY, the attendee's) own address. */
  from: string;
  to: string[];
  method: ItipMethod;
  ics: string;
  kind: MailKind;
  labels: MailLabels;
  lang?: string | null;
  timeZone?: string | null;
  only?: string[] | null;
};

const redact = (email: string): string => email.replace(/^(.).*(@.*)$/, '$1***$2');

export class CalendarInvites {
  readonly #deps: InviteDeps;
  readonly #scheduling = new Map<string, { at: number; info: SchedulingInfo }>();

  constructor(deps: InviteDeps) {
    this.#deps = deps;
  }

  forgetScheduling(accountId: string): void {
    this.#scheduling.delete(accountId);
  }

  /** Whether the account's server schedules, probed at most once an hour; its addresses are stored. */
  async schedulingFor(
    accountId: string,
    calendarUrl: string,
    creds: CaldavCredentials,
  ): Promise<SchedulingInfo> {
    const hit = this.#scheduling.get(accountId);
    if (hit && Date.now() - hit.at < SCHEDULING_CACHE_MS) return hit.info;
    const info = await this.#deps.client.schedulingInfo(calendarUrl, creds);
    this.#scheduling.set(accountId, { at: Date.now(), info });
    const addresses = [...new Set(info.addresses.map((a) => a.toLowerCase()))].sort();
    try {
      await this.#deps.store.setCalendarAddresses(accountId, addresses);
    } catch (err) {
      this.#deps.log?.warn({ accountId, err }, 'calendar: could not store the calendar addresses');
    }
    return info;
  }

  ownAddresses(userId: string): Promise<OwnAddress[]> {
    return this.#deps.store.ownAddresses(userId);
  }

  // Every address that is the user's: own mail accounts and aliases, CalDAV logins that are
  // addresses, and what their servers listed as the user's calendar addresses. Whether the user
  // organizes an event or is invited to it is always decided against this one list.
  async #addressesWith(userId: string, own: OwnAddress[]): Promise<string[]> {
    const out = new Set(own.map((o) => o.email));
    for (const a of await this.#deps.store.caldavIdentities(userId)) {
      if (a.username.includes('@')) out.add(a.username);
      for (const email of a.calendar_addresses ?? []) out.add(email.toLowerCase());
    }
    return [...out];
  }

  async knownAddresses(userId: string): Promise<string[]> {
    return this.#addressesWith(userId, await this.ownAddresses(userId));
  }

  /**
   * Who organizes a new invitation, and how it reaches people. The server's own addresses come
   * first when it schedules, as it only delivers for an organizer it recognizes.
   */
  async planInvites({
    userId,
    accountId,
    calendarUrl,
    username,
    creds,
  }: {
    userId: string;
    accountId: string;
    calendarUrl: string;
    username: string | null;
    creds: CaldavCredentials;
  }): Promise<InvitePlan> {
    const scheduling = await this.schedulingFor(accountId, calendarUrl, creds);
    const own = await this.ownAddresses(userId);
    const myEmails = await this.#addressesWith(userId, own);
    const byEmail = new Map(own.map((o) => [o.email, o]));
    if (scheduling.serverSchedules) {
      const email = scheduling.addresses.find((a) => byEmail.has(a)) ?? scheduling.addresses[0];
      return {
        mode: 'server',
        organizer: email ? { email, name: byEmail.get(email)?.name ?? null } : null,
        myEmails,
      };
    }
    const login = String(username || '').toLowerCase();
    const sender =
      scheduling.addresses.map((a) => byEmail.get(a)).find((o) => o !== undefined) ??
      byEmail.get(login) ??
      null;
    return {
      mode: 'mail',
      organizer: sender ? { email: sender.email, name: sender.name || null } : null,
      myEmails,
    };
  }

  /**
   * Mails one iTIP message. Returns how many recipients the server took and the ones it refused.
   * Throws CalendarCodeError `no_sender` when no mail account of the user sends from `from`, or the
   * mailer's error (a user-facing message) when sending fails.
   */
  async mailItip(req: ItipRequest): Promise<{ sent: number; rejected: string[] }> {
    const { userId, from, to, method, ics, kind, labels, lang, timeZone, only } = req;
    const recipients = [...new Set(to.map((e) => e.toLowerCase()))].filter((e) => e && e !== from);
    if (!recipients.length) return { sent: 0, rejected: [] };
    const sender = (await this.ownAddresses(userId)).find((o) => o.email === from);
    if (!sender) throw new CalendarCodeError('No mail account sends from the organizer address', 'no_sender');
    const content = itipMessage(ics, method, { only });
    // Read before a CANCEL marks it cancelled, which leaves an exception with no occurrence to show.
    const occ = firstOccurrence(ics, Date.now());
    const title = occ?.summary || '';
    const subject = labels[kind].replace('{title}', () => title);
    const lines = [subject, ''];
    const when = whenText(occ, { lang, timeZone });
    if (when) lines.push(`${labels.when}: ${when}`);
    if (occ?.location) lines.push(`${labels.where}: ${occ.location}`);
    if (occ?.description && method !== 'REPLY') lines.push('', occ.description);
    const domain = from.split('@')[1] || 'plimail.local';
    const { log } = this.#deps;
    try {
      const info = await this.#deps.mailer.sendItip({
        userId,
        accountId: sender.account_id,
        from: { address: from, name: sender.name || null },
        to: recipients,
        subject,
        text: lines.join('\n'),
        messageId: `<${randomUUID()}@${domain}>`,
        icalEvent: { method, content, filename: 'invite.ics' },
      });
      const rejected = (info.rejected ?? []).map(String);
      log?.info(
        {},
        `calendar: mailed ${method} for ${redact(from)} to ${recipients.length - rejected.length} of ${recipients.length}`,
      );
      return { sent: recipients.length - rejected.length, rejected };
    } catch (err) {
      log?.warn({}, `calendar: ${method} from ${redact(from)} failed: ${(err as Error).message}`);
      throw err;
    }
  }
}
