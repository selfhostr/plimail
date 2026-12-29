// Writes to a CalDAV server and the local copy: the server first, guarded by the stored etag, and the row
// only once the server accepted it (specs/api/calendar.md). Mail goes out afterwards, never failing the write.
import { createHash, randomUUID } from 'node:crypto';
import {
  type CaldavCredentials,
  CaldavError,
  CalendarCodeError,
  CalendarNotFoundError,
  hasReplied,
  type InvitePlan,
  type ItipMethod,
  inviteInfo,
  isCaldavReadOnlyError,
  itipObjects,
  type MailKind,
  type MailLabels,
  mailLabels,
  replyMessage,
  seriesMarkers,
  setInviteReply,
  setReply,
} from '@plimail/calendar';
import { redactHref } from '@plimail/core';
import { sql } from 'kysely';
import type { AppDeps } from '../env.ts';
import { importedGuests } from './received.ts';
import { type CalendarRuntime, calendarRuntime } from './runtime.ts';
import { type CalendarForWrite, type EventForWrite, loadEvent, upsertEvent } from './store.ts';
import { zoneName } from './validation.ts';

/** A UID that is a plain file name, as the .ics import takes it (packages/calendar/src/icsImport.ts). */
const SAFE_NAME = /^[A-Za-z0-9@._-]{1,150}$/;

/** An HTTP answer a write decided on. */
export type Failure = { status: 400 | 403 | 404 | 409 | 502 | 503; body: { error: string; code?: string } };

/** A refusal that is the caller's fault, not the server's (answering an event that is not an invitation). */
export class BadRequestError extends Error {
  override name = 'BadRequestError';
}

export const readOnly = (): Failure => ({
  status: 403,
  body: { error: 'This calendar is read-only', code: 'read_only' },
});

/** What a failed write answers. A conflict waits for the server's newer version to sync first. */
export async function writeFailure(deps: AppDeps, err: unknown, accountId: string): Promise<Failure> {
  const runtime = calendarRuntime(deps);
  const message = err instanceof Error ? err.message : String(err);
  // Backstop of the route-level check: a write that got this far is still refused by the client.
  if (isCaldavReadOnlyError(err)) return { status: 503, body: { error: message, code: err.code } };
  if (err instanceof CaldavError) {
    if (err.conflict) {
      await runtime.sync
        .syncAccount(accountId)
        .catch((e: unknown) => deps.log.warn({ err: e }, 'calendar: sync after a conflict failed'));
      return { status: 409, body: { error: 'This event changed on the server', code: 'conflict' } };
    }
    if (err.notFound) return { status: 404, body: { error: message } };
    if (err.forbidden) return readOnly();
  }
  if (err instanceof CalendarNotFoundError) return { status: 404, body: { error: message } };
  if (err instanceof CalendarCodeError && err.code === 'no_organizer') {
    return { status: 400, body: { error: message, code: 'no_sender' } };
  }
  // The series' rule is richer than the editor's (BYSETPOS, several RRULEs, RDATE...): nothing was written.
  if (err instanceof CalendarCodeError && err.code === 'rule_not_editable') {
    return { status: 409, body: { error: 'rule_not_editable', code: 'rule_not_editable' } };
  }
  if (err instanceof BadRequestError) return { status: 400, body: { error: message } };
  deps.log.warn({ err }, 'calendar: write failed');
  return { status: 502, body: { error: message } };
}

export type MailOpts = { labels: MailLabels; lang: string; timeZone: string };

export function mailOptions(
  body: { lang?: string; timezone?: string | null; mailLabels?: unknown } | undefined,
): MailOpts {
  const lang = typeof body?.lang === 'string' && /^[a-zA-Z-]{2,20}$/.test(body.lang) ? body.lang : 'en';
  return { labels: mailLabels(body?.mailLabels), lang, timeZone: zoneName(body?.timezone) || 'UTC' };
}

export type MailResult = {
  unchanged?: true;
  invitesSent?: number;
  inviteError?: string;
  inviteErrorCode?: string;
};

type Outgoing = {
  from?: string;
  to: string[];
  method: ItipMethod;
  ics: string;
  kind: MailKind;
  only?: string[];
};

