import { createHash } from 'node:crypto';
import { decryptBytes, encryptBytes } from '@plimail/core';

// The stored form of a scheduled message, which must stay readable across the switch to this backend:
// AES-256-GCM under the instance key derived for the purpose `scheduled-send` (`@plimail/core`
// encryptBytes), each value bound by its additional data to the row, the user and the content version,
// attachments cut into 1 MiB chunks each encrypted on its own, with the size and SHA-256 of the whole
// in the chunk-0 meta. Values and layout: specs/api/mail-send.md, mailSend.createScheduled "Storage".

export const PURPOSE = 'scheduled-send';
export const CHUNK_BYTES = 1024 * 1024;

export type RowKey = { id: string; user_id: string; version: number };

export const aad = {
  summary: (r: RowKey) => `scheduled:${r.id}:${r.user_id}:summary:${r.version}`,
  payload: (r: RowKey) => `scheduled:${r.id}:${r.user_id}:payload:${r.version}`,
  result: (r: { id: string; user_id: string }) => `scheduled:${r.id}:${r.user_id}:result`,
  meta: (id: string, attachment: number, version: number) =>
    `scheduled:${id}:att:${attachment}:meta:${version}`,
  chunk: (id: string, attachment: number, chunk: number, version: number) =>
    `scheduled:${id}:att:${attachment}:${chunk}:${version}`,
};

export function seal(value: unknown, key: string, additional: string): Buffer {
  return encryptBytes(Buffer.from(JSON.stringify(value), 'utf8'), key, PURPOSE, additional);
}

/** The value, or null when missing, not decryptable with this key and data, or not JSON. */
export function open<T = unknown>(
  stored: Uint8Array | null | undefined,
  key: string,
  additional: string,
): T | null {
  if (!stored) return null;
  const bytes = decryptBytes(stored, key, PURPOSE, additional);
  if (!bytes) return null;
  try {
    return JSON.parse(bytes.toString('utf8')) as T;
  } catch {
    return null;
  }
}

/** The payload as stored at schedule time (`v: 1`). */
export type ScheduledPayload = {
  v: 1;
  messageId: string;
  aliasId?: string | null;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  body?: string;
  bodyIsHtml?: boolean;
  quotedBody?: string | null;
  quotedBodyHtml?: string | null;
  signature?: string | null;
  plaintextEmail?: boolean;
  inReplyTo?: string | null;
  references?: string | null;
  priority?: string;
  readReceipt?: boolean;
  composeFont?: { family?: string; size?: string; color?: string };
  compose?: Record<string, unknown>;
  /** The original this message answers or forwards: marked once the message actually left. */
  handled?: { messageId: string; kind: 'reply' | 'replyAll' | 'forward' };
  /** The uploads its files were copied from: freed once it is sent. */
  uploads?: string[];
  /** V1.1 (PGP): a payload with `pgp: true` is not sendable here. */
  pgp?: boolean;
};

export type ScheduledSummary = {
  subject: string;
  to: string[];
  ccCount: number;
  bccCount: number;
  snippet: string;
  attachmentCount: number;
};

export type AttachmentKind = 'upload' | 'forwarded' | 'message' | 'pgp';

export type AttachmentMeta = {
  filename: string;
  contentType: string;
  disposition: 'inline' | 'attachment' | null;
  kind: AttachmentKind;
  size: number;
  sha256: string;
  /** The Content-ID of an inline image the quoted original shows (`cid:`), kept for the send. */
  cid?: string;
};

export type StoredAttachment = {
  filename: string;
  contentType?: string;
  disposition?: 'inline' | 'attachment' | null;
  kind?: AttachmentKind;
  cid?: string;
  content: Buffer;
};

export type ChunkRow = {
  attachment_index: number;
  chunk_index: number;
  meta_enc: Buffer | null;
  data_enc: Buffer;
};

/** The `scheduled_message_attachments` rows of a message's attachments, in send order. */
export function chunkRows(
  id: string,
  version: number,
  attachments: StoredAttachment[],
  key: string,
): ChunkRow[] {
  const rows: ChunkRow[] = [];
  attachments.forEach((att, index) => {
    const meta: AttachmentMeta = {
      filename: att.filename,
      contentType: att.contentType || 'application/octet-stream',
      disposition: att.disposition ?? null,
      kind: att.kind ?? 'upload',
      size: att.content.length,
      sha256: createHash('sha256').update(att.content).digest('hex'),
      ...(att.cid ? { cid: att.cid } : {}),
    };
    const count = Math.max(1, Math.ceil(att.content.length / CHUNK_BYTES));
    for (let c = 0; c < count; c++) {
      const data = att.content.subarray(c * CHUNK_BYTES, (c + 1) * CHUNK_BYTES);
      rows.push({
        attachment_index: index,
        chunk_index: c,
        meta_enc: c === 0 ? seal(meta, key, aad.meta(id, index, version)) : null,
        data_enc: encryptBytes(data, key, PURPOSE, aad.chunk(id, index, c, version)),
      });
    }
  });
  return rows;
}

export class DecryptFailed extends Error {
  constructor() {
    super('decrypt_failed');
    this.name = 'DecryptFailed';
  }
}

/**
 * Puts the attachments back together from their rows (ordered by attachment, then chunk). Throws
 * DecryptFailed when a chunk is missing, out of order or does not decrypt, or the whole does not match
 * its stored size and hash. `from` is the first index expected (to read one attachment alone).
 */
export function assemble(
  row: RowKey,
  rows: ChunkRow[],
  key: string,
  from = 0,
): Array<{ index: number; meta: AttachmentMeta; content: Buffer }> {
  const groups = new Map<number, ChunkRow[]>();
  for (const r of rows) {
    const list = groups.get(r.attachment_index) ?? [];
    list.push(r);
    groups.set(r.attachment_index, list);
  }
  const out: Array<{ index: number; meta: AttachmentMeta; content: Buffer }> = [];
  let expected = from;
  for (const [index, chunks] of [...groups].sort((a, b) => a[0] - b[0])) {
    if (index !== expected++) throw new DecryptFailed();
    const meta = open<AttachmentMeta>(chunks[0]?.meta_enc, key, aad.meta(row.id, index, row.version));
    if (!meta) throw new DecryptFailed();
    const parts = chunks
      .sort((a, b) => a.chunk_index - b.chunk_index)
      .map((c, i) => {
        if (c.chunk_index !== i) throw new DecryptFailed();
        const data = decryptBytes(c.data_enc, key, PURPOSE, aad.chunk(row.id, index, i, row.version));
        if (!data) throw new DecryptFailed();
        return data;
      });
    const content = Buffer.concat(parts);
    if (content.length !== meta.size || createHash('sha256').update(content).digest('hex') !== meta.sha256) {
      throw new DecryptFailed();
    }
    out.push({ index, meta, content });
  }
  return out;
}
