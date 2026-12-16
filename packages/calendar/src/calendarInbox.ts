// The invitations waiting for the user's answer, from the two places one arrives: a message
// (iMIP REQUEST) and a calendar the server put the event in (scheduling, PARTSTAT=NEEDS-ACTION).
// Pure: the rows are read by the caller. One meeting is one entry, keyed by UID and occurrence,
// whichever of the two holds it and however many copies of the message there are.
//
// Ported from the old backend's services/calendarInbox.js.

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
  date?: Date | string | null;
  /** The message's From and Sender addresses: who mailed it, matched against ORGANIZER. */
  from_email?: string | null;
  sender_email?: string | null;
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
   * False when the mailed object did not come from its ORGANIZER (RFC 6047 3: From or Sender is
   * neither the ORGANIZER nor its SENT-BY). Such a mail is shown but never updates, cancels or
   * takes over a meeting already known.
   */
  verified: boolean;
  /** What the answer is written over: the mailed object, or the calendar's copy. Never sent to the browser. */
  ical: string;
  calendarIcal: string | null;
};

const HIDDEN_FOLDERS = new Set(['trash', 'junk', 'spam']);
const hiddenFolder = (row: { special_use?: string | null }): number =>
  HIDDEN_FOLDERS.has(
    String(row.special_use || '')
      .replaceAll('\\', '')
      .toLowerCase(),
  )
    ? 1
    : 0;

export const inviteKey = (uid: string, recurrenceId: string | null | undefined): string =>
  `${uid}\n${recurrenceId || ''}`;

/** The addresses a message was mailed by: its From and Sender, lowercased. */
export function mailSenders(row: { from_email?: string | null; sender_email?: string | null }): Set<string> {
  const out = new Set<string>();
  for (const a of [row.from_email, row.sender_email]) {
    const e = String(a || '')
      .trim()
      .toLowerCase();
    if (e) out.add(e);
  }
  return out;
}

/**
 * Whether a mailed REQUEST or CANCEL comes from the meeting's ORGANIZER (RFC 6047 3, RFC 5546 3.2):
 * From or Sender is the ORGANIZER's address or its SENT-BY. A mail with no sender known is not.
 */
export function fromOrganizer(
  row: { from_email?: string | null; sender_email?: string | null },
  ev: Pick<ItipEvent, 'organizer' | 'organizerSentBy'>,
): boolean {
  const senders = mailSenders(row);
  const org = ev.organizer?.email;
  return Boolean((org && senders.has(org)) || (ev.organizerSentBy && senders.has(ev.organizerSentBy)));
}

/**
 * The attendee a mailed REPLY speaks for (RFC 5546 3.2.3): the one whose address, or SENT-BY, is the
 * mail's From or Sender. Null when no attendee of the reply sent it: an answer given for someone else.
 */
export function replyingAttendee(
  row: { from_email?: string | null; sender_email?: string | null },
  ev: Pick<ItipEvent, 'attendees'>,
): ItipEvent['attendees'][number] | null {
  const senders = mailSenders(row);
  return (
    ev.attendees.find((a) => senders.has(a.email)) ??
    ev.attendees.find((a) => a.sentBy && senders.has(a.sentBy)) ??
    null
  );
}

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
};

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
}: InvitationSources): Invitation[] {
  const mine = new Set(myEmails.map((e) => e.toLowerCase()));
  const groups = new Map<string, Group>();
  for (const row of mail) {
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
    // Only the organizer revises or cancels a meeting, and a UID already in a calendar belongs to that
    // event's organizer: a mail failing either is no revision of it (RFC 5546 3.2, RFC 6047 3).
    const trusted = received.filter(
      (m) => fromOrganizer(m.row, m.ev) && (!copy || sameOrganizer(m.ev, copy.ev)),
    );
    // Unverified mail alone is still shown, flagged, when nothing else knows the meeting: a new
    // invitation forwarded or sent through a service. It is never merged with anything, and an
    // unverified CANCEL withdraws nothing.
    const verified = Boolean(copy || trusted.length);
    const mails = verified ? trusted : received.filter((m) => m.method !== 'CANCEL');
    mails.sort(newerMail);
    const latest = mails[0] ?? null;
    const cancelled = Boolean(latest && (latest.method === 'CANCEL' || latest.ev.cancelled));
    if (latest && cancelled && (!copy || latest.ev.sequence >= copy.ev.sequence)) continue;
    // The newest request the user can see. A newer revision in the bin is not shown at all.
    const request = latest && !cancelled && !hiddenFolder(latest.row) ? latest : null;
    const fromMail = Boolean(request && (!copy || request.ev.sequence > copy.ev.sequence));
    const source: MailEntry | CopyEntry | null = fromMail ? request : copy;
    if (!source) continue;
    const { ev } = source;
    if (ev.cancelled || !ev.me || !ev.organizer?.email || mine.has(ev.organizer.email)) continue;
    if (!fromMail && copy?.row.read_only) continue;

    let status = ev.me.status;
    let answeredAt: Date | string | null = null;
    if (fromMail) {
      const answer = answers.get(key);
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

export type PublicInvitation = Omit<Invitation, 'ical' | 'calendarIcal'>;

/** What the browser is shown of one: the objects stay on the server. */
export function publicInvitation(inv: Invitation): PublicInvitation {
  const { ical: _ical, calendarIcal: _calendarIcal, ...out } = inv;
  return out;
}
