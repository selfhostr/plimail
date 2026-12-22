// Invitations received by mail, API side: what the mail engine reports after it wrote message rows
// (`NewMessagesHook`), the recorder that turns it into `mail_invites` rows, and a catch-up for mail
// the hook never saw (written before it existed, or by a backfill).
//
// Recording only notes WHERE an invitation may be (`mail_invites.parts`); the object itself is read from
// IMAP later, on demand, by `MailInvites.readPendingObjects` (retry, timeout and size budget live there).
// So nothing here fetches a part, and nothing here can break a sync: a failure is logged and dropped.
import {
  type InvitePart,
  MAX_INVITE_PART_BYTES,
  MAX_INVITE_PARTS,
  type MailInvites,
} from '@plimail/calendar';
import type { MailEngine, MessageRef } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { inlineImageChars, parseMessage } from '@plimail/mime';
import { sql } from 'kysely';
import { FOLDER_UID_VALIDITY } from '../mail/store.ts';

/** One `text/calendar` (or `.ics`) part of a stored message, as BODYSTRUCTURE shows it. */
export type CalendarPartInfo = {
  /** IMAP part number, e.g. `1.2`. */
  partId: string;
  /** METHOD from the Content-Type, upper or lower case. */
  method?: string | null;
  charset?: string | null;
  /** Encoded size in bytes, when the structure says. */
  size?: number;
};

export type NewMessagesEvent = {
  accountId: string;
  folder: string;
  messages: Array<{
    /** `messages.id` of the row just written. */
    rowId: string;
    ref: MessageRef;
    calendarParts: CalendarPartInfo[];
  }>;
};

/**
 * What the engine calls after it wrote the rows of a batch of new messages (sync, backfill). Proposed for
 * the engine (issue #49): it must not await it on the sync path longer than needed and must ignore a
 * rejection; the recorder below never rejects.
 */
export type NewMessagesHook = (event: NewMessagesEvent) => Promise<void>;

export type InviteRecorderDeps = {
  mailInvites: Pick<MailInvites, 'recordInviteParts'>;
  log: Pick<Logger, 'warn'>;
};

const PART_ID = /^\d+(\.\d+)*$/;

/** The parts worth recording: a valid part number, not bigger than an invitation, at most two. */
export function selectInviteParts(parts: readonly CalendarPartInfo[]): InvitePart[] {
  const out: InvitePart[] = [];
  for (const p of parts) {
    if (out.length >= MAX_INVITE_PARTS) break;
    if (typeof p.partId !== 'string' || !PART_ID.test(p.partId)) continue;
    if (typeof p.size === 'number' && Number.isFinite(p.size) && p.size > MAX_INVITE_PART_BYTES) continue;
    if (out.some((o) => o.part === p.partId)) continue;
    out.push({
      part: p.partId,
      type: 'text/calendar',
      // The engine hands over decoded bytes (see engineInvitePartReader): the transfer encoding is not used.
      encoding: '7bit',
      charset: (p.charset || 'utf-8').toLowerCase(),
      method: String(p.method || '').toUpperCase() || null,
    });
  }
  return out;
}

/** The hook the engine calls. Idempotent (an existing row is kept) and never rejects. */
export function createInviteRecorder(deps: InviteRecorderDeps): NewMessagesHook {
  return async (event) => {
    for (const m of event.messages ?? []) {
      try {
        const parts = selectInviteParts(m.calendarParts ?? []);
        if (!parts.length) continue;
        // The ref is the final one: the engine hands INBOX invitations over after the rules, read again
        // from the row, so a message a rule filed away is recorded where it now is.
        await deps.mailInvites.recordInviteParts(m.ref.accountId, m.ref.folder, m.ref.uid, parts);
      } catch (err) {
        deps.log.warn(
          { err, accountId: event.accountId, folder: event.folder, rowId: m.rowId },
          'calendar: recording invitation parts failed',
        );
      }
    }
  };
}

// ── Catch-up ──

export type InviteCatchUpDeps = {
  db: Database;
  engine: Pick<MailEngine, 'fetchRaw'>;
  mailInvites: Pick<MailInvites, 'recordInviteParts'>;
  log: Pick<Logger, 'warn' | 'info'>;
};

export type InviteCatchUpOptions = {
  /** Only messages newer than this many days. Default 30. */
  days?: number;
  /** At most this many messages downloaded in one run. Default 100. */
  maxProbes?: number;
  /** Messages whose raw size is not known are skipped past this many bytes. Default 2 MiB. */
  maxRawBytes?: number;
};

export type InviteCatchUpResult = { recorded: number; probed: number; failed: number };

type Candidate = {
  id: string;
  account_id: string;
  folder: string;
  uid: string;
  message_id: string | null;
  /** UIDVALIDITY of the row's folder as last synced (BIGINT as a string), null when unknown. */
  uid_validity: string | number | null;
  attachments: unknown;
  /** Characters of the stored bodies (null when absent). */
  text_len: string | number | null;
  html_len: string | number | null;
};

/**
 * What the database knows of a message's size: its stored attachment sizes plus its stored body text. There is
 * no `messages.size` column; this is a lower bound of the raw size, enough to skip the obvious big ones.
 */
export function knownSize(row: Pick<Candidate, 'attachments' | 'text_len' | 'html_len'>): number {
  const list = Array.isArray(row.attachments) ? row.attachments : [];
  const files = list.reduce<number>((n, a) => {
    const size = (a as { size?: unknown } | null)?.size;
    return n + (typeof size === 'number' && size > 0 ? size : 0);
  }, 0);
  return files + Number(row.text_len ?? 0) + Number(row.html_len ?? 0);
}

