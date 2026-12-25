// Attachments uploaded once (`mailSend.uploadAttachment`) and named by id in drafts and sends. Kept in Postgres,
// owner only: an autosave then carries an id, not the file again. They go when the message that carries them is sent,
// when the composer deletes them, and at the latest 24 hours after the last time a draft or send used them. Never with a
// draft that is replaced or deleted: another composer, or a send that is undone, may still name them. The assistant keeps its files here too (ai/files.ts), under ids no
// message names; chat files and signature images have their own tables.

import type { Database, Logger } from '@plimail/core';
import { MAX_ATTACHMENT_BYTES } from '@plimail/smtp';
import { type ColumnType, type Generated, sql } from 'kysely';

type UploadsTable = {
  id: Generated<string>;
  user_id: string;
  filename: string;
  content_type: string;
  size: number;
  data: Buffer;
  created_at: Generated<Date>;
  expires_at: ColumnType<Date, Date, Date>;
};
const tables = (db: Database) => db.withTables<{ mail_attachment_uploads: UploadsTable }>();

export const UPLOAD_TTL_MS = 24 * 3_600_000;
/** What one user may keep at once: stops a loop of uploads from filling the database. */
export const MAX_LIVE_BYTES = 4 * MAX_ATTACHMENT_BYTES;
export const MAX_UPLOAD_BYTES = MAX_ATTACHMENT_BYTES;
export const UPLOADS_PER_MINUTE = 60;
/** The 413 of a user at MAX_LIVE_BYTES. */
export const UPLOADS_FULL =
  'Your files waiting to be sent, with those given to the assistant, take up 100 MB. Room comes back when their message is sent, when you remove a file, and at the latest 24 hours after a file was last used.';

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const BAD_NAME = /[/\\\x00-\x1f\x7f]/;
const MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i;

/** The name from `X-Filename` (`encodeURIComponent`), or null when it is missing, too long or unsafe. */
export function uploadName(header: string | undefined): string | null {
  if (!header) return null;
  let name: string;
  try {
    name = decodeURIComponent(header);
  } catch {
    return null;
  }
  return name.trim() && name.length <= 200 && !BAD_NAME.test(name) ? name : null;
}