const sameObject = (a: string, b: string): boolean =>
  a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim();

const hrefIn = (calendarUrl: string, name: string): string =>
  new URL(name, calendarUrl.endsWith('/') ? calendarUrl : `${calendarUrl}/`).href;

export class EventWrites {
  readonly #deps: AppDeps;
  readonly #rt: CalendarRuntime;

  constructor(deps: AppDeps) {
    this.#deps = deps;
    this.#rt = calendarRuntime(deps);
  }

  credentialsFor(row: {
    server_url: string;
    username: string;
    password: string;
    id?: string;
    user_id?: string;
  }) {
    return this.#rt.sync.credentialsFor({
      id: row.id ?? '',
      user_id: row.user_id ?? '',
      server_url: row.server_url,
      username: row.username,
      password: row.password,
    });
  }

  /** Whether the account's server schedules, who organizes, and which addresses are the user's. */
  async planFor(
    userId: string,
    row: {
      account_id: string;
      calendar_url?: string;
      url?: string;
      server_url: string;
      username: string;
      password: string;
    },
  ): Promise<{ creds: CaldavCredentials; plan: InvitePlan }> {
    const creds = await this.credentialsFor(row);
    const calendarUrl = (row.calendar_url ?? row.url) as string;
    const plan = await this.#rt.invites.planInvites({
      userId,
      accountId: row.account_id,
      calendarUrl,
      username: row.username,
      creds,
    });
    return { creds, plan };
  }

  /** Stores what the server holds now, not what was sent: servers may rewrite the object. */
  async storeFromServer(
    calendarId: string,
    userId: string,
    href: string,
    ical: string,
    creds: CaldavCredentials,
    sentEtag: string | null = null,
  ): Promise<string> {
    let etag = sentEtag;
    let stored = ical;
    try {
      const read = await this.#rt.client.getEvent(href, creds);
      if (read) {
        etag = read.etag || (read.ical === ical ? sentEtag : null);
        stored = read.ical;
      }
    } catch (err) {
      this.#deps.log.warn({ err, href: redactHref(href) }, 'calendar: could not re-read the event');
    }
    return upsertEvent(this.#deps.db, { calendarId, userId, href, etag, ical: stored });
  }

  /**
   * The version an edit is made against. A row stored without one is read again and used only if the
   * server still holds what the row holds: anything else could be a change made elsewhere.
   */
  async versionOf(event: EventForWrite, creds: CaldavCredentials): Promise<string> {
    if (event.etag) return event.etag;
    const current = await this.#rt.client.getEvent(event.href, creds);
    if (!current) throw new CaldavError('Event not found on the server', { notFound: true });
    if (!current.etag || !sameObject(current.ical, event.ical)) {
      throw new CaldavError('Event changed on the server', { conflict: true });
    }
    await this.#deps.db
      .updateTable('calendar_events')
      .set({ etag: current.etag })
      .where('id', '=', event.id)
      .where('etag', 'is', null)
      .execute();
    return current.etag;
  }

  /** The row the user removed: a sync that listed the event before the removal must not bring it back. */
  async dropLocal(event: { id: string; calendar_id: string; href: string }): Promise<void> {
    this.#rt.sync.noteRemoved(event.calendar_id, event.href);
    await this.#deps.db.deleteFrom('calendar_events').where('id', '=', event.id).execute();
  }

  /**
   * Some servers (MDaemon, like Outlook) drop a series' exceptions and exclusions when its start
   * changes, which brings deleted occurrences back. The series has its new start, so it is sent again.
   */
  async putKeepingMarkers(href: string, ical: string, creds: CaldavCredentials, etag: string): Promise<void> {
    const { client } = this.#rt;
    await client.putEvent(href, ical, creds, { etag });
    const sent = seriesMarkers(ical);
    if (!sent) return;
    const stored = await client.getEvent(href, creds);
    if (!stored || seriesMarkers(stored.ical) >= sent) return;
    await client.putEvent(href, ical, creds, { etag: stored.etag });
    const again = await client.getEvent(href, creds);
    if (again && seriesMarkers(again.ical) < sent) {
      this.#deps.log.warn(
        { href: redactHref(href) },
        'calendar: the server dropped exceptions and would not take them back',
      );
    }
  }

  /**
   * One MOVE on the server, so the event is never in both calendars or in neither, then the edit at its
   * new place. A server that will not move between these calendars gets a copy, then a guarded deletion
   * of the original, which at worst leaves both.
   */
  async moveToCalendar(
    event: EventForWrite,
    target: CalendarForWrite,
    ical: string,
    creds: CaldavCredentials,
    etag: string,
  ): Promise<void> {
    const { client } = this.#rt;
    const base = target.url.endsWith('/') ? target.url : `${target.url}/`;
    let moved: string;
    try {
      const name = new URL(event.href).pathname.split('/').filter(Boolean).pop() as string;
      moved = (await client.moveEvent(event.href, new URL(name, base).href, creds, { etag })).url;
    } catch (err) {
      if (!(err instanceof CaldavError) || !err.unsupported) throw err;
      const href = new URL(`${randomUUID()}.ics`, base).href;
      const put = await client.putEvent(href, ical, creds, { create: true });
      await this.storeFromServer(target.id, target.user_id, put.url, ical, creds, put.etag);
      await client.deleteEvent(event.href, creds, { etag });
      await this.dropLocal(event);
      return;
    }
    await this.dropLocal(event);
    let edited = false;
    try {
      const now = await client.getEvent(moved, creds);
      if (!now) throw new CaldavError('Event not found on the server', { notFound: true });
      await this.putKeepingMarkers(moved, ical, creds, now.etag as string);
      edited = true;
    } finally {
      await this.storeFromServer(target.id, target.user_id, moved, edited ? ical : event.ical, creds);
    }
  }

  /**
   * Mails what a server that does not schedule leaves to the client. The event is saved by now, so a
   * failure is reported beside the success and does not keep the other messages from going out.
   */
  async mailAfterWrite(
    userId: string,
    plan: InvitePlan | null,
    messages: Outgoing[],
    opts: MailOpts,
  ): Promise<MailResult> {
    if (plan?.mode !== 'mail' || !plan.organizer) return {};
    let sent = 0;
    let failure: (Error & { code?: string }) | null = null;
    for (const m of messages) {
      // Guests that came with an imported file were invited by someone else, or long ago: nobody here mails them.
      const untold = m.method === 'REPLY' ? null : importedGuests(m.ics);
      const to = m.to.filter((e) => !untold?.has(e));
      if (!to.length) continue;
      try {
        // An exception run by someone else beside a series of the user is no object the user wrote.
        if (untold && new Set(itipObjects(m.ics).events.flatMap((e) => e.organizer?.email ?? [])).size > 1) {
          throw new Error('This event names several organizers: its guests were not told');
        }
        const { from, ...rest } = { ...m, to };
        sent += (
          await this.#rt.invites.mailItip({ userId, from: from || plan.organizer.email, ...rest, ...opts })
        ).sent;
      } catch (err) {
        failure ||= err as Error;
      }
    }
    return {
      ...(sent ? { invitesSent: sent } : {}),
      ...(failure
        ? { inviteError: failure.message, ...(failure.code ? { inviteErrorCode: failure.code } : {}) }
        : {}),
    };
  }

  /** The new object's href on a calendar: the UID, or its hash when it is no plain file name (anyone writes a UID). */
  hrefFor(calendarUrl: string, uid: string): string {
    const name = SAFE_NAME.test(uid) ? uid : createHash('sha256').update(uid).digest('hex').slice(0, 40);
    return hrefIn(calendarUrl, `${encodeURIComponent(name)}.ics`);
  }

  /** The user's answer to an invitation on the calendar's copy: the series, or one occurrence. */
  async answerEvent(
    userId: string,
    event: EventForWrite,
    partstat: string,
    opts: MailOpts,
    recurrenceId: string | null = null,
  ): Promise<MailResult> {
    const { creds, plan } = await this.planFor(userId, event);
    const { organizer } = inviteInfo(event.ical);
    if (!organizer || plan.myEmails.includes(organizer)) {
      throw new BadRequestError('This is not an invitation from someone else');
    }
    // The same answer again (a retry): the organizer has it, unless its mail failed or never left.
    if (
      !recurrenceId &&
      hasReplied(event.ical, plan.myEmails, partstat) &&
      !(await this.untold(userId, event.uid, null))
    ) {
      return { unchanged: true };
    }
    const { ical, email } = recurrenceId
      ? setInviteReply(event.ical, plan.myEmails, partstat, recurrenceId)
      : setReply(event.ical, plan.myEmails, partstat);
    const etag = await this.versionOf(event, creds);
    const note = await this.noteUntold(userId, event.uid, recurrenceId);
    await this.#rt.client.putEvent(event.href, ical, creds, { etag });
    await this.storeFromServer(event.calendar_id, event.user_id, event.href, ical, creds);
    const mailed = await this.mailAfterWrite(
      userId,
      { ...plan, organizer: plan.organizer || { email, name: null } },
      [
        {
          from: email,
          to: [organizer],
          method: 'REPLY',
          ics: recurrenceId ? replyMessage(ical, email, recurrenceId) : ical,
          kind: partstat.toLowerCase() as MailKind,
          only: [email],
        },
      ],
      opts,
    );
    // Left to us and gone to nobody: the organizer's address was refused, or set aside.
    if (plan.mode === 'mail' && !mailed.invitesSent) {
      return { inviteError: 'The organizer address was refused', ...mailed };
    }
    await this.noteTold(userId, event.uid, recurrenceId, note);
    return mailed;
  }

  // The answers whose organizer may not have been told (`calendar_untold_replies`), noted before the write. One row per
  // event; `answers` holds the token of the answer noted for each occurrence, '' for the series.

  /** Whether the answer the event holds may be unknown to its organizer. For the series, any occurrence counts. */
  async untold(userId: string, uid: string | null, recurrenceId: string | null): Promise<boolean> {
    const { rows } = await sql`
      SELECT 1 FROM calendar_untold_replies
       WHERE user_id = ${userId}::uuid AND uid = ${uid}
         AND (${recurrenceId}::text IS NULL OR answers ?| ARRAY['', ${recurrenceId}::text])`.execute(
      this.#deps.db,
    );
    return rows.length > 0;
  }

  /** Notes an answer, and gives its token. One to the series says every occurrence again: it takes over their notes. */
  async noteUntold(userId: string, uid: string | null, recurrenceId: string | null): Promise<string> {
    const token = randomUUID();
    if (!uid) return token;
    const answers = JSON.stringify({ [recurrenceId ?? '']: token });
    await sql`
      INSERT INTO calendar_untold_replies AS n (user_id, uid, answers)
      VALUES (${userId}::uuid, ${uid}, ${answers}::jsonb)
      ON CONFLICT (user_id, uid) DO UPDATE
        SET at = now(),
            answers = CASE WHEN ${recurrenceId}::text IS NULL THEN EXCLUDED.answers
                           ELSE n.answers || EXCLUDED.answers END`.execute(this.#deps.db);
    await sql`
      DELETE FROM calendar_untold_replies
       WHERE user_id = ${userId}::uuid AND at < now() - interval '30 days'`.execute(this.#deps.db);
    return token;
  }

  /** Strikes off the note of this very answer: one given since keeps its own. */
  async noteTold(
    userId: string,
    uid: string | null,
    recurrenceId: string | null,
    token: string,
  ): Promise<void> {
    if (!uid) return;
    const key = recurrenceId ?? '';
    const mine = sql`user_id = ${userId}::uuid AND uid = ${uid} AND answers ->> ${key}::text = ${token}`;
    await this.#deps.db.transaction().execute(async (trx) => {
      await sql`UPDATE calendar_untold_replies SET answers = answers - ${key}::text WHERE ${mine}`.execute(
        trx,
      );
      await sql`
        DELETE FROM calendar_untold_replies
         WHERE user_id = ${userId}::uuid AND uid = ${uid} AND answers = '{}'::jsonb`.execute(trx);
    });
  }

  /** Loads an event of the user by id (null for a malformed or foreign id). */
  event(userId: string, eventId: string): Promise<EventForWrite | null> {
    return loadEvent(this.#deps.db, userId, eventId);
  }
}
