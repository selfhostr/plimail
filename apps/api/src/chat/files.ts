// Files of the team chat (specs/api/chat.md#files, migration 0077_chat_v2). A file is uploaded to a conversation
// first (`message_id` NULL: only its uploader sees it), then joins a message when it is sent. Every query is
// bounded by the caller's org and conversation, which the route has already checked the caller is a member of.
// The type is read from the first bytes: a PNG, JPEG, GIF or WebP is stored as that type with its size and may be
// shown inline; anything else keeps the declared type and is only ever served as a download.
import { CHAT_FILES_LIMIT_GB_DEFAULT, CHAT_FILES_LIMIT_GB_MAX, type ChatAttachment } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { readSetting } from '../auth/settings.ts';
import { imageSize, sniffImage } from '../send/images.ts';
import { FILE_SLICE_BYTES, type FileSource } from './fileTransfer.ts';
import { insertVoice, sniffAudio, type VoiceMeta, voicesOf } from './voice.ts';

/** An unsent file older than this is gone (invisible at once, deleted by the next upload's sweep). */
export const PENDING_TTL_MS = 24 * 3_600_000;
/** What one user may keep unsent at once, in multiples of the largest file. */
export const PENDING_QUOTA_FILES = 4;
export const UPLOADS_PER_MINUTE = 60;
/** Namespace of the per-user advisory lock that makes the quota check and the insert one step. */
const QUOTA_LOCK = 7_936_355;

const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

type FileRow = {
  id: string;
  conversation_id: string;
  message_id: string | null;
  filename: string;
  content_type: string;
  size: string | number;
  width: number | null;
  height: number | null;
  missing: boolean;
};

/** The code of a download whose bytes were not in the backup this server was restored from. */
export const FILE_MISSING = 'chat_file_missing';

export const attachmentUrl = (conversationId: string, id: string): string =>
  `/api/chat/conversations/${conversationId}/attachments/${id}`;

const view = (r: FileRow): ChatAttachment => ({
  id: r.id,
  filename: r.filename,
  contentType: r.content_type,
  size: Number(r.size),
  width: r.width,
  height: r.height,
  inline: INLINE_TYPES.has(r.content_type) && !r.missing,
  url: attachmentUrl(r.conversation_id, r.id),
  voice: null,
  ...(r.missing && { missing: true as const }),
});

// No file is stored empty: one without a byte came back from a backup made without the files
// (specs/api/admin.md#backup-team-chat). The length is read from the row, not from the file.
const COLUMNS = sql`id, conversation_id, message_id, filename, content_type, size, width, height,
  octet_length(data) = 0 AS missing`;

/** What the bytes are: a sniffed image with its size, or the declared type as a download. */
export function describeFile(
  data: Buffer,
  declared: string,
): { contentType: string; width: number | null; height: number | null } {
  const image = sniffImage(data);
  // A file that only claims to be an image is not one: never shown inline.
  if (!image) {
    return {
      contentType: INLINE_TYPES.has(declared) ? 'application/octet-stream' : declared,
      width: null,
      height: null,
    };
  }
  const size = imageSize(data, image);
  const ok = (n: number | undefined) => (n && n > 0 && n <= 100_000 ? n : null);
  const width = ok(size?.width);
  const height = ok(size?.height);
  return {
    contentType: image,
    width: width && height ? width : null,
    height: width && height ? height : null,
  };
}

/** A file sent as a voice note whose bytes are not a supported audio container (415 chat_voice_type). */
export class VoiceTypeError extends Error {}

/** Row of `system_settings`: gigabytes of files each organisation may keep in the chat; absent, the default. */
export const FILES_LIMIT_SETTING = 'chat_files_limit_gb';
const GB = 1024 ** 3;

/** The gigabytes an organisation may keep in the chat, sent files and unsent ones. */
export async function filesLimitGb(db: Database): Promise<number> {
  const set = Number(await readSetting(db, FILES_LIMIT_SETTING));
  return Number.isInteger(set) && set >= 1 && set <= CHAT_FILES_LIMIT_GB_MAX
    ? set
    : CHAT_FILES_LIMIT_GB_DEFAULT;
}

export async function setFilesLimitGb(db: Database, gb: number): Promise<void> {
  await sql`INSERT INTO system_settings (key, value, updated_at)
    VALUES (${FILES_LIMIT_SETTING}, ${String(gb)}, NOW())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`.execute(db);
}

/**
 * Whether the organisation has room for that many more bytes. Not under a lock of its own: files stored at the same
 * moment may pass it by their size, and the uploads at once are few (chat/fileTransfer.ts).
 */
async function hasRoom(db: Database, orgId: string, bytes: number): Promise<boolean> {
  const { rows } = await sql<{ bytes: string }>`
    SELECT COALESCE(SUM(size), 0)::text AS bytes FROM chat_attachments
    WHERE org_id = ${orgId}::uuid AND octet_length(data) > 0`.execute(db);
  return Number(rows[0]?.bytes ?? 0) + bytes <= (await filesLimitGb(db)) * GB;
}

