// Invitations waiting for an answer: listing them from mail and from the calendars, and answering one
// (specs/api/calendar.md#calendarlistinvitations, #calendarreplyinvitation).
import {
  eventLoopYielder,
  expandResourceAsync,
  type Invitation,
  type InviteReplyRow,
  invitations,
  type MailKind,
  mergeInvite,
  publicInvitation,
  replyMessage,
  roleOf,
  setInviteReply,
} from '@plimail/calendar';
import { sql } from 'kysely';
import type { AppDeps } from '../env.ts';
import { calendarRuntime } from './runtime.ts';
import { type CalendarForWrite, loadCalendar } from './store.ts';
import type { EventWrites, MailOpts, MailResult } from './writes.ts';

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
    const { db } = this.#deps;
    const rt = calendarRuntime(this.#deps);
    const mail = await rt.mailInvites.invitationMail(userId);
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
    return invitations({
      mail,
      calendar,
      replies,
      myEmails: await rt.invites.knownAddresses(userId),
    });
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
        mergeInvite(existing.ical, inv.ical, inv.recurrenceId),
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
      mergeInvite(null, inv.ical, inv.recurrenceId),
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

/** No mail account of the user sends from the address an invitation names. */
export class NoSenderError extends Error {
  override name = 'NoSenderError';
}
