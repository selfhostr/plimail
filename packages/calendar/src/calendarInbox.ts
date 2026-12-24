// The invitations waiting for the user's answer, from the two places one arrives: a message
// (iMIP REQUEST) and a calendar the server put the event in (scheduling, PARTSTAT=NEEDS-ACTION).
// Pure: the rows are read by the caller. One meeting is one entry, keyed by UID and occurrence,
// whichever of the two holds it and however many copies of the message there are.
//
// Ported from the old backend's services/calendarInbox.js.

import { senderState } from '@plimail/core';
import { type ItipEvent, itipObjects, nextOccurrence, type Occurrence } from './icalEvents.ts';

/** A `mail_invites` row joined to its message, account and folder (see mailInvites.ts). */
export type MailInviteRow = {
  message_id: string;
  ical: string;
  method: string | null;
  account_id: string;
  account_email?: string | null;
  account_name?: string | null;
  special_use?: string | null;
  /** The folder is the account's junk, by its role or its name (mailInvites.ts): a server may give it no role. */
  junk?: boolean | null;
  date?: Date | string | null;
  /** The message's From, matched against ORGANIZER, and what the receiving server says of it. */
  from_email?: string | null;
  sender_verified?: boolean | null;
  sender_failed?: boolean | null;
};

/** A `calendar_events` row with its calendar's `read_only`. */
export type CalendarCopyRow = {
  id: string;
  calendar_id: string;
  ical: string;
  read_only: boolean | null;
};

/** A `calendar_invite_replies` row. */
export type InviteReplyRow = {
  uid: string;
  recurrence_id: string;
  partstat: string;
  sequence: number;
  answered_at: Date | string;
};

export type Invitation = {
  key: string;
  uid: string;
  recurrenceId: string | null;
  sequence: number;
  source: 'mail' | 'calendar';
  status: string;
  answeredAt: Date | string | null;
  summary: string;
  location: string | null;
  description: string | null;
  allDay: boolean;
  start: string;
  end: string;
  timezone: string | null;
  isRecurring: boolean;
  organizer: { email: string | null; name: string | null };
  invitedAs: string;
  messageId: string | null;
  messageIds: string[];
  accountId: string | null;
  accountEmail: string | null;
  accountName: string | null;
  eventId: string | null;
  calendarId: string | null;
  readOnly: boolean;
  /**
   * False when nothing but the mail's own words says that it comes from its ORGANIZER (`fromOrganizer`).
   * Such a mail is shown; it updates or cancels only what the same sender brought (`fromSameSender`).
   */
  verified: boolean;
  /** What the answer is written over: the mailed object, or the calendar's copy. Never sent to the browser. */
  ical: string;
  calendarIcal: string | null;
};

const roleOfFolder = (row: { special_use?: string | null }): string =>
  String(row.special_use || '')
    .replaceAll('\\', '')
    .toLowerCase();
/** What the server filed as junk says nothing of a meeting: it neither lists, changes nor withdraws one. */
export const inJunk = (row: Pick<MailInviteRow, 'special_use' | 'junk'>): boolean =>
  row.junk === true || roleOfFolder(row) === 'junk' || roleOfFolder(row) === 'spam';
/** The bin: the user saw that mail, so it still counts as a revision, and is not shown. */
const hiddenFolder = (row: { special_use?: string | null }): number =>
  roleOfFolder(row) === 'trash' ? 1 : 0;

export const inviteKey = (uid: string, recurrenceId: string | null | undefined): string =>
  `${uid}\n${recurrenceId || ''}`;

/** Who mailed a message: its From, and what the receiving server says of it (`senderState`). */
export type MailSender = Pick<MailInviteRow, 'from_email' | 'sender_verified' | 'sender_failed'>;

const fromOf = (row: MailSender): string =>
  String(row.from_email || '')
    .trim()
    .toLowerCase();

