// Invitations received by mail (iMIP): recording where sync found one, and reading the object
// from IMAP when the pending list needs it. Like a reaction, an invitation is only a reading of a
// message that stays where it is: nothing here moves, flags or deletes mail.
//
// Ported from the old backend's services/mailInvites.js. Changes: Kysely
// instead of raw SQL, the retry and in-flight state belongs to a MailInvites instance, and the IMAP
// read goes through InvitePartReader, declared here until MailEngine (contract, issue #3) has a
// method for it, instead of the old engine's fetchMultipleAttachments.

import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { MailInviteRow } from './calendarInbox.ts';
import { itipObjects, resourceInfo } from './icalEvents.ts';
import type { InvitePart } from './inviteParts.ts';

/** A message as MailEngine names it (same shape as `MessageRef` in packages/contract). */
export type InviteMessageRef = {
  accountId: string;
  folder: string;
  uid: number;
  /** The folder's UIDVALIDITY as last synced: with it, a message without a Message-ID can still be read. */
  uidValidity?: number;
  messageId: string | null;
};

/**
 * What the calendar needs from the mail engine: the decoded bytes (transfer encoding undone, charset
 * not) of a few body parts of one message, by IMAP part number. An empty map means nothing could be
 * read (message gone, server failing): unknown, not invalid. Proposed for MailEngine, issue #3.
 */
export interface InvitePartReader {
  fetchParts(
    ref: InviteMessageRef,
    parts: { part: string; encoding: string }[],
  ): Promise<Map<string, Uint8Array>>;
}

export type InviteDescription = {
  method: string | null;
  uid: string;
  sequence: number;
  rangeEnd: Date | null;
};

/** Invitations older than this are not read: a meeting mailed months ago is over or answered. */
export const INVITE_LOOKBACK_DAYS = 120;
/** A fetch that failed is not tried again for this long, so a polling tab does not hammer IMAP. */
export const RETRY_AFTER_MS = 10 * 60 * 1000;
/**
 * Whether the folder `f` of the message `m` is the junk of the account `a`: chosen in its settings, by its role, or by
 * its name (the rule of apps/api mail/store.ts, `SPAM_RULE`).
 */
export const JUNK_FOLDER = sql<boolean>`coalesce(m.folder = a.folder_mappings->>'spam' OR f.special_use = '\\Junk'
  OR lower(f.name) ~ '(spam|junk|bulk|indesiderata|spamverdacht|courrier ind|posta indesiderata)', false)`;
/** Failed fetches remembered at most (a message id and a time each); the oldest goes first. */
export const FAILED_FETCHES_MAX = 10_000;

const validParts = (parts: unknown): parts is InvitePart[] =>
  Array.isArray(parts) &&
  parts.length > 0 &&
  parts.length <= 2 &&
  parts.every((p) => p && typeof p.part === 'string' && /^\d+(\.\d+)*$/.test(p.part));

