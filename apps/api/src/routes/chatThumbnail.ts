// chat.getAttachmentThumbnail (specs/api/chat.md): a photo of a message at the size the thread shows it, made and
// kept by mail/thumbnails.ts. Whoever may not download the file gets the same 404 here.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAT_THUMBNAIL_SIZE, chatRoutes } from '@plimail/contract';
import { sql } from 'kysely';
import { tooMany } from '../auth/http.ts';
import { PENDING_TTL_MS } from '../chat/files.ts';
import { consumeChat } from '../chat/limits.ts';
import { conversationOf, placeOf } from '../chat/store.ts';
import { THUMBNAIL_MAX_INPUT_BYTES, ThumbnailError, Thumbnails, thumbnailKind } from '../mail/thumbnails.ts';
import type { Api } from '../route.ts';
import { notFound } from './chat.ts';

/** Under this a file is sent as it is: it is small already. */
const MIN_BYTES = 200 * 1024;
/**
 * How long a first reader waits for it to be made. A 12 megapixel photo takes seconds: that reader gets the file, as
 * they would have without this, and the next one has the picture.
 */
export const WAIT_MS = 250;
/** Photos no picture could be made of: not tried again at each reader. */
const MAX_FAILED = 1_000;

const ICC = Buffer.from('ICC_PROFILE\0', 'latin1');

/**
 * What a JPEG says of its colours: the segments of its colour profile, which the decoder leaves aside (without them a
 * phone's photo would come out paler). Null for one that is not made of three colours.
 */
export function jpegColours(bytes: Uint8Array): Uint8Array[] | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const profile: Uint8Array[] = [];
  for (let i = 2; i + 4 <= b.length; ) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1] as number;
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    const end = i + 2 + b.readUInt16BE(i + 2);
    if (marker === 0xe2 && b.subarray(i + 4, i + 4 + ICC.length).equals(ICC))
      profile.push(b.subarray(i, end));
    // SOF: precision, height, width, number of components. It comes after every profile.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return b[i + 9] === 3 ? profile : null;
    if (marker === 0xda || marker === 0xd9) return null;
    i = end;
  }
  return null;
}

/** `jpeg` with these segments, after its first one (JFIF comes first). */
function withSegments(jpeg: Uint8Array, segments: readonly Uint8Array[]): Uint8Array {
  const b = Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  const at = b[3] === 0xe0 ? 4 + b.readUInt16BE(4) : 2;
  return new Uint8Array(Buffer.concat([b.subarray(0, at), ...segments, b.subarray(at)]));
}

export function registerChatThumbnailRoutes(
  api: Api,
  thumbnails = new Thumbnails({
    dir: join(tmpdir(), `plimail-chat-thumbnails-${process.getuid?.() ?? 'u'}`),
    maxBytes: 64 * 1024 * 1024,
  }),
  waitMs = WAIT_MS,
): void {
  const { db, log } = api.deps;
  const route = chatRoutes.find((r) => r.id === 'chat.getAttachmentThumbnail');
  if (!route) throw new Error('chat.getAttachmentThumbnail is not in the contract');

  const failed = new Set<string>();

  api.route(route, async (c, { params }) => {
    const userId = c.get('userId');
    const seat = await placeOf(db, userId);
    if (!seat || !(await conversationOf(db, seat.orgId, userId, params.id))) return notFound(c);
    const mine = sql`FROM chat_attachments
      WHERE id = ${params.attachmentId}::uuid AND org_id = ${seat.orgId}::uuid
        AND conversation_id = ${params.id}::uuid AND (message_id IS NOT NULL OR (uploaded_by = ${userId}::uuid
          AND created_at > ${new Date(Date.now() - PENDING_TTL_MS)}))`;
    const { rows } = await sql<{ content_type: string; size: number; width: number; height: number }>`
      SELECT content_type, size, width, height ${mine}`.execute(db);
    const file = rows[0];
    if (!file) return notFound(c);
    const headers = {
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
    };
    /** The file itself, at its own address: the browser keeps it as it would have, and this answer is not kept. */
    const whole = () =>
      c.body(null, 302, {
        ...headers,
        'Cache-Control': 'no-store',
        Location: `/api/chat/conversations/${params.id}/attachments/${params.attachmentId}`,
      });
    const key = `chat:${params.attachmentId.toLowerCase()}:${CHAT_THUMBNAIL_SIZE}`;
    if (
      failed.has(key) ||
      thumbnailKind(file.content_type) !== 'jpeg' ||
      file.size < MIN_BYTES ||
      file.size > THUMBNAIL_MAX_INPUT_BYTES ||
      Math.max(file.width ?? 0, file.height ?? 0) <= CHAT_THUMBNAIL_SIZE
    )
      return whole();

    // Counted with the downloads. Not before: what is answered with the file's address is counted there.
    const rate = consumeChat(api.deps.auth.limiter, seat, 'downloads');
    if (rate.limited) return tooMany(c, rate.resetMs, { error: 'Too many requests', code: 'rate_limited' });

    const make = async () => {
      const release = await thumbnails.ownerSlot(userId);
      try {
        const data = (await sql<{ data: Buffer }>`SELECT data ${mine}`.execute(db)).rows[0]?.data;
        if (!data) return null;
        const colours = jpegColours(data);
        // Grey, or in the four colours of print: no picture is made of it, whoever asks.
        if (!colours) throw new ThumbnailError('not_image', 'Not in three colours');
        return await thumbnails.make(key, data, 'jpeg', CHAT_THUMBNAIL_SIZE, (out) =>
          withSegments(out, colours),
        );
      } finally {
        release();
      }
    };
    let bytes = await thumbnails.cached(key);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs);
    });
    const none = (err: unknown) => {
      log.debug({ err }, 'chat: no thumbnail');
      // Too many at once is not the photo's fault.
      if (!(err instanceof ThumbnailError && err.reason === 'busy') && failed.size < MAX_FAILED)
        failed.add(key);
      return null;
    };
    bytes ??= await Promise.race([make().catch(none), late]);
    clearTimeout(timer);
    if (!bytes) return whole();
    return c.body(new Uint8Array(bytes), 200, {
      ...headers,
      'Cache-Control': 'private, max-age=86400',
      'Content-Type': 'image/jpeg',
      'Content-Length': String(bytes.byteLength),
    });
  });
}