/**
 * Whether the mail is from `address`: its From is that address, and the server that received it reports no failure (one
 * that says nothing leaves the From alone to count, as between two people of one Microsoft 365 organisation). A Sender header or a SENT-BY is written by
 * whoever sends the mail and says nothing of the address it speaks for.
 */
export function mailedBy(row: MailSender, address: string | null | undefined): boolean {
  const from = fromOf(row);
  return (
    from !== '' &&
    from === address?.toLowerCase() &&
    senderState(row.sender_verified, row.sender_failed) !== 'failed'
  );
}

/** Whether a mailed REQUEST or CANCEL comes from the meeting's ORGANIZER (RFC 6047 3, RFC 5546 3.2). */
export const fromOrganizer = (row: MailSender, ev: Pick<ItipEvent, 'organizer'>): boolean =>
  mailedBy(row, ev.organizer?.email);

/**
 * The attendee a mailed REPLY speaks for (RFC 5546 3.2.3): the one who sent the mail. Null when no attendee of the
 * reply sent it: an answer given for someone else.
 */
export const replyingAttendee = (
  row: MailSender,
  ev: Pick<ItipEvent, 'attendees'>,
): ItipEvent['attendees'][number] | null => ev.attendees.find((a) => mailedBy(row, a.email)) ?? null;

/** Two objects with the same UID are the same meeting only when the same ORGANIZER runs them. */
export const sameOrganizer = (a: Pick<ItipEvent, 'organizer'>, b: Pick<ItipEvent, 'organizer'>): boolean =>
  Boolean(a.organizer?.email && a.organizer.email === b.organizer?.email);

type MailEntry = { row: MailInviteRow; ev: ItipEvent; method: string };
type CopyEntry = { row: CalendarCopyRow; ev: ItipEvent };

const flag = (b: boolean): number => (b ? 1 : 0);
const timeOf = (d: Date | string | null | undefined): number => new Date(d || 0).getTime();

// The newer revision first (RFC 5546 2.1.5: SEQUENCE, then DTSTAMP). At the same revision a
// cancellation outranks the request, and a copy the user can see outranks one in the bin.
function newerMail(a: MailEntry, b: MailEntry): number {
  return (
    b.ev.sequence - a.ev.sequence ||
    flag(b.method === 'CANCEL') - flag(a.method === 'CANCEL') ||
    b.ev.stamp - a.ev.stamp ||
    hiddenFolder(a.row) - hiddenFolder(b.row) ||
    timeOf(b.row.date) - timeOf(a.row.date)
  );
}

function newerCopy(a: CopyEntry, b: CopyEntry): number {
  return flag(Boolean(a.row.read_only)) - flag(Boolean(b.row.read_only)) || b.ev.sequence - a.ev.sequence;
}

type Group = { mail: MailEntry[]; calendar: CopyEntry[] };
function group(map: Map<string, Group>, key: string): Group {
  let g = map.get(key);
  if (!g) {
    g = { mail: [], calendar: [] };
    map.set(key, g);
  }
  return g;
}

function parsed(ical: string, mine: string[]) {
  try {
    return itipObjects(ical, mine);
  } catch {
    return null;
  }
}

function occurrence(ical: string, recurrenceId: string | null, nowMs: number): Occurrence | null {
  try {
    return nextOccurrence(ical, recurrenceId, nowMs);
  } catch {
    return null;
  }
}

export type InvitationSources = {
  mail?: MailInviteRow[];
  calendar?: CalendarCopyRow[];
  replies?: InviteReplyRow[];
  myEmails?: string[];
  nowMs?: number;
  /** The message the user answers from: it counts although nothing vouches for its sender (`invitationOf`). */
  chosen?: string | null;
};

const byArrival = (a: MailEntry, b: MailEntry): number => timeOf(a.row.date) - timeOf(b.row.date);

/** Whether a mail has the From of the invitation `first`, and the server that received it reports no failure. */
const fromSameSender = (m: MailEntry, first: MailEntry): boolean => mailedBy(m.row, fromOf(first.row));