function decodeText(buffer: Uint8Array, charset: string | undefined): string {
  try {
    return new TextDecoder(charset || 'utf-8').decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

/**
 * What a stored object is: the columns the pending list filters on, or null when the text holds
 * no event. METHOD comes from the object, else from the part's Content-Type parameter.
 */
export function describeInvite(
  ical: string | null | undefined,
  partMethod: string | null = null,
): InviteDescription | null {
  if (!ical || !/BEGIN:VCALENDAR/i.test(ical)) return null;
  try {
    const { method, events } = itipObjects(ical);
    const first = events.find((e) => e.uid);
    if (!first?.uid) return null;
    const info = resourceInfo(ical);
    return {
      method: method || partMethod || null,
      uid: first.uid,
      sequence: Math.max(...events.map((e) => e.sequence)),
      rangeEnd: info?.rangeEnd ?? null,
    };
  } catch {
    return null;
  }
}

type PendingRow = {
  message_id: string;
  parts: unknown;
  uid: string;
  folder: string;
  account_id: string;
  rfc_message_id: string | null;
  uid_validity: string | number | null;
};

export type MailInvitesDeps = {
  db: Database;
  reader?: InvitePartReader | null;
  log?: { warn(obj: object, msg: string): void };
};

export class MailInvites {
  readonly #deps: MailInvitesDeps;
  readonly #failedAt = new Map<string, number>();
  readonly #inFlight = new Map<string, Promise<void>>();

  constructor(deps: MailInvitesDeps) {
    this.#deps = deps;
  }

  /**
   * Called by mail sync after a message row is written, and when a body is opened. Only fills a row
   * that has none, so an object already read is never reset by the next sync of the same uid.
   */
  async recordInviteParts(
    accountId: string,
    folder: string,
    uid: number,
    parts: InvitePart[] | null,
  ): Promise<void> {
    if (!parts?.length) return;
    const { db } = this.#deps;
    await db
      .insertInto('mail_invites')
      .columns(['message_id', 'account_id', 'parts'])
      .expression(
        db
          .selectFrom('messages')
          .select(['id', 'account_id', sql<string>`${JSON.stringify(parts)}::jsonb`.as('parts')])
          .where('account_id', '=', accountId)
          .where('folder', '=', folder)
          .where('uid', '=', String(uid)),
      )
      .onConflict((oc) => oc.column('message_id').doNothing())
      .execute();
  }

  async #fetchIcs(row: PendingRow): Promise<{ text: string; info: InviteDescription } | '' | undefined> {
    const { reader } = this.#deps;
    if (!reader || !validParts(row.parts)) return '';
    const parts = row.parts;
    const buffers = await reader.fetchParts(
      {
        accountId: row.account_id,
        folder: row.folder,
        uid: Number(row.uid),
        ...(row.uid_validity == null ? {} : { uidValidity: Number(row.uid_validity) }),
        messageId: row.rfc_message_id,
      },
      parts.map((p) => ({ part: p.part, encoding: p.encoding })),
    );
    // Nothing came back: the message may be gone or the server failing. Unknown, not invalid.
    if (!buffers?.size) return undefined;
    for (const p of parts) {
      const buf = buffers.get(p.part);
      if (!buf) continue;
      const text = decodeText(buf, p.charset).replace(/\0/g, '');
      const info = describeInvite(text, p.method);
      if (info) return { text, info };
    }
    return '';
  }

  /**
   * Remembers a failed fetch. Failures older than RETRY_AFTER_MS are dropped as new ones arrive and at
   * most FAILED_FETCHES_MAX are kept: a message that is gone for good is not held for the process life.
   */
  #noteFailed(key: string): void {
    const t = Date.now();
    this.#failedAt.delete(key);
    for (const [k, at] of this.#failedAt) {
      if (t - at < RETRY_AFTER_MS) break;
      this.#failedAt.delete(k);
    }
    this.#failedAt.set(key, t);
    if (this.#failedAt.size > FAILED_FETCHES_MAX)
      this.#failedAt.delete(this.#failedAt.keys().next().value as string);
  }

  /** Failed fetches remembered now (tests). */
  get failuresHeld(): number {
    return this.#failedAt.size;
  }

  async #readOne(row: PendingRow, now: number): Promise<void> {
    const key = row.message_id;
    if (now - (this.#failedAt.get(key) ?? 0) < RETRY_AFTER_MS) return;
    const running = this.#inFlight.get(key);
    if (running) {
      await running;
      return;
    }
    const work = (async () => {
      try {
        const got = await this.#fetchIcs(row);
        if (got === undefined) {
          this.#noteFailed(key);
          return;
        }
        this.#failedAt.delete(key);
        await this.#deps.db
          .updateTable('mail_invites')
          .set(
            got
              ? {
                  ical: got.text,
                  method: got.info.method,
                  uid: got.info.uid,
                  sequence: got.info.sequence,
                  range_end: got.info.rangeEnd,
                  read_at: sql`now()`,
                }
              : { ical: '', method: null, uid: null, sequence: null, range_end: null, read_at: sql`now()` },
          )
          .where('message_id', '=', key)
          .where('ical', 'is', null)
          .execute();
      } catch (err) {
        this.#noteFailed(key);
        this.#deps.log?.warn({ messageId: key, err }, 'calendar: invitation part fetch failed');
      } finally {
        this.#inFlight.delete(key);
      }
    })();
    this.#inFlight.set(key, work);
    await work;
  }

  /**
   * Reads the objects of the user's newest unread invitation rows, at most `max` per call and for
   * at most `timeoutMs`: what is not read by then is read on a later call.
   */
  async readPendingObjects(
    userId: string,
    { timeoutMs = 4000, max = 15, now = Date.now() }: { timeoutMs?: number; max?: number; now?: number } = {},
  ): Promise<void> {
    if (!this.#deps.reader) return;
    const rows = await this.#deps.db
      .selectFrom('mail_invites as i')
      .innerJoin('messages as m', 'm.id', 'i.message_id')
      .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
      .select([
        'i.message_id',
        'i.parts',
        'm.uid',
        'm.folder',
        'm.account_id',
        'm.message_id as rfc_message_id',
      ])
      .select(
        sql<string | null>`(SELECT f.uid_validity FROM folders f
          WHERE f.account_id = m.account_id AND f.path = m.folder)`.as('uid_validity'),
      )
      .where('a.user_id', '=', userId)
      .where('a.enabled', '=', true)
      .where('i.ical', 'is', null)
      .where('m.is_deleted', '=', false)
      .where(sql<boolean>`m.date > now() - make_interval(days => ${INVITE_LOOKBACK_DAYS})`)
      .orderBy('m.date', 'desc')
      .limit(max)
      .execute();
    if (!rows.length) return;
    const work = (async () => {
      for (const row of rows) await this.#readOne(row as PendingRow, now);
    })();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      work,
      new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs))),
    ]).finally(() => clearTimeout(timer));
  }

  /** The user's read invitation objects that may still matter: not deleted, recent (`named` at any age), not over. */
  async invitationMail(userId: string, named: string | null = null): Promise<MailInviteRow[]> {
    const rows = await this.#deps.db
      .selectFrom('mail_invites as i')
      .innerJoin('messages as m', 'm.id', 'i.message_id')
      .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
      .leftJoin('folders as f', (join) =>
        join.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
      )
      .select([
        'i.message_id',
        'i.ical',
        'i.method',
        'i.uid',
        'i.sequence',
        'm.account_id',
        'm.folder',
        'm.date',
        'm.subject',
        'm.from_email',
        'm.sender_verified',
        'm.sender_failed',
        'a.email_address as account_email',
        'a.name as account_name',
        'f.special_use',
      ])
      .select(JUNK_FOLDER.as('junk'))
      .where('a.user_id', '=', userId)
      .where('a.enabled', '=', true)
      .where('m.is_deleted', '=', false)
      .where('i.ical', '<>', '')
      .where('i.uid', 'is not', null)
      .where(
        sql<boolean>`(m.date > now() - make_interval(days => ${INVITE_LOOKBACK_DAYS}) OR m.id = ${named}::uuid)`,
      )
      .where((eb) => eb.or([eb('i.range_end', 'is', null), eb('i.range_end', '>', sql<Date>`now()`)]))
      .execute();
    return rows.map((r) => ({ ...r, ical: r.ical ?? '' }));
  }
}
