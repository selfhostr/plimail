// The answer of `mail.getAttachment` (streamed, with ranges and an ETag) and `mail.getAttachmentThumbnail`
// (specs/api/mail-read.md). The routes check ownership, the stored list and the type first; this file reads
// the part and builds the HTTP answer.
import { createHash } from 'node:crypto';
import type { MessageRef } from '@plimail/contract';
import {
  attachmentSafetyHeaders,
  BODY_FETCH_TIMEOUT_MS,
  type BodyRow,
  bytesMatchPreviewType,
  contentDisposition,
  downloadType,
  PREVIEW_CSP,
  PREVIEW_HEAD_BYTES,
  withTimeout,
} from './body.ts';
import type { MailOps } from './engine.ts';
import {
  collect,
  etagMatches,
  openPartStream,
  type PartSizes,
  parseRange,
  pullStream,
  type ReadWindow,
  resolveRange,
} from './partStream.ts';
import {
  THUMBNAIL_MAX_INPUT_BYTES,
  ThumbnailError,
  type ThumbnailKind,
  type ThumbnailSize,
  type Thumbnails,
} from './thumbnails.ts';

/** What names the attachment's bytes: the row, the server copy it stands for and the part. */
export function attachmentKey(row: BodyRow, part: string): string {
  return createHash('sha256')
    .update(
      [row.id, row.account_id, row.folder, row.uid_validity ?? '', row.uid, row.message_id ?? '', part].join(
        '\0',
      ),
    )
    .digest('hex');
}

/**
 * Window reader of a part, each window under the body fetch deadline. An engine without windows (no
 * `readPartWindow`) gets the whole part once through `fetchParts`, sliced here.
 */
export function partReader(ops: MailOps, ref: MessageRef, part: string): ReadWindow {
  const windows = ops.partWindows(ref, part);
  if (windows)
    return (start, length, opts) => withTimeout(windows(start, length, opts), BODY_FETCH_TIMEOUT_MS);
  let whole: ReturnType<MailOps['fetchPart']> | null = null;
  return async (start, length) => {
    whole ??= withTimeout(ops.fetchPart(ref, part), BODY_FETCH_TIMEOUT_MS);
    const p = await whole;
    if (!p) return null;
    return {
      bytes: p.content.subarray(start, start + length),
      binary: true,
      meta: {
        type: p.contentType ?? 'application/octet-stream',
        encoding: 'binary',
        size: p.content.byteLength,
      },
    };
  };
}

/** The first `n` bytes of a stream, and the stream again from its start. */
async function peek(chunks: AsyncGenerator<Uint8Array, void, undefined>, n: number) {
  const held: Uint8Array[] = [];
  let have = 0;
  while (have < n) {
    const next = await chunks.next();
    if (next.done) break;
    held.push(next.value);
    have += next.value.byteLength;
  }
  const head = new Uint8Array(Math.min(have, n));
  let at = 0;
  for (const h of held) {
    if (at >= head.byteLength) break;
    const take = Math.min(h.byteLength, head.byteLength - at);
    head.set(h.subarray(0, take), at);
    at += take;
  }
  async function* again(): AsyncGenerator<Uint8Array, void, undefined> {
    yield* held;
    yield* chunks;
  }
  return { head, chunks: again() };
}

export type Failure = { status: 404 | 415 | 416; error: string; headers?: Record<string, string> };

export type AttachmentRequest = {
  read: ReadWindow;
  sizes: PartSizes;
  key: string;
  filename: string;
  /** The declared type (download), or the allowlisted preview type (`inline=1`). */
  type: string;
  preview: boolean;
  header(name: string): string | undefined;
};

const NOT_PREVIEWABLE = 'Not previewable';

