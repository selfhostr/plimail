// The bytes of a chat file on their way in and out (specs/api/chat.md#files). A file goes out in slices read from the
// database one at a time, each once the one before has left, so a slow client costs one slice and not a file; and one
// person has only so many files on their way at once, the others waiting.
import type { ServerResponse } from 'node:http';
import { memoryShare } from '@plimail/core';
import type { Context } from 'hono';
import { CHAT_ATTACHMENT_MAX_BYTES_DEFAULT } from '../config.ts';
import type { AppEnv } from '../env.ts';
import { pullStream } from '../mail/partStream.ts';
import { Slots } from './slots.ts';

/** Bytes read from the database at once. */
export const FILE_SLICE_BYTES = 1024 * 1024;
const MB = 1024 * 1024;
/**
 * Files one person receives at once, and everybody: the most slices held in memory. The iPhone gives up on an answer
 * that does not start within 30 s, so past their own places a person waits 10 s, while half of all of them are free.
 */
export const DOWNLOADS_AT_ONCE = {
  perUser: 8,
  total: 64,
  waitingPerUser: 500,
  overflow: { afterMs: 10_000, below: 32 },
};
/** Files one person sends at once: as many as a message holds. */
export const UPLOADS_PER_USER = 10;
/** What five files of the usual largest size take: Android sends five at once. */
const FIVE_FILES = 5 * CHAT_ATTACHMENT_MAX_BYTES_DEFAULT;
/**
 * Uploads are held whole until they are stored: an eighth of the memory, like the mails being sent (send/sending.ts), at
 * least five files, which one person may always have on their way when nobody else does. A budget of its own: an
 * upload lasts as long as its sender's network, and must never be why a mail is refused.
 */
export const UPLOAD_MEMORY = { part: 0.125, min: 128 * MB, max: 512 * MB, minPerOwner: FIVE_FILES };
/** OkHttp (the Android app) gives up on a write held for 10 s: the answer comes before. */
export const UPLOAD_WAIT_MS = 8_000;

/** How long nothing at all may pass before the client is cut off and its place given back. */
export const STALL_MS = { upload: 45_000, download: 180_000 };

export const downloadSlots = () => new Slots(DOWNLOADS_AT_ONCE);
/** The weight of an upload is its size; past the memory there is for them the next one waits, then is told to try again. */
export function uploadSlots(usable?: number): Slots {
  const { total, perOwner } = memoryShare(UPLOAD_MEMORY, usable);
  return new Slots({
    perUser: UPLOADS_PER_USER,
    total: Number.POSITIVE_INFINITY,
    waitingPerUser: 30,
    maxWaitMs: UPLOAD_WAIT_MS,
    userWeight: Math.min(perOwner, total),
    totalWeight: total,
  });
}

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
  stallMs = STALL_MS.download,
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

/** The sender of an upload sent nothing for STALL_MS.upload. */
export class UploadStalledError extends Error {}

/**
 * The bytes of an upload, at most `max` and one read more: a body without a declared length is not read past that. Throws
 * UploadStalledError when nothing comes for `stallMs`.
 */
export async function readUpload(req: Request, max: number, stallMs = STALL_MS.upload): Promise<Buffer> {
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timer: NodeJS.Timeout | undefined;
  let stalled = () => {};
  const silence = new Promise<never>((_, reject) => {
    stalled = () => reject(new UploadStalledError('nothing received'));
  });
  try {
    while (size <= max) {
      timer = setTimeout(stalled, stallMs);
      const { done, value } = await Promise.race([reader.read(), silence]);
      clearTimeout(timer);
      if (done) return Buffer.concat(chunks);
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    clearTimeout(timer);
  }
  // Too large. The rest is left unread and not cancelled: that would close the socket before the answer.
  return Buffer.concat(chunks);
}