const CALENDAR_TYPES = new Set(['text/calendar', 'application/ics']);

/** Calendar parts already listed in a stored `attachments` array (messages whose body was opened). */
function storedCalendarParts(attachments: unknown): CalendarPartInfo[] {
  if (!Array.isArray(attachments)) return [];
  return attachments.flatMap((a): CalendarPartInfo[] => {
    if (!a || typeof a !== 'object') return [];
    const { part, type, size } = a as { part?: unknown; type?: unknown; size?: unknown };
    if (typeof part !== 'string' || typeof type !== 'string') return [];
    if (!CALENDAR_TYPES.has(type.toLowerCase())) return [];
    return [{ partId: part, size: typeof size === 'number' ? size : undefined }];
  });
}

let running = false;

/**
 * Finds recent messages with no `mail_invites` row and records those that carry a calendar part.
 *   1. Free: a stored `attachments` array that lists a calendar part (the body was opened).
 *   2. Otherwise the raw message is read from the engine and parsed (at most `maxProbes` per run); a message
 *      with no calendar part gets a marker row (`ical = ''`, no parts: "read, not an invitation") so the next
 *      run does not download it again. A message the engine could not read gets no marker and is retried.
 * Safe to run again at any time: an existing row is never replaced. One run at a time.
 */
export async function catchUpInvites(
  deps: InviteCatchUpDeps,
  opts: InviteCatchUpOptions = {},
): Promise<InviteCatchUpResult> {
  const result: InviteCatchUpResult = { recorded: 0, probed: 0, failed: 0 };
  if (running) return result;
  running = true;
  try {
    const days = opts.days ?? 30;
    const maxProbes = opts.maxProbes ?? 100;
    const maxRawBytes = opts.maxRawBytes ?? 2 * 1024 * 1024;
    // octet_length, not length: it reads the size from the TOAST pointer, while length() decompresses the whole
    // body to count its characters (a body stored before its images were kept apart reaches several MB).
    const rows = (await deps.db
      .selectFrom('messages as m')
      .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
      .leftJoin('mail_invites as i', 'i.message_id', 'm.id')
      .select(['m.id', 'm.account_id', 'm.folder', 'm.uid', 'm.message_id', 'm.attachments'])
      .select([
        sql<number | null>`octet_length(m.body_text)`.as('text_len'),
        sql<number | null>`octet_length(m.body_html)`.as('html_len'),
        FOLDER_UID_VALIDITY.as('uid_validity'),
      ])
      .where('i.message_id', 'is', null)
      .where('a.enabled', '=', true)
      .where('m.is_deleted', '=', false)
      .where(sql<boolean>`m.date > now() - make_interval(days => ${days})`)
      .orderBy('m.date', 'desc')
      .limit(maxProbes * 5)
      .execute()) as Candidate[];

    for (const row of rows) {
      const known = selectInviteParts(storedCalendarParts(row.attachments));
      if (known.length) {
        await deps.mailInvites.recordInviteParts(row.account_id, row.folder, Number(row.uid), known);
        result.recorded++;
        continue;
      }
      if (knownSize(row) > maxRawBytes) {
        // Too big to read: not fetched at all (a message of tens of MB would be loaded whole).
        await markNotAnInvite(deps.db, row);
        continue;
      }
      if (result.probed >= maxProbes) continue;
      // The images of the body are kept apart: `html_len` does not count them, the raw message does.
      if (knownSize(row) + (await inlineImageChars(deps.db, row.id)) > maxRawBytes) {
        await markNotAnInvite(deps.db, row);
        continue;
      }
      result.probed++;
      const ref: MessageRef = {
        accountId: row.account_id,
        folder: row.folder,
        uid: Number(row.uid),
        // Without it a message that has no Message-ID cannot be told from another one at the same UID: the
        // engine refuses it (`unprovable`) and the catch-up failed on every such message, at every start.
        ...(row.uid_validity == null ? {} : { uidValidity: Number(row.uid_validity) }),
        messageId: row.message_id,
      };
      try {
        const raw = await deps.engine.fetchRaw(ref);
        if (raw.byteLength > maxRawBytes) {
          await markNotAnInvite(deps.db, row);
          continue;
        }
        const parsed = await parseMessage(raw);
        const parts = selectInviteParts(
          parsed.calendars.map((c) => ({
            partId: c.partId,
            method: c.method,
            size: Buffer.byteLength(c.content),
          })),
        );
        if (parts.length) {
          await deps.mailInvites.recordInviteParts(row.account_id, row.folder, Number(row.uid), parts);
          result.recorded++;
        } else {
          await markNotAnInvite(deps.db, row);
        }
      } catch (err) {
        result.failed++;
        deps.log.warn({ err, messageId: row.id }, 'calendar: invitation catch-up could not read a message');
      }
    }
    if (result.recorded || result.failed) deps.log.info(result, 'calendar: invitation catch-up done');
    return result;
  } finally {
    running = false;
  }
}

async function markNotAnInvite(db: Database, row: Candidate): Promise<void> {
  await db
    .insertInto('mail_invites')
    .values({
      message_id: row.id,
      account_id: row.account_id,
      parts: sql`'[]'::jsonb`,
      ical: '',
      read_at: sql`now()`,
    })
    .onConflict((oc) => oc.column('message_id').doNothing())
    .execute();
}