/** The file's type as the sender declared it; anything that is not a plain `type/subtype` becomes octet-stream. */
export const uploadType = (header: string | undefined): string => {
  const type = (header ?? '').split(';')[0]?.trim() ?? '';
  return MIME_RE.test(type) ? type.toLowerCase() : 'application/octet-stream';
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type StoredUpload = {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  expiresAt: string;
  /** `expandInlineUploads` takes it. */
  inline?: true;
};

/** The types a picture of the text may have, as the composer pastes them. */
const PICTURE = /^image\/(?:png|jpeg|gif|webp)$/;

const view = (r: { id: string; filename: string; content_type: string; size: number; expires_at: Date }) => ({
  id: r.id,
  filename: r.filename,
  contentType: r.content_type,
  size: r.size,
  expiresAt: new Date(r.expires_at).toISOString(),
  ...(PICTURE.test(r.content_type) ? { inline: true as const } : {}),
});

/** Namespace of the per-user advisory lock that makes the quota check and the insert one step. */
const UPLOAD_QUOTA_LOCK = 7936354;

/**
 * Stores a file; `full` when the user already keeps too much. The sum of the user's live files and the insert
 * run in one transaction under a per-user advisory lock: two uploads at once cannot both see room for one file
 * and together go over MAX_LIVE_BYTES. Expired files do not count, whether or not they were purged yet.
 */
export async function storeUpload(
  db: Database,
  userId: string,
  file: { filename: string; contentType: string; data: Buffer },
  now: Date,
): Promise<StoredUpload | 'full'> {
  await purgeExpiredUploads(db, now);
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${UPLOAD_QUOTA_LOCK}, hashtext(${userId}))`.execute(trx);
    const t = trx.withTables<{ mail_attachment_uploads: UploadsTable }>();
    const live = await t
      .selectFrom('mail_attachment_uploads')
      .select(sql<string>`COALESCE(SUM(size), 0)`.as('bytes'))
      .where('user_id', '=', userId)
      .where('expires_at', '>', now)
      .executeTakeFirst();
    if (Number(live?.bytes ?? 0) + file.data.length > MAX_LIVE_BYTES) return 'full' as const;
    const row = await t
      .insertInto('mail_attachment_uploads')
      .values({
        user_id: userId,
        filename: file.filename,
        content_type: file.contentType,
        size: file.data.length,
        data: file.data,
        expires_at: new Date(now.getTime() + UPLOAD_TTL_MS),
      })
      .returning(['id', 'filename', 'content_type', 'size', 'expires_at'])
      .executeTakeFirstOrThrow();
    return view(row);
  });
}

/** Deletes every expired upload, of every user; returns how many. */
export async function purgeExpiredUploads(db: Database, now: Date): Promise<number> {
  const res = await tables(db)
    .deleteFrom('mail_attachment_uploads')
    .where('expires_at', '<', now)
    .executeTakeFirst();
  return Number(res.numDeletedRows ?? 0);
}

/** Every hour: an expired upload does not wait for its owner's next upload to leave the database. */
export const UPLOAD_PURGE_MS = 60 * 60 * 1000;

export type UploadPurge = {
  stop(): void;
  /** Resolves when the most recently started run has finished (never rejects). */
  settled(): Promise<void>;
};

/** The timer functions the purge uses; tests inject their own. */
export type PurgeClock = {
  setInterval(fn: () => void, ms: number): { unref(): unknown };
  clearInterval(timer: { unref(): unknown }): void;
  now(): Date;
};

const realClock: PurgeClock = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (timer) => clearInterval(timer as NodeJS.Timeout),
  now: () => new Date(),
};

/** Purges once at boot, then every UPLOAD_PURGE_MS. A failed run is logged and the next one tries again. */
export function startUploadPurge(
  db: Database,
  log: Logger,
  intervalMs: number = UPLOAD_PURGE_MS,
  clock: PurgeClock = realClock,
): UploadPurge {
  let last: Promise<void> = Promise.resolve();
  const run = () => {
    last = purgeExpiredUploads(db, clock.now()).then(
      (n) => {
        if (n) log.info({ deleted: n }, 'expired attachment uploads were deleted');
      },
      (err) => log.error({ err }, 'expired attachment uploads not purged'),
    );
  };
  run();
  const timer = clock.setInterval(run, intervalMs);
  timer.unref();
  return { stop: () => clock.clearInterval(timer), settled: () => last };
}

export async function deleteUpload(db: Database, userId: string, id: string): Promise<boolean> {
  const gone = await tables(db)
    .deleteFrom('mail_attachment_uploads')
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .returning('id')
    .executeTakeFirst();
  return Boolean(gone);
}

/** Several at once, of this user only. */
export async function deleteUploads(db: Database, userId: string, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  await tables(db)
    .deleteFrom('mail_attachment_uploads')
    .where('id', 'in', [...ids])
    .where('user_id', '=', userId)
    .execute();
}

/**
 * Deletes the uploads of a message that has left. One that a save or a send is reading at
 * this moment is left alone: it is still in use, and expires by itself.
 */
export async function freeUploads(db: Database, userId: string, ids: readonly string[]): Promise<void> {
  const known = ids.filter((id) => UUID.test(id));
  if (!known.length) return;
  const t = tables(db);
  await t
    .deleteFrom('mail_attachment_uploads')
    .where('id', 'in', (eb) =>
      eb
        .selectFrom('mail_attachment_uploads')
        .select('id')
        .where('id', 'in', known)
        .where('user_id', '=', userId)
        .forUpdate()
        .skipLocked(),
    )
    .execute();
}

/**
 * One live file of the user, kept for another 24 hours; its bytes only when asked. Undefined when it is not theirs
 * or has expired.
 */
export async function useUpload(
  db: Database,
  userId: string,
  id: string,
  now: Date,
  withData: boolean,
): Promise<{ filename: string; contentType: string; size: number; data?: Buffer } | undefined> {
  if (!UUID.test(id)) return undefined;
  const row = await tables(db)
    .updateTable('mail_attachment_uploads')
    .set({ expires_at: new Date(now.getTime() + UPLOAD_TTL_MS) })
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .where('expires_at', '>', now)
    .returning(['filename', 'content_type', 'size'])
    .$if(withData, (q) => q.returning('data'))
    .executeTakeFirst();
  return (
    row && {
      filename: row.filename,
      contentType: row.content_type,
      size: row.size,
      ...(row.data ? { data: row.data } : {}),
    }
  );
}

export class UploadsError extends Error {
  readonly status: 400 | 404;
  constructor(status: 400 | 404, message: string) {
    super(message);
    this.status = status;
  }
}

/** The ids `body.uploadedAttachments` names, once each. */
export const uploadIds = (body: Record<string, unknown>): string[] =>
  Array.isArray(body.uploadedAttachments)
    ? [...new Set(body.uploadedAttachments.map((id) => String(id).toLowerCase()))]
    : [];

/**
 * Turns `body.uploadedAttachments` into entries of `body.attachments`, as the composer's own base64 files, so
 * the send, the scheduled send and the draft check and attach them the way they do every other file. A file
 * that is not the user's, or expired, is `Attachment not found`; the sizes count in the 25 MB before any file
 * is read. Using a file keeps it for another 24 hours. Returns the ids it named. `reserve` hears the bytes of
 * the files about to be read, and refuses them by throwing.
 */
export async function expandUploads(
  db: Database,
  userId: string,
  body: Record<string, unknown>,
  shape: 'content' | 'contentBase64',
  now: Date,
  reserve?: (bytes: number) => void,
): Promise<string[]> {
  const asked = body.uploadedAttachments;
  if (asked === undefined) return [];
  delete body.uploadedAttachments;
  if (!Array.isArray(asked)) throw new UploadsError(400, 'uploadedAttachments must be an array');
  if (asked.length > 100) throw new UploadsError(400, 'Too many attachments (max 100)');
  if (asked.some((id) => typeof id !== 'string' || !UUID.test(id))) {
    throw new UploadsError(404, 'Attachment not found');
  }
  const ids = uploadIds({ uploadedAttachments: asked });
  if (!ids.length) return [];
  const t = tables(db);
  const sizes = await t
    .selectFrom('mail_attachment_uploads')
    .select(['id', 'size'])
    .where('id', 'in', ids)
    .where('user_id', '=', userId)
    .where('expires_at', '>', now)
    .execute();
  if (sizes.length !== ids.length) throw new UploadsError(404, 'Attachment not found');
  const inline = Array.isArray(body.attachments)
    ? (body.attachments as { content?: unknown; contentBase64?: unknown }[])
    : [];
  const already = inline.reduce((n, a) => {
    const text =
      typeof a?.content === 'string'
        ? a.content
        : typeof a?.contentBase64 === 'string'
          ? a.contentBase64
          : '';
    return n + Math.ceil(text.length * 0.75);
  }, 0);
  if (already + sizes.reduce((n, r) => n + r.size, 0) > MAX_ATTACHMENT_BYTES) {
    throw new UploadsError(400, 'Total attachment size exceeds 25 MB');
  }
  reserve?.(sizes.reduce((n, r) => n + r.size, 0));
  const rows = await t
    .updateTable('mail_attachment_uploads')
    .set({ expires_at: new Date(now.getTime() + UPLOAD_TTL_MS) })
    .where('id', 'in', ids)
    .where('user_id', '=', userId)
    .returning(['id', 'filename', 'content_type', 'data'])
    .execute();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const added = ids.map((id) => {
    const r = byId.get(id);
    if (!r) throw new UploadsError(404, 'Attachment not found');
    const data = Buffer.from(r.data).toString('base64');
    return shape === 'content'
      ? { filename: r.filename, content: data, contentType: r.content_type }
      : { filename: r.filename, contentBase64: data, contentType: r.content_type };
  });
  body.attachments = [...(Array.isArray(body.attachments) ? body.attachments : []), ...added];
  return ids;
}

const INLINE_REF = /src="upload:([0-9a-f-]{36})"/g;

/**
 * Puts the pictures of `body.inlineUploads` back in the text, where it says `src="upload:<id>"`: the draft is then
 * built as from the `data:` images the composer would have sent. One that is not the user's, not a picture or expired
 * is `Attachment not found`. The same picture shown several times counts each time.
 */
export async function expandInlineUploads(
  db: Database,
  userId: string,
  body: Record<string, unknown>,
  now: Date,
): Promise<void> {
  const asked = body.inlineUploads;
  if (asked === undefined) return;
  delete body.inlineUploads;
  if (!Array.isArray(asked)) throw new UploadsError(400, 'inlineUploads must be an array');
  if (asked.length > 100) throw new UploadsError(400, 'Too many attachments (max 100)');
  if (asked.some((id) => typeof id !== 'string' || !UUID.test(id))) {
    throw new UploadsError(404, 'Attachment not found');
  }
  const ids = [...new Set((asked as string[]).map((id) => id.toLowerCase()))];
  if (!ids.length || typeof body.body !== 'string') return;
  const t = tables(db);
  const known = await t
    .selectFrom('mail_attachment_uploads')
    .select(['id', 'size', 'content_type'])
    .where('id', 'in', ids)
    .where('user_id', '=', userId)
    .where('expires_at', '>', now)
    .execute();
  const sizes = new Map(known.filter((r) => PICTURE.test(r.content_type)).map((r) => [r.id, r.size]));
  if (sizes.size !== ids.length) throw new UploadsError(404, 'Attachment not found');
  let total = 0;
  for (const m of body.body.matchAll(INLINE_REF)) total += sizes.get(m[1] ?? '') ?? 0;
  if (total > MAX_ATTACHMENT_BYTES) throw new UploadsError(400, 'Total attachment size exceeds 25 MB');
  const rows = await t
    .updateTable('mail_attachment_uploads')
    .set({ expires_at: new Date(now.getTime() + UPLOAD_TTL_MS) })
    .where('id', 'in', ids)
    .where('user_id', '=', userId)
    .returning(['id', 'content_type', 'data'])
    .execute();
  if (rows.length !== ids.length) throw new UploadsError(404, 'Attachment not found');
  const data = new Map(
    rows.map((r) => [r.id, `data:${r.content_type};base64,${Buffer.from(r.data).toString('base64')}`]),
  );
  body.body = body.body.replace(INLINE_REF, (all, id: string) => {
    const src = data.get(id);
    return src ? `src="${src}"` : all;
  });
}
