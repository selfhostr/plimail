// Attachments uploaded once (`mailSend.uploadAttachment`) and named by id in drafts and sends. Kept in Postgres,
// owner only, until 24 hours after the last time a draft or send used them: an autosave then carries an id,
// not the file again.

import type { Database } from '@plimail/core';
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

export type StoredUpload = {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  expiresAt: string;
};

const view = (r: { id: string; filename: string; content_type: string; size: number; expires_at: Date }) => ({
  id: r.id,
  filename: r.filename,
  contentType: r.content_type,
  size: r.size,
  expiresAt: new Date(r.expires_at).toISOString(),
});

/** Stores a file; `full` when the user already keeps too much. Also sweeps what expired. */
export async function storeUpload(
  db: Database,
  userId: string,
  file: { filename: string; contentType: string; data: Buffer },
  now: Date,
): Promise<StoredUpload | 'full'> {
  await tables(db).deleteFrom('mail_attachment_uploads').where('expires_at', '<', now).execute();
  // The user's row is locked while the total is read and the file added: uploads in parallel wait their turn
  // instead of all passing the same check.
  return db.transaction().execute(async (trx) => {
    await trx.selectFrom('users').select('id').where('id', '=', userId).forUpdate().execute();
    const t = tables(trx);
    const live = await t
      .selectFrom('mail_attachment_uploads')
      .select(sql<string>`COALESCE(SUM(size), 0)`.as('bytes'))
      .where('user_id', '=', userId)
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

export async function deleteUpload(db: Database, userId: string, id: string): Promise<boolean> {
  const gone = await tables(db)
    .deleteFrom('mail_attachment_uploads')
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .returning('id')
    .executeTakeFirst();
  return Boolean(gone);
}

export class UploadsError extends Error {
  readonly status: 400 | 404;
  constructor(status: 400 | 404, message: string) {
    super(message);
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Turns `body.uploadedAttachments` into entries of `body.attachments`, as the composer's own base64 files, so
 * the send, the scheduled send and the draft check and attach them the way they do every other file. A file
 * that is not the user's, or expired, is `Attachment not found`; the sizes count in the 25 MB before any file
 * is read. Using a file keeps it for another 24 hours. Returns how many were added.
 */
export async function expandUploads(
  db: Database,
  userId: string,
  body: Record<string, unknown>,
  shape: 'content' | 'contentBase64',
  now: Date,
): Promise<number> {
  const asked = body.uploadedAttachments;
  if (asked === undefined) return 0;
  delete body.uploadedAttachments;
  if (!Array.isArray(asked)) throw new UploadsError(400, 'uploadedAttachments must be an array');
  if (asked.length > 100) throw new UploadsError(400, 'Too many attachments (max 100)');
  if (asked.some((id) => typeof id !== 'string' || !UUID.test(id))) {
    throw new UploadsError(404, 'Attachment not found');
  }
  const ids = [...new Set(asked as string[])];
  if (!ids.length) return 0;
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
  return added.length;
}
