// Invitations waiting for an answer: listing them from mail and from the calendars, and answering one
// (specs/api/calendar.md#calendarlistinvitations, #calendarreplyinvitation).
import {
  eventLoopYielder,
  expandResourceAsync,
  fromOrganizer,
  type Invitation,
  type InvitationSources,
  type InviteReplyRow,
  invitationOf,
  invitations,
  inviteKey,
  itipObjects,
  type MailKind,
  mergeInvite,
  nextOccurrence,
  publicInvitation,
  replyingAttendee,
  replyMessage,
  roleOf,
  sameOrganizer,
  setInviteReply,
} from '@plimail/calendar';
import { sql } from 'kysely';
import type { AppDeps } from '../env.ts';
import { withoutAlarms } from './received.ts';
import { calendarRuntime } from './runtime.ts';
import { type CalendarForWrite, loadCalendar } from './store.ts';
import type { EventWrites, MailOpts, MailResult } from './writes.ts';

const JUNK = /^\\?(?:junk|spam)$/i;
const RECENT_ANSWERS_MS = 7 * 86400000;
const MAX_CONFLICT_CHECKS = 30;

export class InvitationService {
  readonly #deps: AppDeps;
  readonly #writes: EventWrites;
  /** One answer per invitation at a time: a second click while the first is out is refused. */
  readonly #answering = new Set<string>();

  constructor(deps: AppDeps, writes: EventWrites) {
    this.#deps = deps;
    this.#writes = writes;
  }