/**
 * Of mails that are not from the ORGANIZER (an assistant writing from their own address, a shared calendar, a service),
 * those that count: the invitation that arrived first, its copies, and what the same sender mails about it. Someone
 * else who knows the UID has another From, and replaces nothing.
 */
function fromFirstSender(mails: MailEntry[]): MailEntry[] {
  const first = mails.filter((m) => m.method === 'REQUEST' && !hiddenFolder(m.row)).sort(byArrival)[0];
  if (!first) return [];
  return mails.filter(
    (m) =>
      fromSameSender(m, first) ||
      (m.method === 'REQUEST' && !hiddenFolder(m.row) && m.row.ical === first.row.ical),
  );
}

/**
 * The same for a meeting already in the calendar. Its copy does not say who mailed it: only an answer given to a mailed
 * invitation does, so the sender is that of the first invitation received before that answer. Without one, nobody.
 */
function fromAnsweredSender(mails: MailEntry[], answer: InviteReplyRow | undefined): MailEntry[] {
  const first = mails.filter((m) => m.method === 'REQUEST').sort(byArrival)[0];
  if (!first || !answer || timeOf(first.row.date) > timeOf(answer.answered_at)) return [];
  return mails.filter((m) => fromSameSender(m, first));
}

/**
 * What the assistant of the organizer mails from their own address. Who that is, only the organizer says: the SENT-BY of
 * their own newest request (`own`), never the one of the mail itself, which its author writes. And only when the server
 * vouches for the sender: one it says nothing of could be anybody who read that name in the invitation.
 */
function fromAssistant(mails: MailEntry[], own: MailEntry[]): MailEntry[] {
  const request = own.filter((m) => m.method === 'REQUEST').sort(newerMail)[0];
  const assistant = request?.ev.organizerSentBy;
  if (!assistant) return [];
  return mails.filter(
    (m) =>
      !own.includes(m) &&
      mailedBy(m.row, assistant) &&
      senderState(m.row.sender_verified, m.row.sender_failed) === 'verified',
  );
}

/**
 * The mails about a meeting that count, newest first. `known` says who organizes it: only a mail with the same ORGANIZER
 * is about it. Those from the organizer and the assistant they name when there are any, else those of the sender who
 * brought the invitation.
 */
function countedMails(
  received: MailEntry[],
  known: MailEntry | CopyEntry | undefined,
  answer: InviteReplyRow | undefined,
  chosen: string | null,
): { same: MailEntry[]; mails: MailEntry[] } {
  const same = received.filter((m) => !known || sameOrganizer(m.ev, known.ev));
  const own = same.filter((m) => fromOrganizer(m.row, m.ev));
  const inCalendar = known !== undefined && 'calendar_id' in known.row;
  const counted = own.length
    ? [...own, ...fromAssistant(same, own)]
    : inCalendar
      ? fromAnsweredSender(same, answer)
      : fromFirstSender(same);
  // The mail the person answers from counts too: beside the organizer's own, else for itself alone.
  const named = same.filter((m) => m.row.message_id === chosen && !counted.includes(m));
  const mails = named.length && !own.length ? named : [...counted, ...named];
  return { same, mails: mails.sort(newerMail) };
}

const withdraws = (m: MailEntry | undefined): boolean =>
  Boolean(m && (m.method === 'CANCEL' || m.ev.cancelled));

/**
 * Every invitation still to come, soonest first, with `status` the user's answer so far
 * ('NEEDS-ACTION' when there is none).
 */
