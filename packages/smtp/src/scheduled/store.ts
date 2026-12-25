import { randomUUID } from 'node:crypto';
import type { DB } from '@plimail/core';
import { type Kysely, sql } from 'kysely';
import type { SendContent } from '../content.ts';
import {
  aad,
  assemble,
  type ChunkRow,
  chunkRows,
  open,
  type RowKey,
  type ScheduledPayload,
  type ScheduledSummary,
  type StoredAttachment,
  seal,
} from './sealed.ts';

// Storage of scheduled messages on the current schema (`scheduled_messages`,
// `scheduled_message_attachments`), for the routes of apps/api and for the sender.

export const LIMITS = {
  pending: 100,
  storedBytes: 250 * 1024 * 1024,
  payloadBytes: 10 * 1024 * 1024,
  attachmentBytes: 26_214_400,
  minAheadMs: 60_000,
  maxAheadMs: 366 * 24 * 60 * 60_000,
  createsPerMinute: 30,
} as const;

/** The database or a transaction. */
type Db = Kysely<DB>;

export type NewScheduled = {
  id?: string;
  userId: string;
  accountId: string;
  clientKey: string;
  sendAt: Date;
  timeZone: string | null;
  payload: ScheduledPayload;
  summary: ScheduledSummary;
  attachments: StoredAttachment[];
  /** What it said, to tell a retry of its `clientKey` from a corrected message. */
  content?: SendContent | null;
};

/**
 * Stores a message (inside the caller's transaction). The same `clientKey` again returns the first
 * row and stores nothing. Limits are the caller's to check (see `userUsage`, under a lock on the user).
 */
export async function storeScheduled(
  db: Db,
  key: string,
  m: NewScheduled,
): Promise<{ id: string; created: boolean }> {
  const id = m.id ?? randomUUID();
  const row: RowKey = { id, user_id: m.userId, version: 1 };
  const payloadJson = Buffer.from(JSON.stringify(m.payload), 'utf8');
  const inserted = await db
    .insertInto('scheduled_messages')
    .values({
      id,
      user_id: m.userId,
      account_id: m.accountId,
      client_key: m.clientKey,
      content: m.content ? JSON.stringify(m.content) : null,
      send_at: m.sendAt,
      due_at: m.sendAt,
      time_zone: m.timeZone,
      summary_enc: seal(m.summary, key, aad.summary(row)),
      payload_enc: seal(m.payload, key, aad.payload(row)),
      payload_bytes: payloadJson.length,
      attachment_bytes: String(m.attachments.reduce((n, a) => n + a.content.length, 0)),
    })
    .onConflict((oc) => oc.columns(['user_id', 'client_key']).doNothing())
    .returning('id')
    .executeTakeFirst();
  if (!inserted) {
    const existing = await db
      .selectFrom('scheduled_messages')
      .select('id')
      .where('user_id', '=', m.userId)
      .where('client_key', '=', m.clientKey)
      .executeTakeFirstOrThrow();
    return { id: existing.id, created: false };
  }
  await insertChunks(db, id, chunkRows(id, 1, m.attachments, key));
  return { id, created: true };
}

async function insertChunks(db: Db, id: string, rows: ChunkRow[]): Promise<void> {
  for (const r of rows) {
    await db
      .insertInto('scheduled_message_attachments')
      .values({
        scheduled_id: id,
        attachment_index: r.attachment_index,
        chunk_index: r.chunk_index,
        meta_enc: r.meta_enc,
        data_enc: r.data_enc,
      })
      .execute();
  }
}

/**
 * Replaces the content under the next version (inside the caller's transaction): payload, summary and
 * every attachment are encrypted again, so nothing of an earlier version can be put back. Resolves it.
 */
export async function replaceContent(
  db: Db,
  key: string,
  row: RowKey,
  content: { payload: ScheduledPayload; summary: ScheduledSummary; attachments: StoredAttachment[] },
): Promise<number> {
  const next: RowKey = { ...row, version: row.version + 1 };
  const payloadJson = Buffer.from(JSON.stringify(content.payload), 'utf8');
  await db
    .updateTable('scheduled_messages')
    .set({
      version: next.version,
      payload_enc: seal(content.payload, key, aad.payload(next)),
      summary_enc: seal(content.summary, key, aad.summary(next)),
      payload_bytes: payloadJson.length,
      attachment_bytes: String(content.attachments.reduce((n, a) => n + a.content.length, 0)),
      updated_at: sql<Date>`now()`,
    })
    .where('id', '=', row.id)
    .execute();
  await db.deleteFrom('scheduled_message_attachments').where('scheduled_id', '=', row.id).execute();
  await insertChunks(db, row.id, chunkRows(row.id, next.version, content.attachments, key));
  return next.version;
}

/** The attachments of a row, decrypted (all, or only index `only`). Throws DecryptFailed. */
export async function readAttachments(db: Db, key: string, row: RowKey, only?: number) {
  let q = db
    .selectFrom('scheduled_message_attachments')
    .select(['attachment_index', 'chunk_index', 'meta_enc', 'data_enc'])
    .where('scheduled_id', '=', row.id);
  if (only !== undefined) q = q.where('attachment_index', '=', only);
  const rows = await q.orderBy('attachment_index').orderBy('chunk_index').execute();
  return assemble(row, rows, key, only ?? 0);
}

/** The stored meta of each attachment, without decrypting the data. */
export async function attachmentMetas(db: Db, key: string, row: RowKey) {
  const rows = await db
    .selectFrom('scheduled_message_attachments')
    .select(['attachment_index', 'meta_enc'])
    .where('scheduled_id', '=', row.id)
    .where('chunk_index', '=', 0)
    .orderBy('attachment_index')
    .execute();
  return rows.map((r) => {
    const meta = open<{ filename: string; contentType: string; size: number; kind: string }>(
      r.meta_enc,
      key,
      aad.meta(row.id, r.attachment_index, row.version),
    );
    return meta
      ? {
          index: r.attachment_index,
          filename: meta.filename,
          contentType: meta.contentType,
          size: meta.size,
          kind: meta.kind,
        }
      : null;
  });
}

/**
 * What a user has stored, for the limits: pending messages, stored bytes, and creates in the last minute
 * (the create rate limit lives in Postgres, read from `created_at`: no Redis, and it holds across
 * restarts). Call it after `SELECT ... FOR UPDATE` on the user's row so two creates cannot both pass.
 */
export async function userUsage(
  db: Db,
  userId: string,
): Promise<{ pending: number; storedBytes: number; createdLastMinute: number }> {
  const r = await db
    .selectFrom('scheduled_messages')
    .select([
      sql<string>`count(*) filter (where status in ('scheduled','editing','sending','paused','failed','uncertain'))`.as(
        'pending',
      ),
      sql<string>`coalesce(sum(payload_bytes + attachment_bytes) filter (where status <> 'sent'), 0)`.as(
        'stored',
      ),
      sql<string>`count(*) filter (where created_at > now() - interval '1 minute')`.as('recent'),
    ])
    .where('user_id', '=', userId)
    .executeTakeFirstOrThrow();
  return { pending: Number(r.pending), storedBytes: Number(r.stored), createdLastMinute: Number(r.recent) };
}

/** Takes the lock on the user's row that the limit checks run under (inside a transaction). */
export async function lockUser(db: Db, userId: string): Promise<void> {
  await db.selectFrom('users').select('id').where('id', '=', userId).forUpdate().execute();
}