  /** Every invitation to the user still to come, from mail and from the calendars, one per meeting. */
  async load(userId: string): Promise<Invitation[]> {
    return invitations(await this.#sources(userId));
  }

  /** The invitation the user answers: `messageId` is the mail whose card they answer from, when it is one. */
  async find(
    userId: string,
    body: { uid: string; recurrenceId?: string | null; messageId?: string },
  ): Promise<Invitation | undefined> {
    const { uid, messageId } = body;
    const recurrenceId = body.recurrenceId ?? null;
    const sources = await this.#sources(userId);
    if (!messageId || sources.mail?.some((m) => m.message_id === messageId)) {
      return invitationOf(sources, uid, recurrenceId, messageId);
    }
    // Not among the mails read for the list: one of the user's own too old for it, from the organizer, still names the
    // meeting. Another user's mail and one that does not exist are the same nothing.
    const mail = await this.#deps.db
      .selectFrom('mail_invites as i')
      .innerJoin('messages as m', 'm.id', 'i.message_id')
      .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
      .select(['i.ical', 'm.from_email', 'm.sender_verified', 'm.sender_failed'])
      .where('m.id', '=', messageId)
      .where('a.user_id', '=', userId)
      .where('m.is_deleted', '=', false)
      .executeTakeFirst();
    if (!mail?.ical || !isFromOrganizer(mail.ical, uid, mail)) return undefined;
    return invitationOf(sources, uid, recurrenceId);
  }

  async #sources(userId: string): Promise<InvitationSources> {
    const { db } = this.#deps;
    const rt = calendarRuntime(this.#deps);
    // What the server filed as junk says nothing of a meeting: it neither withdraws, changes nor lists one.
    const mail = (await rt.mailInvites.invitationMail(userId)).filter((m) => !JUNK.test(m.special_use ?? ''));
    // The rows carry the `uid` column the query selected, which the package's row type leaves out.
    const mailUids = [
      ...new Set(mail.map((r) => (r as { uid?: string | null }).uid).filter((u): u is string => !!u)),
    ];
    const calendar = await db
      .selectFrom('calendar_events as e')
      .innerJoin('calendars as c', 'c.id', 'e.calendar_id')
      .select(['e.id', 'e.calendar_id', 'e.uid', 'e.ical', 'c.read_only'])
      .where('e.user_id', '=', userId)
      .where('c.ignored', '=', false)
      .where((eb) => eb.or([eb('e.range_end', 'is', null), eb('e.range_end', '>', sql<Date>`now()`)]))
      .where((eb) =>
        eb.or([
          ...(mailUids.length ? [eb('e.uid', 'in', mailUids)] : []),
          eb('e.ical', 'like', '%NEEDS-ACTION%'),
        ]),
      )
      .execute();
    const uids = [...new Set([...mailUids, ...calendar.map((r) => r.uid).filter((u): u is string => !!u)])];
    const replies: InviteReplyRow[] = uids.length
      ? await db
          .selectFrom('calendar_invite_replies')
          .select(['uid', 'recurrence_id', 'sequence', 'partstat', 'answered_at'])
          .where('user_id', '=', userId)
          .where('uid', 'in', uids)
          .execute()
      : [];
    return { mail, calendar, replies, myEmails: await rt.invites.knownAddresses(userId) };
  }

  /** Events of the user's own that overlap a timed invitation, a few by title. */
  async conflictsOf(userId: string, inv: Invitation, mine: Set<string>) {
    if (inv.allDay) return [];
    const fromMs = Date.parse(inv.start);
    const toMs = Date.parse(inv.end);
    const rows = await this.#deps.db
      .selectFrom('calendar_events as e')
      .innerJoin('calendars as c', 'c.id', 'e.calendar_id')
      .select(['e.uid', 'e.ical'])
      .where('e.user_id', '=', userId)
      .where('c.visible', '=', true)
      .where('c.ignored', '=', false)
      .where('e.range_start', '<', new Date(toMs))
      .where((eb) => eb.or([eb('e.range_end', 'is', null), eb('e.range_end', '>', new Date(fromMs))]))
      .where(sql<boolean>`e.uid IS DISTINCT FROM ${inv.uid}`)
      .execute();
    const out: { summary: string; start: string; end: string }[] = [];
    const pause = eventLoopYielder();
    for (const row of rows) {
      try {
        for (const occ of await expandResourceAsync(row.ical, fromMs, toMs, {}, pause)) {
          if (occ.allDay || occ.status === 'CANCELLED') continue;
          if (Date.parse(occ.start) >= toMs || Date.parse(occ.end) <= fromMs) continue;
          if (roleOf(occ, mine).myStatus === 'DECLINED') continue;
          out.push({ summary: occ.summary, start: occ.start, end: occ.end });
        }
      } catch {
        // an event that cannot be read is no conflict
      }
      if (out.length >= 3) break;
    }
    return out;
  }

  async list(userId: string) {
    const rt = calendarRuntime(this.#deps);
    await rt.mailInvites.readPendingObjects(userId, { timeoutMs: 4000 });
    const all = await this.load(userId);
    const pending = all.filter((i) => i.status === 'NEEDS-ACTION');
    const mine = new Set(await rt.invites.knownAddresses(userId));
    const listed = [];
    for (const [n, inv] of pending.entries()) {
      listed.push({
        ...publicInvitation(inv),
        conflicts: n < MAX_CONFLICT_CHECKS ? await this.conflictsOf(userId, inv, mine) : [],
      });
    }
    const now = Date.now();
    const answered = all
      .filter(
        (i) =>
          i.status !== 'NEEDS-ACTION' &&
          i.answeredAt &&
          now - new Date(i.answeredAt).getTime() < RECENT_ANSWERS_MS,
      )
      .sort((a, b) => new Date(b.answeredAt as string).getTime() - new Date(a.answeredAt as string).getTime())
      .map(publicInvitation);
    return { invitations: listed, answered };
  }

  /**
   * The invitation one of the user's mails carries, for its card (specs/api/calendar.md
   * #calendargetmessageinvitation). `undefined`: no such mail of the user. `null`: the mail holds no
   * iMIP REQUEST, CANCEL or REPLY that can be read.
   */
  async forMessage(userId: string, messageId: string, nowMs = Date.now()) {
    const { db } = this.#deps;
    const rt = calendarRuntime(this.#deps);
    const message = await db
      .selectFrom('messages as m')
      .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
      .select([
        'm.id',
        'm.account_id',
        'm.from_email',
        'm.sender_verified',
        'm.sender_failed',
        'a.email_address',
        'a.name',
      ])
      .where('m.id', '=', messageId)
      .where('a.user_id', '=', userId)
      .where('m.is_deleted', '=', false)
      .executeTakeFirst();
    if (!message) return undefined;
    await rt.mailInvites.readPendingObjects(userId, { timeoutMs: 4000 });
    const row = await db
      .selectFrom('mail_invites')
      .select(['ical', 'method', 'uid'])
      .where('message_id', '=', messageId)
      .executeTakeFirst();
    if (!row?.ical || !row.uid) return null;
    const myEmails = await rt.invites.knownAddresses(userId);
    let obj: ReturnType<typeof itipObjects>;
    try {
      obj = itipObjects(row.ical, myEmails);
    } catch {
      return null;
    }
    const method = (obj.method || String(row.method || '')).toUpperCase();
    if (method !== 'REQUEST' && method !== 'CANCEL' && method !== 'REPLY') return null;
    const ev = obj.events.find((e) => e.uid && !e.recurrenceId) ?? obj.events.find((e) => e.uid);
    if (!ev?.uid) return null;
    const uid = ev.uid;
    const mine = new Set(myEmails.map((e) => e.toLowerCase()));
    // Who may send this (RFC 5546 3.2, RFC 6047 3): the ORGANIZER for a REQUEST or CANCEL, the
    // answering ATTENDEE for a REPLY. Anyone else's is shown as unverified, read from this mail alone.
    const replier = method === 'REPLY' ? replyingAttendee(message, ev) : null;
    const senderOk = method === 'REPLY' ? Boolean(replier) : fromOrganizer(message, ev);

    // A REQUEST still open is the one the invitations list shows, with its answer and its calendar copy.
    let base: Record<string, unknown> | null = null;
    let conflicts: { summary: string; start: string; end: string }[] = [];
    if (method === 'REQUEST') {
      const all = await this.load(userId);
      // The list holds this mail only when it was taken into account; a mail it ignored (another
      // sender, a UID run by someone else) is not shown as the meeting the list knows.
      const inv =
        all.find((i) => i.messageIds.includes(messageId)) ??
        (senderOk
          ? all.find(
              (i) =>
                i.uid === uid &&
                (i.recurrenceId || null) === (ev.recurrenceId || null) &&
                i.organizer.email === ev.organizer?.email,
            )
          : undefined);
      if (inv) {
        base = publicInvitation(inv);
        conflicts = await this.conflictsOf(userId, inv, mine);
      }
    }
    if (!base) {
      // Read from the mail itself: a cancellation, a reply, or a request whose meeting is over.
      const occ = readOccurrence(row.ical, ev.recurrenceId, nowMs);
      if (!occ) return null;
      const copies = await db
        .selectFrom('calendar_events as e')
        .innerJoin('calendars as c', 'c.id', 'e.calendar_id')
        .select(['e.id', 'e.calendar_id', 'e.ical', 'c.read_only'])
        .where('e.user_id', '=', userId)
        .where('e.uid', '=', uid)
        .where('c.ignored', '=', false)
        .orderBy('c.read_only')
        .execute();
      // A copy with this UID is this meeting only when the same organizer runs it: a mail reusing
      // the UID of someone else's event is not linked to it.
      const copy = copies.find((c) => sameCopyOrganizer(c.ical, uid, ev));
      const collides = copies.length > 0 && !copy;
      const answer = await db
        .selectFrom('calendar_invite_replies')
        .select(['partstat', 'answered_at', 'sequence'])
        .where('user_id', '=', userId)
        .where('uid', '=', uid)
        .where('recurrence_id', '=', ev.recurrenceId || '')
        .executeTakeFirst();
      const current = answer && answer.sequence >= ev.sequence ? answer : null;
      base = {
        key: inviteKey(uid, ev.recurrenceId),
        uid,
        recurrenceId: ev.recurrenceId,
        sequence: ev.sequence,
        source: 'mail',
        status: current?.partstat ?? ev.me?.status ?? 'NEEDS-ACTION',
        answeredAt: current ? new Date(current.answered_at).toISOString() : null,
        summary: occ.summary,
        location: occ.location,
        description: occ.description,
        allDay: occ.allDay,
        start: occ.start,
        end: occ.end,
        timezone: occ.timezone,
        isRecurring: Boolean(occ.isRecurring),
        organizer: ev.organizer ?? { email: null, name: null },
        invitedAs: ev.me?.email ?? message.email_address.toLowerCase(),
        messageId,
        messageIds: [messageId],
        accountId: message.account_id,
        accountEmail: message.email_address,
        accountName: message.name,
        eventId: copy?.id ?? null,
        calendarId: copy?.calendar_id ?? null,
        readOnly: Boolean(copy?.read_only),
        verified: senderOk && !collides,
      };
      if (method === 'REPLY') {
        // The attendee who sent it, else (unverified) the first one not the user's, as it claims.
        const claimed =
          (replier && occ.attendees.find((a) => a.email?.toLowerCase() === replier.email)) ??
          occ.attendees.find((a) => a.email && !mine.has(a.email.toLowerCase())) ??
          occ.attendees[0];
        return {
          ...base,
          conflicts,
          method,
          updated: false,
          previousStart: null,
          agendaHas: null,
          replier: claimed?.email
            ? { name: claimed.name, email: claimed.email, status: claimed.status ?? 'NEEDS-ACTION' }
            : null,
        };
      }
    }
    // An earlier revision of the same meeting: another mail of the user, or the calendar's copy.
    let previousStart: string | null = null;
    if (method === 'REQUEST') {
      const older = await db
        .selectFrom('mail_invites as i')
        .innerJoin('messages as m', 'm.id', 'i.message_id')
        .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
        .leftJoin('folders as f', (join) =>
          join.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
        )
        .select(['i.ical'])
        .where(sql<boolean>`lower(coalesce(f.special_use, '')) NOT IN ('\\junk', 'junk', '\\spam', 'spam')`)
        .where('a.user_id', '=', userId)
        .where('i.uid', '=', uid)
        .where('i.sequence', '<', ev.sequence)
        .where('i.ical', '<>', '')
        .orderBy('i.sequence', 'desc')
        .limit(1)
        .executeTakeFirst();
      const copy = older
        ? null
        : await db
            .selectFrom('calendar_events')
            .select('ical')
            .where('user_id', '=', userId)
            .where('uid', '=', uid)
            .executeTakeFirst();
      const earlier = older?.ical ?? copy?.ical ?? null;
      if (
        earlier &&
        sameCopyOrganizer(earlier, uid, ev) &&
        sequenceOf(earlier, uid, ev.recurrenceId) < ev.sequence
      ) {
        previousStart = readOccurrence(earlier, ev.recurrenceId, nowMs)?.start ?? null;
      }
    }
    // What the calendar's own copy still holds when it is of an older revision than this mail: the copy follows only
    // when the person answers again (and a plain add leaves an existing copy alone), so the card must say it.
    let agendaHas: { start: string; end: string; location: string | null } | null = null;
    const copyId = typeof base.eventId === 'string' ? base.eventId : null;
    if (method === 'REQUEST' && copyId) {
      const copy = await db
        .selectFrom('calendar_events')
        .select('ical')
        .where('id', '=', copyId)
        .where('user_id', '=', userId)
        .executeTakeFirst();
      if (copy?.ical && sequenceOf(copy.ical, uid, ev.recurrenceId) < ev.sequence) {
        const held = readOccurrence(copy.ical, ev.recurrenceId, nowMs);
        if (held) agendaHas = { start: held.start, end: held.end, location: held.location ?? null };
      }
    }
    return {
      ...base,
      conflicts,
      method,
      updated: previousStart !== null,
      previousStart,
      agendaHas,
      replier: null,
    };
  }

  /**
   * Puts a mailed invitation into a calendar without answering it (specs/api/calendar.md
   * #calendaraddinvitation): the object as mailed, PARTSTAT untouched, nothing sent to the organizer.
   * One already in a calendar is not written twice.
   */
  async addToCalendar(
    userId: string,
    inv: Invitation,
    calendarId: string | undefined,
  ): Promise<
    { eventId: string; calendarId: string } | { noCalendar: true } | { error: unknown; accountId: string }
  > {
    if (inv.eventId && inv.calendarId) return { eventId: inv.eventId, calendarId: inv.calendarId };
    const calendar = await this.targetCalendar(userId, inv.invitedAs, calendarId);
    if (!calendar) return { noCalendar: true };
    const { client } = calendarRuntime(this.#deps);
    try {
      const ical = mergeInvite(null, withoutAlarms(inv.ical), inv.recurrenceId);
      const creds = await this.#writes.credentialsFor(calendar);
      const href = this.#writes.hrefFor(calendar.url, inv.uid);
      const put = await client.putEvent(href, ical, creds, { create: true, scheduleReply: false });
      const eventId = await this.#writes.storeFromServer(
        calendar.id,
        calendar.user_id,
        put.url,
        ical,
        creds,
        put.etag,
      );
      return { eventId, calendarId: calendar.id };
    } catch (error) {
      return { error, accountId: calendar.account_id };
    }
  }

  /** The calendar a mailed invitation goes into: the one asked for, else the best writable one. */
  async targetCalendar(
    userId: string,
    invitedAs: string,
    calendarId: string | undefined,
  ): Promise<CalendarForWrite | null> {
    const { db } = this.#deps;
    if (calendarId) {
      const asked = await loadCalendar(db, userId, calendarId);
      return !asked || asked.read_only ? null : asked;
    }
    const row = await db
      .selectFrom('calendars as c')
      .innerJoin('caldav_accounts as a', 'a.id', 'c.account_id')
      .select(['c.id'])
      .where('c.user_id', '=', userId)
      .where('c.ignored', '=', false)
      .where('c.read_only', '=', false)
      .orderBy(sql`(lower(a.username) = ${invitedAs} OR ${invitedAs} = ANY(a.calendar_addresses))`, 'desc')
      .orderBy('c.visible', 'desc')
      .orderBy('a.created_at')
      .orderBy(sql`COALESCE(c.display_name, c.name)`)
      .limit(1)
      .executeTakeFirst();
    return row ? loadCalendar(db, userId, row.id) : null;
  }

  /**
   * The answer written into the calendar: over the copy there, brought up to the mailed revision, or as
   * a new event. A server that schedules is asked not to answer too: the reply is mailed.
   */
  async writeInvite(
    userId: string,
    inv: Invitation,
    partstat: string,
    myEmails: string[],
    calendarId: string | undefined,
  ): Promise<{ eventId?: string; calendarId?: string; noCalendar?: true }> {
    const { client } = calendarRuntime(this.#deps);
    const existing = inv.eventId ? await this.#writes.event(userId, inv.eventId) : null;
    if (existing && !existing.read_only) {
      const { ical } = setInviteReply(
        mergeInvite(existing.ical, withoutAlarms(inv.ical), inv.recurrenceId),
        myEmails,
        partstat,
        inv.recurrenceId,
      );
      const creds = await this.#writes.credentialsFor(existing);
      await client.putEvent(existing.href, ical, creds, {
        etag: await this.#writes.versionOf(existing, creds),
        scheduleReply: false,
      });
      await this.#writes.storeFromServer(existing.calendar_id, existing.user_id, existing.href, ical, creds);
      return { eventId: existing.id, calendarId: existing.calendar_id };
    }
    // A declined invitation is not added; one already in a calendar keeps the answer on it.
    if (partstat === 'DECLINED') return {};
    const calendar = await this.targetCalendar(userId, inv.invitedAs, calendarId);
    if (!calendar) return { noCalendar: true };
    const { ical } = setInviteReply(
      mergeInvite(null, withoutAlarms(inv.ical), inv.recurrenceId),
      myEmails,
      partstat,
      inv.recurrenceId,
    );
    const creds = await this.#writes.credentialsFor(calendar);
    const href = this.#writes.hrefFor(calendar.url, inv.uid);
    const put = await client.putEvent(href, ical, creds, { create: true, scheduleReply: false });
    return {
      eventId: await this.#writes.storeFromServer(
        calendar.id,
        calendar.user_id,
        put.url,
        ical,
        creds,
        put.etag,
      ),
      calendarId: calendar.id,
    };
  }

  /**
   * Which of the user's addresses the invitation answers for, when its sender listed several: the one the mail was
   * delivered to, else one of its To or Cc, else the receiving account's. The order of the list is the sender's, and
   * would have the user confirm an address the mail did not come to. An alias goes before the account's own address,
   * which a server may add to the delivery headers itself.
   */
  async #invitedAs(userId: string, inv: Invitation): Promise<string> {
    const mine = new Set((await calendarRuntime(this.#deps).invites.knownAddresses(userId)).map(lower));
    const listed = new Set(
      itipObjects(inv.ical)
        .events.filter((e) => (e.recurrenceId || null) === (inv.recurrenceId || null))
        .flatMap((e) => e.attendees.map((a) => a.email))
        .filter((a) => mine.has(a)),
    );
    if (listed.size < 2 || !inv.messageId) return inv.invitedAs;
    const mail = await this.#deps.db
      .selectFrom('messages')
      .select(['delivery_addresses', 'to_addresses', 'cc_addresses'])
      .where('id', '=', inv.messageId)
      .executeTakeFirst();
    const account = lower(inv.accountEmail);
    const heads = [...addressList(mail?.to_addresses), ...addressList(mail?.cc_addresses)];
    for (const from of [addressList(mail?.delivery_addresses), heads, [account]]) {
      const found = from.filter((a) => listed.has(a));
      const best = found.find((a) => a !== account) ?? found[0];
      if (best) return best;
    }
    return inv.invitedAs;
  }

  /** The address the answer is mailed from: the invited one when it is the user's, else the receiving account's. */
  async #replySender(userId: string, inv: Invitation): Promise<string | null> {
    const own = new Set((await calendarRuntime(this.#deps).invites.ownAddresses(userId)).map((o) => o.email));
    if (own.has(inv.invitedAs)) return inv.invitedAs;
    const received = String(inv.accountEmail || '').toLowerCase();
    return own.has(received) ? received : null;
  }

  /**
   * An invitation known only from mail: the REPLY goes out first, as the organizer waits for it, then the
   * answer is recorded and the event written into a calendar. A calendar that refuses leaves the answer sent.
   */
  async answerMail(
    userId: string,
    inv: Invitation,
    partstat: string,
    opts: MailOpts,
    calendarId: string | undefined,
  ): Promise<
    MailResult & { eventId?: string; calendarId?: string; noCalendar?: true; calendarError?: string }
  > {
    const rt = calendarRuntime(this.#deps);
    inv = { ...inv, invitedAs: await this.#invitedAs(userId, inv) };
    const from = await this.#replySender(userId, inv);
    if (!from) throw new NoSenderError('No mail account sends from the invited address');
    const { ical, email } = setInviteReply(inv.ical, [inv.invitedAs], partstat, inv.recurrenceId);
    const sent = await rt.invites.mailItip({
      userId,
      from,
      to: [inv.organizer.email as string],
      method: 'REPLY',
      ics: replyMessage(ical, email, inv.recurrenceId),
      kind: partstat.toLowerCase() as MailKind,
      only: [email],
      ...opts,
    });
    if (!sent.sent) {
      throw new Error(
        sent.rejected.length ? 'The organizer address was refused' : 'The answer could not be sent',
      );
    }
    await this.#deps.db
      .insertInto('calendar_invite_replies')
      .values({
        user_id: userId,
        uid: inv.uid,
        recurrence_id: inv.recurrenceId || '',
        sequence: inv.sequence,
        partstat,
        summary: inv.summary || null,
      })
      .onConflict((oc) =>
        oc.columns(['user_id', 'uid', 'recurrence_id']).doUpdateSet((eb) => ({
          sequence: eb.ref('excluded.sequence'),
          partstat: eb.ref('excluded.partstat'),
          summary: eb.ref('excluded.summary'),
          answered_at: sql`now()`,
        })),
      )
      .execute();
    try {
      const written = await this.writeInvite(
        userId,
        inv,
        partstat,
        await rt.invites.knownAddresses(userId),
        calendarId,
      );
      return { invitesSent: sent.sent, ...written };
    } catch (err) {
      this.#deps.log.warn({ err }, 'calendar: an answered invitation could not be written to the calendar');
      const conflict = (err as { conflict?: boolean }).conflict;
      return {
        invitesSent: sent.sent,
        calendarError: conflict ? 'This event changed on the server' : (err as Error).message,
      };
    }
  }

  /** Takes the one-answer-at-a-time lock; null when the invitation is already being answered. */
  lock(userId: string, uid: string, recurrenceId: string | null): (() => void) | null {
    const key = `${userId}\n${uid}\n${recurrenceId || ''}`;
    if (this.#answering.has(key)) return null;
    this.#answering.add(key);
    return () => this.#answering.delete(key);
  }
}

const lower = (a: unknown): string => String(a ?? '').toLowerCase();

/** The addresses of a stored JSON list, of strings or of `{ email }`. */
const addressList = (list: unknown): string[] =>
  Array.isArray(list)
    ? list.map((a) => lower(typeof a === 'string' ? a : (a as { email?: unknown } | null)?.email))
    : [];

/** No mail account of the user sends from the address an invitation names. */
export class NoSenderError extends Error {
  override name = 'NoSenderError';
}

/** The occurrence a mailed object describes: the next one to come, else its first. Null when unreadable. */
function readOccurrence(ical: string, recurrenceId: string | null, nowMs: number) {
  for (const at of [nowMs, 0]) {
    try {
      const occ =
        nextOccurrence(ical, recurrenceId, at) ?? nextOccurrence(uncancelled(ical), recurrenceId, at);
      if (occ) return occ;
    } catch {
      // unreadable: try the next way, then give up
    }
  }
  return null;
}

/** Whether a mailed object about this UID came from its ORGANIZER. */
function isFromOrganizer(ical: string, uid: string, mail: Parameters<typeof fromOrganizer>[0]): boolean {
  try {
    return itipObjects(ical).events.some((e) => e.uid === uid && fromOrganizer(mail, e));
  } catch {
    return false;
  }
}

/** Whether a stored object with this UID is run by the same ORGANIZER as a mailed one. */
function sameCopyOrganizer(ical: string, uid: string, ev: Parameters<typeof sameOrganizer>[0]): boolean {
  try {
    return itipObjects(ical).events.some((e) => e.uid === uid && sameOrganizer(e, ev));
  } catch {
    return false;
  }
}

/** A cancelled object read as if it were not, so a CANCEL still shows what it cancels. */
const uncancelled = (ical: string): string => ical.replace(/^STATUS:CANCELLED\r?$/gim, 'STATUS:CONFIRMED');

function sequenceOf(ical: string, uid: string, recurrenceId: string | null): number {
  try {
    const events = itipObjects(ical).events.filter((e) => e.uid === uid);
    const ev = events.find((e) => (e.recurrenceId || null) === (recurrenceId || null)) ?? events[0];
    return ev ? ev.sequence : Number.POSITIVE_INFINITY;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