export function invitations({
  mail = [],
  calendar = [],
  replies = [],
  myEmails = [],
  nowMs = Date.now(),
  chosen = null,
}: InvitationSources): Invitation[] {
  const mine = new Set(myEmails.map((e) => e.toLowerCase()));
  const groups = new Map<string, Group>();
  for (const row of mail) {
    if (inJunk(row) && row.message_id !== chosen) continue;
    const obj = parsed(row.ical, myEmails);
    const method = obj?.method || String(row.method || '').toUpperCase();
    if (!obj || (method !== 'REQUEST' && method !== 'CANCEL')) continue;
    // A message with the series in it is about the series; one without is about its occurrences.
    const master = obj.events.find((e) => e.uid && !e.recurrenceId);
    for (const ev of master ? [master] : obj.events.filter((e) => e.uid)) {
      group(groups, inviteKey(ev.uid as string, ev.recurrenceId)).mail.push({ row, ev, method });
    }
  }
  for (const row of calendar) {
    const obj = parsed(row.ical, myEmails);
    if (!obj) continue;
    for (const ev of obj.events.filter((e) => e.uid)) {
      group(groups, inviteKey(ev.uid as string, ev.recurrenceId)).calendar.push({ row, ev });
    }
  }
  const answers = new Map(replies.map((r) => [inviteKey(r.uid, r.recurrence_id), r]));

  const out: Invitation[] = [];
  for (const [key, { mail: received, calendar: copies }] of groups) {
    copies.sort(newerCopy);
    const copy = copies[0] ?? null;
    const answer = answers.get(key);
    // Only the organizer revises or cancels a meeting (RFC 5546 3.2, RFC 6047 3), or whoever mailed the invitation for
    // them. A UID belongs to the organizer of the event in the calendar, else of the invitation that arrived first (the
    // date is the server's): a mail failing either is no revision of it.
    // Without a copy in the calendar, the mail whose card is open comes before the first one: a meeting handed to another
    // organizer keeps its UID, and the new one's card must be answered to them. Only when nothing denies its sender.
    const requests = received.filter((m) => m.method === 'REQUEST').sort(byArrival);
    const opened = requests.find(
      (m) => m.row.message_id === chosen && !inJunk(m.row) && fromOrganizer(m.row, m.ev),
    );
    let known = copy ?? opened ?? requests[0];
    let { same, mails } = countedMails(received, known, answer, chosen);
    // Withdrawn by its own organizer, the meeting may go on with the next one, who mails it themselves. While it stands,
    // it stays theirs: anyone who knows the UID can name themselves its organizer, from an address of their own.
    const gone: MailEntry[] = [];
    while (!copy && known && withdraws(mails[0])) {
      gone.push(...same);
      const next = requests.find((m) => !gone.includes(m) && !inJunk(m.row) && fromOrganizer(m.row, m.ev));
      if (!next) break;
      known = next;
      ({ same, mails } = countedMails(received, known, answer, chosen));
    }
    const latest = mails[0] ?? null;
    const cancelled = withdraws(mails[0]);
    if (latest && cancelled && (!copy || latest.ev.sequence >= copy.ev.sequence)) continue;
    // The newest request the user can see. A newer revision in the bin is not shown at all.
    const shownOne = latest && (!hiddenFolder(latest.row) || latest.row.message_id === chosen);
    const request = shownOne && !cancelled ? latest : null;
    const fromMail = Boolean(request && (!copy || request.ev.sequence > copy.ev.sequence));
    const source: MailEntry | CopyEntry | null = fromMail ? request : copy;
    if (!source) continue;
    const { ev } = source;
    // The calendar's copy is as good as the mail it was written from, when that mail is there.
    const sameRevision = same.filter((m) => m.method === 'REQUEST' && m.ev.sequence === ev.sequence);
    const verified =
      fromMail && request
        ? fromOrganizer(request.row, ev)
        : sameRevision.length === 0 || sameRevision.some((m) => fromOrganizer(m.row, m.ev));
    if (ev.cancelled || !ev.me || !ev.organizer?.email || mine.has(ev.organizer.email)) continue;
    if (!fromMail && copy?.row.read_only) continue;

    let status = ev.me.status;
    let answeredAt: Date | string | null = null;
    if (fromMail) {
      const current = Boolean(answer && answer.sequence >= ev.sequence);
      status = current && answer ? answer.partstat : 'NEEDS-ACTION';
      answeredAt = current && answer ? answer.answered_at : null;
    }
    const occ = occurrence(source.row.ical, ev.recurrenceId, nowMs);
    if (!occ) continue;
    const visibleRequests = mails.filter((m) => m.method === 'REQUEST' && !hiddenFolder(m.row));
    const message = request ?? visibleRequests[0] ?? null;
    out.push({
      key,
      uid: ev.uid as string,
      recurrenceId: ev.recurrenceId,
      sequence: ev.sequence,
      source: fromMail ? 'mail' : 'calendar',
      status,
      answeredAt,
      summary: occ.summary,
      location: occ.location,
      description: occ.description,
      allDay: occ.allDay,
      start: occ.start,
      end: occ.end,
      timezone: occ.timezone,
      isRecurring: Boolean(occ.isRecurring),
      organizer: ev.organizer,
      invitedAs: ev.me.email,
      messageId: message?.row.message_id ?? null,
      // Every copy of the request, so each shows the invitation where it is read.
      messageIds: [...new Set(visibleRequests.map((m) => m.row.message_id))],
      accountId: message?.row.account_id ?? null,
      accountEmail: message?.row.account_email ?? null,
      accountName: message?.row.account_name ?? null,
      eventId: copy?.row.id ?? null,
      calendarId: copy?.row.calendar_id ?? null,
      readOnly: copy ? Boolean(copy.row.read_only) : false,
      verified,
      ical: source.row.ical,
      calendarIcal: copy?.row.ical ?? null,
    });
  }
  return out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

/**
 * The invitation a mail's card shows and an answer given from it is about: one function for both, so that the answer
 * always goes to the organizer, and for the time, that the person read. `messageId` names the mail:
 * - the meeting the list knows, when this mail is one of its requests, says the same revision at the same time (a copy
 *   that was forwarded), or is an earlier one of the same organizer;
 * - else what this mail says, although nothing vouches for its sender or it is in Junk: the person read that;
 * - undefined when that is not open: its UID is another organizer's meeting, the meeting was cancelled or revised since,
 *   or the mail is not in `sources`.
 * Without `messageId` (older apps), the meeting the list knows.
 */
export function invitationOf(
  sources: InvitationSources,
  uid: string,
  recurrenceId: string | null,
  messageId?: string | null,
): Invitation | undefined {
  const about = (i: { uid: string | null; recurrenceId: string | null }) =>
    i.uid === uid && (i.recurrenceId || null) === (recurrenceId || null);
  const known = invitations(sources).find(about);
  if (!messageId || known?.messageIds.includes(messageId)) return known;
  const row = sources.mail?.find((m) => m.message_id === messageId);
  const ev = row && parsed(row.ical, sources.myEmails ?? [])?.events.find(about);
  if (!row || !ev) return undefined;
  // The same revision at the same time: a copy of it, forwarded or already taken into the calendar.
  const shown = occurrence(row.ical, recurrenceId, sources.nowMs ?? Date.now());
  const says = (i: Invitation) =>
    sameOrganizer(i, ev) && i.sequence === ev.sequence && i.start === shown?.start && i.end === shown.end;
  if (known && says(known)) return known;
  if (known && sameOrganizer(known, ev) && known.sequence >= ev.sequence && fromOrganizer(row, ev))
    return known;
  const asked = invitations({ ...sources, chosen: messageId }).find(about);
  if (!asked || !sameOrganizer(asked, ev)) return undefined;
  if (asked.source === 'mail') {
    if (asked.messageId !== messageId) return undefined;
    // Nothing vouches for it: the organizer's own requests are not copies of it.
    return fromOrganizer(row, ev) ? asked : { ...asked, messageIds: [messageId] };
  }
  return says(asked) && asked.messageIds.includes(messageId) ? asked : undefined;
}

export type PublicInvitation = Omit<Invitation, 'ical' | 'calendarIcal'>;

/** What the browser is shown of one: the objects stay on the server. */
export function publicInvitation(inv: Invitation): PublicInvitation {
  const { ical: _ical, calendarIcal: _calendarIcal, ...out } = inv;
  return out;
}