/** Stores an unsent file; `full` when the user already keeps too much unsent, `org_full` when their organisation does. */
export async function storeFile(
  db: Database,
  orgId: string,
  conversationId: string,
  userId: string,
  file: { filename: string; declaredType: string; data: Buffer; voice?: VoiceMeta },
  maxBytes: number,
  now: Date,
): Promise<ChatAttachment | 'full' | 'org_full'> {
  await sql`DELETE FROM chat_attachments WHERE message_id IS NULL
    AND created_at < ${new Date(now.getTime() - PENDING_TTL_MS)}`.execute(db);
  if (!(await hasRoom(db, orgId, file.data.length))) return 'org_full';
  let kind = describeFile(file.data, file.declaredType);
  if (file.voice) {
    // A voice note is stored and served under the type its first bytes show, never the declared one.
    const audio = sniffAudio(file.data);
    if (!audio) throw new VoiceTypeError();
    kind = { contentType: audio, width: null, height: null };
  }
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${QUOTA_LOCK}, hashtext(${userId}))`.execute(trx);
    const { rows } = await sql<{ bytes: string }>`
      SELECT COALESCE(SUM(size), 0)::text AS bytes FROM chat_attachments
      WHERE uploaded_by = ${userId}::uuid AND message_id IS NULL
        AND created_at > ${new Date(now.getTime() - PENDING_TTL_MS)}`.execute(trx);
    if (Number(rows[0]?.bytes ?? 0) + file.data.length > PENDING_QUOTA_FILES * maxBytes)
      return 'full' as const;
    const inserted = await sql<FileRow>`
      INSERT INTO chat_attachments
        (org_id, conversation_id, uploaded_by, filename, content_type, size, width, height, data)
      VALUES (${orgId}::uuid, ${conversationId}::uuid, ${userId}::uuid, ${file.filename}, ${kind.contentType},
        ${file.data.length}, ${kind.width}, ${kind.height}, ${file.data})
      RETURNING ${COLUMNS}`.execute(trx);
    const stored = view(inserted.rows[0] as FileRow);
    if (file.voice) stored.voice = await insertVoice(trx, orgId, conversationId, stored.id, file.voice);
    return stored;
  });
}

/** Deletes an unsent file of the caller; false when there is none such. */
export async function deletePendingFile(
  db: Database,
  orgId: string,
  conversationId: string,
  userId: string,
  id: string,
): Promise<boolean> {
  const res = await sql`DELETE FROM chat_attachments WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid
    AND conversation_id = ${conversationId}::uuid AND uploaded_by = ${userId}::uuid AND message_id IS NULL`.execute(
    db,
  );
  return Number(res.numAffectedRows ?? 0) > 0;
}

/**
 * A file as the caller may read it (sent in this conversation, or unsent and theirs), with its first
 * FILE_SLICE_BYTES; `next` reads the ones after, null once the file is gone.
 */
export async function openFile(
  db: Database,
  orgId: string,
  conversationId: string,
  userId: string,
  id: string,
  now: Date,
): Promise<(ChatAttachment & FileSource) | null> {
  const { rows } = await sql<FileRow & { head: Uint8Array }>`
    SELECT ${COLUMNS}, substring(data FROM 1 FOR ${FILE_SLICE_BYTES}::int) AS head FROM chat_attachments
    WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid
      AND (message_id IS NOT NULL OR (uploaded_by = ${userId}::uuid
        AND created_at > ${new Date(now.getTime() - PENDING_TTL_MS)}))`.execute(db);
  const r = rows[0];
  if (!r) return null;
  return {
    ...view(r),
    head: r.head,
    next: async (offset) => {
      const { rows: more } = await sql<{ slice: Uint8Array }>`
        SELECT substring(data FROM ${offset + 1}::int FOR ${FILE_SLICE_BYTES}::int) AS slice
        FROM chat_attachments
        WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid`.execute(
        db,
      );
      return more[0]?.slice ?? null;
    },
  };
}

/**
 * Joins the caller's unsent files to a new message, in the order given (inside the send's transaction). Throws
 * UnknownAttachmentError when one is not an unsent file of the caller in this conversation.
 */
export class UnknownAttachmentError extends Error {}

export async function attachFiles(
  trx: Database,
  orgId: string,
  conversationId: string,
  userId: string,
  messageId: string,
  ids: readonly string[],
  now: Date,
): Promise<void> {
  if (ids.length === 0) return;
  const unique = [...new Set(ids.map((i) => i.toLowerCase()))];
  if (unique.length !== ids.length) throw new UnknownAttachmentError();
  const res = await sql`
    UPDATE chat_attachments SET message_id = ${messageId}::uuid,
      -- created_at becomes the send time, one microsecond apart in the order given: the order of the message.
      created_at = ${now}::timestamptz + make_interval(secs => array_position(${unique}::uuid[], id) * 0.000001)
    WHERE id = ANY(${unique}::uuid[]) AND org_id = ${orgId}::uuid AND conversation_id = ${conversationId}::uuid
      AND uploaded_by = ${userId}::uuid AND message_id IS NULL
      AND created_at > ${new Date(now.getTime() - PENDING_TTL_MS)}`.execute(trx);
  if (Number(res.numAffectedRows ?? 0) !== unique.length) throw new UnknownAttachmentError();
}

/** The files of these messages, by message id, each list in the order it was sent. */
export async function filesOf(
  db: Database,
  orgId: string,
  messageIds: readonly string[],
): Promise<Map<string, ChatAttachment[]>> {
  const out = new Map<string, ChatAttachment[]>();
  if (messageIds.length === 0) return out;
  const { rows } = await sql<FileRow>`
    SELECT ${COLUMNS} FROM chat_attachments
    WHERE org_id = ${orgId}::uuid AND message_id = ANY(${[...messageIds]}::uuid[])
    ORDER BY created_at, id`.execute(db);
  for (const r of rows) {
    const list = out.get(r.message_id as string) ?? [];
    list.push(view(r));
    out.set(r.message_id as string, list);
  }
  const audio = rows.filter((r) => r.content_type.startsWith('audio/')).map((r) => r.id);
  if (audio.length > 0) {
    const voices = await voicesOf(db, orgId, audio);
    for (const list of out.values()) {
      for (const a of list) a.voice = voices.get(a.id) ?? null;
    }
  }
  return out;
}
