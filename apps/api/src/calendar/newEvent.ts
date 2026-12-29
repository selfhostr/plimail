// The creation of one event (`calendar.createEvent`): what is asked of the server first, the write, then the guests. With
// a key (create/keys.ts) each part may be the work of an earlier try, which a later one finds and ends.
import {
  buildEvent,
  CaldavError,
  type EventInput,
  type InvitePlan,
  inviteInfo,
  isCaldavReadOnlyError,
} from '@plimail/calendar';
import { sql } from 'kysely';
import { CreateBusyError, type CreateOutcome, contentOf, createOnce, saidNo, uidOf } from '../create/keys.ts';
import type { AppDeps } from '../env.ts';
import { calendarRuntime } from './runtime.ts';
import { type CalendarForWrite, loadCalendar, upsertEvent } from './store.ts';
import type { EventWrites, MailOpts, MailResult } from './writes.ts';

/** The colour of the event is not one of its calendar's (`colorUnavailable`). */
export class ColorUnavailableError extends Error {
  override name = 'ColorUnavailableError';
}

/** A try stopped while it mailed the guests: as for a send, nothing goes twice and the person is told. */
const MAYBE_TOLD: MailResult = {
  inviteError: 'The invitation may not have been sent to the guests. Check the Sent folder or ask them.',
  inviteErrorCode: 'check_sent',
};

/** What makes two tries the same event: no name of a guest, no order, no zone that changes nothing, no mail option. */
function said(calendarId: string, e: EventInput): unknown {
  const at = (v: string | undefined) => (e.allDay || v === undefined ? v : new Date(v).toISOString());
  return {
    calendarId,
    summary: e.summary,
    location: e.location,
    description: e.description,
    allDay: e.allDay,
    start: at(e.start),
    end: at(e.end),
    // The moment is in the times; the zone counts for those that come back.
    timezone: e.recurrence && !e.allDay ? e.timezone : null,
    recurrence: e.recurrence,
    attendees: e.attendees?.map((a) => a.email).sort(),
    // 0 is a reminder at the start, null none.
    reminder: e.reminderMinutes,
    color: e.color,
  };
}

export class NewEvent {
  readonly #deps: AppDeps;
  readonly #writes: EventWrites;
  readonly #userId: string;
  readonly #calendar: CalendarForWrite;
  readonly #input: EventInput;
  readonly #opts: MailOpts;
  #creds: Awaited<ReturnType<EventWrites['credentialsFor']>> | null = null;
  #plan: InvitePlan | null = null;
  #ical = '';

  constructor(
    deps: AppDeps,
    writes: EventWrites,
    userId: string,
    calendar: CalendarForWrite,
    input: EventInput,
    opts: MailOpts,
  ) {
    this.#deps = deps;
    this.#writes = writes;
    this.#userId = userId;
    this.#calendar = calendar;
    this.#input = input;
    this.#opts = opts;
  }

  async prepare(): Promise<void> {
    const calendar = this.#calendar;
    if (this.#input.attendees?.length) {
      const planned = await this.#writes.planFor(this.#userId, { ...calendar, calendar_url: calendar.url });
      this.#creds = planned.creds;
      this.#plan = planned.plan;
      this.#input.organizer = planned.plan.organizer;
    } else {
      this.#creds = await this.#writes.credentialsFor(calendar);
    }
  }

  async create(givenUid?: string): Promise<string> {
    const { id, user_id, url } = this.#calendar;
    const creds = this.#creds ?? (await this.#writes.credentialsFor(this.#calendar));
    const { uid, ical } = buildEvent(this.#input as Parameters<typeof buildEvent>[0], givenUid);
    this.#ical = ical;
    const put = await calendarRuntime(this.#deps).client.putEvent(
      this.#writes.hrefFor(url, uid),
      ical,
      creds,
      {
        create: true,
      },
    );
    return this.#writes.storeFromServer(id, user_id, put.url, ical, creds, put.etag);
  }

  /** Invites the guests. `now`: `create` just made the event; else it is read as it is, guests included. */
  async tell(
    eventId: string,
    now: boolean,
    mailing: () => Promise<void> = async () => {},
  ): Promise<MailResult> {
    if (!now) {
      const event = await this.#writes.event(this.#userId, eventId);
      const { organizer, attendees } = event ? inviteInfo(event.ical) : { organizer: null, attendees: [] };
      if (!event || !organizer || !attendees.length) return {};
      const { plan } = await this.#writes.planFor(this.#userId, event);
      if (!plan.myEmails.includes(organizer)) return {};
      this.#plan = { ...plan, organizer: { name: plan.organizer?.name ?? null, email: organizer } };
      this.#ical = event.ical;
    }
    const to = inviteInfo(this.#ical).attendees;
    if (to.length && this.#plan?.mode === 'mail') await mailing();
    return this.#writes.mailAfterWrite(
      this.#userId,
      this.#plan,
      [{ to, method: 'REQUEST', ics: this.#ical, kind: 'invite' }],
      this.#opts,
    );
  }

  createOnce(key: string, colorAllowed: boolean): Promise<CreateOutcome> {
    const { encryptionKey } = this.#deps.config;
    const userId = this.#userId;
    return createOnce(
      this.#deps.db,
      {
        userId,
        key,
        kind: 'event',
        uid: uidOf(encryptionKey, userId, key),
        place: this.#calendar.id,
        content: contentOf(encryptionKey, said(this.#calendar.id, this.#input)),
      },
      {
        find: (uid, id) => this.#find(uid, id),
        look: (uid, place) => this.#look(uid, place),
        prepare: async () => {
          if (!colorAllowed) throw new ColorUnavailableError();
          await this.prepare();
        },
        create: (uid) => this.create(uid),
        taken: (err) => err instanceof CaldavError && err.conflict,
        refused: (err) => isCaldavReadOnlyError(err) || (err instanceof CaldavError && saidNo(err.status)),
        finish: (id, now, mailing) => this.tell(id, now, mailing),
        unsure: MAYBE_TOLD,
      },
    );
  }

  async #find(uid: string, id: string | null): Promise<string | null> {
    const { rows } = await sql<{ id: string }>`
      SELECT id FROM calendar_events
       WHERE user_id = ${this.#userId}::uuid AND (uid = ${uid} OR id = ${id}::uuid)
       ORDER BY (id = ${id}::uuid) DESC NULLS LAST LIMIT 1`.execute(this.#deps.db);
    return rows[0]?.id ?? null;
  }

  /** The event on the server of the calendar `place`: at its address, else wherever the server put it. */
  async #look(uid: string, place: string | null): Promise<string | null> {
    const { db } = this.#deps;
    const rt = calendarRuntime(this.#deps);
    const calendar = await loadCalendar(db, this.#userId, place);
    if (!calendar || calendar.subscription) return null;
    const href = this.#writes.hrefFor(calendar.url, uid);
    const there = await rt.client.getEvent(href, await this.#writes.credentialsFor(calendar));
    if (there) {
      return upsertEvent(db, { calendarId: calendar.id, userId: calendar.user_id, href, ...there });
    }
    const synced = await rt.sync.syncAccount(calendar.account_id);
    // The run in progress may have read the server before the event was there.
    if (!synced.ok && synced.busy) throw new CreateBusyError('A sync is in progress');
    const found = await this.#find(uid, null);
    if (found || synced.ok) return found;
    // Not read, so not known to be missing: another event of the same calendar that is broken says nothing of this one.
    if (synced.unread === 'all' || synced.unread.includes(calendar.id)) throw new CaldavError(synced.error);
    return null;
  }
}
