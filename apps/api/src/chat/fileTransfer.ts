// The bytes of a chat file on their way in and out (specs/api/chat.md#files). A file goes out in slices read from the
// database one at a time, each once the one before has left, so a slow client costs one slice and not a file; and one
// person has only so many files on their way at once, the others waiting.
import type { ServerResponse } from 'node:http';
import type { Context } from 'hono';
import type { AppEnv } from '../env.ts';
import { pullStream } from '../mail/partStream.ts';
import { Slots } from './slots.ts';

/** Bytes read from the database at once. */
export const FILE_SLICE_BYTES = 1024 * 1024;
/** Files one person receives at once, and everybody: the most slices held in memory. */
export const DOWNLOADS_AT_ONCE = { perUser: 8, total: 64, waitingPerUser: 500 };
/** Files one person sends at once, and everybody: each is held whole until it is stored. */
export const UPLOADS_AT_ONCE = { perUser: 3, total: 12, waitingPerUser: 30 };
/** A client that takes nothing for this long is cut off, and its place given to the next one. */
export const DOWNLOAD_STALL_MS = 60_000;

export const downloadSlots = () => new Slots(DOWNLOADS_AT_ONCE);
export const uploadSlots = () => new Slots(UPLOADS_AT_ONCE);

export type FileSource = {
  size: number;
  /** The first slice, already read. */
  head: Uint8Array;
  /** The slice from this byte on; null when the file is gone. */
  next: (offset: number) => Promise<Uint8Array | null>;
};

async function* slices(file: FileSource): AsyncGenerator<Uint8Array, void, undefined> {
  let sent = 0;
  let slice: Uint8Array | null = file.head;
  while (slice && slice.byteLength > 0) {
    sent += slice.byteLength;
    yield slice;
    if (sent >= file.size) return;
    slice = await file.next(sent);
  }
  // Deleted meanwhile: the answer is cut short of its announced length, never ended as if it were whole.
  throw new Error('chat file gone while it was sent');
}

/**
 * The body of the answer to a download. `done` is called once, when the answer has left or its client is gone: the
 * server's own response says it, a finished stream only means that the last bytes wait in the socket.
 */
export function fileBody(
  c: Context<AppEnv>,
  file: FileSource,
  done: () => void,
  stallMs = DOWNLOAD_STALL_MS,
): ReadableStream<Uint8Array> {
  const outgoing = (c.env as { outgoing?: ServerResponse } | undefined)?.outgoing;
  if (outgoing) {
    if (outgoing.destroyed) done();
    else {
      outgoing.once('close', done);
      // Node starts this again at every progress of the socket.
      outgoing.setTimeout(stallMs, () => outgoing.destroy());
    }
    return pullStream(slices(file));
  }
  async function* counted() {
    try {
      yield* slices(file);
    } finally {
      done();
    }
  }
  return pullStream(counted());
}

/** The bytes of an upload, at most `max` and one more: a body without a declared length is not read past that. */
export async function readUpload(req: Request, max: number): Promise<Buffer> {
  if (req.headers.has('content-length') || !req.body) return Buffer.from(await req.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size > max) {
      void reader.cancel().catch(() => {});
      break;
    }
  }
  return Buffer.concat(chunks);
}