/** Streams the attachment, or answers the failure for the route to send as JSON. Throws what the engine throws. */
export async function serveAttachment(req: AttachmentRequest): Promise<Response | Failure> {
  const etag = `"${req.key.slice(0, 40)}"`;
  const headers: Record<string, string> = {
    'Content-Type': req.preview ? req.type : downloadType(req.type, req.header('accept')),
    'Content-Disposition': contentDisposition(req.filename, req.preview ? 'inline' : 'attachment'),
    'Accept-Ranges': 'bytes',
    ETag: etag,
    ...attachmentSafetyHeaders,
    ...(req.preview ? { 'Content-Security-Policy': PREVIEW_CSP, 'Cache-Control': 'private, no-store' } : {}),
  };
  if (etagMatches(req.header('if-none-match'), etag)) return new Response(null, { status: 304, headers });

  let range = parseRange(req.header('range'));
  const ifRange = req.header('if-range');
  if (range && ifRange !== undefined && ifRange.trim() !== etag) range = null;

  const learn = (n: number) => req.sizes.set(req.key, n);
  let total = req.sizes.get(req.key);
  if (range && total === null) {
    // the decoded size is not known yet: read the part once without sending it (then it is remembered)
    const probe = await openPartStream(req.read, { onSize: learn });
    if (!probe) return { status: 404, error: 'Could not fetch attachment' };
    let n = 0;
    for await (const chunk of probe) n += chunk.byteLength;
    total = req.sizes.get(req.key) ?? n;
  }
  let first = 0;
  let last: number | null = null;
  if (range && total !== null) {
    const r = resolveRange(range, total);
    if (r === 'unsatisfiable')
      return {
        status: 416,
        error: 'Range not satisfiable',
        headers: { 'Content-Range': `bytes */${total}`, ...attachmentSafetyHeaders },
      };
    first = r.first;
    last = r.last;
  }

  // The preview checks the file's first bytes (enough of them for an AVIF's brands): from the stream itself, or apart for a range further in.
  if (req.preview && first > 0) {
    const start = await openPartStream(req.read, { limit: PREVIEW_HEAD_BYTES });
    const head = start ? await collect(start, PREVIEW_HEAD_BYTES) : null;
    if (!(head instanceof Uint8Array) || !bytesMatchPreviewType(req.type, head))
      return { status: 415, error: NOT_PREVIEWABLE };
  }
  const opened = await openPartStream(req.read, {
    offset: first,
    ...(last === null ? {} : { limit: last - first + 1 }),
    onSize: learn,
  });
  if (!opened) return { status: 404, error: 'Could not fetch attachment' };
  let chunks = opened;
  if (req.preview && first === 0) {
    const peeked = await peek(opened, PREVIEW_HEAD_BYTES);
    if (!bytesMatchPreviewType(req.type, peeked.head)) {
      await opened.return(undefined);
      return { status: 415, error: NOT_PREVIEWABLE };
    }
    chunks = peeked.chunks;
  }
  if (last !== null && total !== null) {
    headers['Content-Range'] = `bytes ${first}-${last}/${total}`;
    headers['Content-Length'] = String(last - first + 1);
    return new Response(pullStream(chunks), { status: 206, headers });
  }
  if (total !== null) headers['Content-Length'] = String(total);
  return new Response(pullStream(chunks), { status: 200, headers });
}

export type ThumbnailRequest = {
  read: ReadWindow;
  thumbnails: Thumbnails;
  key: string;
  kind: ThumbnailKind;
  size: ThumbnailSize;
  /** The user asking: caps their requests in the shared queue (Thumbnails.ownerSlot). */
  owner: string;
  header(name: string): string | undefined;
};

export type ThumbnailFailure = {
  status: 404 | 413 | 415 | 503;
  error: string;
  headers?: Record<string, string>;
};

/** The thumbnail (cached, else made), or the failure. Throws what the engine throws. */
export async function serveThumbnail(req: ThumbnailRequest): Promise<Response | ThumbnailFailure> {
  const etag = `"t${req.size}-${req.key.slice(0, 40)}"`;
  const headers: Record<string, string> = {
    'Content-Type': 'image/jpeg',
    'Content-Disposition': 'inline',
    ETag: etag,
    // the bytes behind the key never change: a client keeps the thumbnail a week
    'Cache-Control': 'private, max-age=604800',
    ...attachmentSafetyHeaders,
  };
  if (etagMatches(req.header('if-none-match'), etag)) return new Response(null, { status: 304, headers });
  const cacheKey = `${req.key}:${req.size}`;
  let out = await req.thumbnails.cached(cacheKey);
  if (!out) {
    let release: () => void;
    try {
      // before the image is read: the user's requests past their slots wait without holding its bytes
      release = await req.thumbnails.ownerSlot(req.owner);
    } catch (err) {
      if (!(err instanceof ThumbnailError)) throw err;
      return { status: 503, error: err.message, headers: { 'Retry-After': '5' } };
    }
    try {
      out = await req.thumbnails.cached(cacheKey);
      if (!out) {
        const stream = await openPartStream(req.read);
        if (!stream) return { status: 404, error: 'Could not fetch attachment' };
        const bytes = await collect(stream, THUMBNAIL_MAX_INPUT_BYTES);
        if (bytes === 'too_large') return { status: 413, error: 'Image too large for a thumbnail' };
        try {
          out = await req.thumbnails.make(cacheKey, bytes, req.kind, req.size);
        } catch (err) {
          if (!(err instanceof ThumbnailError)) throw err;
          if (err.reason === 'busy')
            return { status: 503, error: err.message, headers: { 'Retry-After': '5' } };
          return { status: err.reason === 'too_large' ? 413 : 415, error: err.message };
        }
      }
    } finally {
      release();
    }
  }
  headers['Content-Length'] = String(out.byteLength);
  return new Response(out, { status: 200, headers });
}
