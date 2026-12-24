// Thumbnails of image attachments (specs/api/mail-read.md#mailgetattachmentthumbnail): JPEG and PNG in,
// JPEG out, at 128, 256 or 512 pixels. The image's dimensions are read from its header before anything is
// decoded (a decompression bomb is refused there), the decoding runs in a worker thread with a deadline
// (thumbnailWorker.ts), and the results are kept on disk with a size cap, least recently used out first.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { ThumbnailJob } from './thumbnailWorker.ts';

export const THUMBNAIL_SIZES = [128, 256, 512] as const;
export type ThumbnailSize = (typeof THUMBNAIL_SIZES)[number];

/** Largest attachment read for a thumbnail. */
export const THUMBNAIL_MAX_INPUT_BYTES = 20 * 1024 * 1024;
/** Most pixels decoded (width x height from the header): 24 MP, about 96 MB of RGBA. */
export const THUMBNAIL_MAX_PIXELS = 24_000_000;
export const THUMBNAIL_TIMEOUT_MS = 10_000;
const THUMBNAIL_QUALITY = 80;
/** Cap of the in-memory fallback cache. */
const MEMORY_CACHE_BYTES = 32 * 1024 * 1024;

export type ThumbnailKind = 'jpeg' | 'png';

/** The declared type, when it is one we make thumbnails of (parameters dropped, case ignored). */
export function thumbnailKind(declared: string | null | undefined): ThumbnailKind | null {
  const t = (declared ?? '').split(';')[0]?.trim().toLowerCase();
  if (t === 'image/jpeg' || t === 'image/jpg' || t === 'image/pjpeg') return 'jpeg';
  if (t === 'image/png') return 'png';
  return null;
}

/** The kind the bytes really are (magic bytes), or null. */
export function sniffKind(bytes: Uint8Array): ThumbnailKind | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.every((b, i) => bytes[i] === b)) return 'png';
  return null;
}

export type ImageHeader = { width: number; height: number; orientation: number };

const u16 = (b: Uint8Array, i: number, le = false) =>
  le ? (b[i] as number) | ((b[i + 1] as number) << 8) : ((b[i] as number) << 8) | (b[i + 1] as number);
const u32 = (b: Uint8Array, i: number, le = false) =>
  le ? u16(b, i, true) + u16(b, i + 2, true) * 65536 : u16(b, i) * 65536 + u16(b, i + 2);

/** Width, height and EXIF orientation from the header, without decoding; null when it cannot be read. */
export function readImageHeader(bytes: Uint8Array, kind: ThumbnailKind): ImageHeader | null {
  if (kind === 'png') {
    // signature, then the IHDR chunk: length, "IHDR", width, height
    if (bytes.byteLength < 24 || String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') return null;
    return { width: u32(bytes, 16), height: u32(bytes, 20), orientation: 1 };
  }
  let orientation = 1;
  let i = 2;
  while (i + 4 <= bytes.byteLength) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1] as number;
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    const len = u16(bytes, i + 2);
    if (len < 2) return null;
    const body = i + 4;
    if (marker === 0xe1 && String.fromCharCode(...bytes.subarray(body, body + 6)) === 'Exif\0\0')
      orientation = exifOrientation(bytes.subarray(body + 6, i + 2 + len)) ?? orientation;
    // SOF0..SOF15, except DHT (C4), JPG (C8) and DAC (CC): precision, height, width
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (body + 5 > bytes.byteLength) return null;
      return { height: u16(bytes, body + 1), width: u16(bytes, body + 3), orientation };
    }
    if (marker === 0xda || marker === 0xd9) return null;
    i += 2 + len;
  }
  return null;
}

/** Tag 0x0112 of IFD0 in a TIFF block, 1 to 8. */
function exifOrientation(tiff: Uint8Array): number | null {
  if (tiff.byteLength < 8) return null;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!le && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return null;
  const ifd = u32(tiff, 4, le);
  if (ifd + 2 > tiff.byteLength) return null;
  const count = u16(tiff, ifd, le);
  for (let n = 0; n < count; n++) {
    const e = ifd + 2 + n * 12;
    if (e + 12 > tiff.byteLength) return null;
    if (u16(tiff, e, le) === 0x0112) {
      const v = u16(tiff, e + 8, le);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** Why no thumbnail: the HTTP answer of each (routes/mail.ts). */
export class ThumbnailError extends Error {
  override name = 'ThumbnailError';
  readonly reason: 'not_image' | 'too_large' | 'busy';
  constructor(reason: 'not_image' | 'too_large' | 'busy', message: string) {
    super(message);
    this.reason = reason;
  }
}

// Next to the bundle (dist/thumbnailWorker.mjs) or next to this file in development (type stripping).
function workerUrl(): URL {
  for (const name of ['./thumbnailWorker.mjs', './thumbnailWorker.ts']) {
    const url = new URL(name, import.meta.url);
    if (existsSync(fileURLToPath(url))) return url;
  }
  throw new Error('thumbnail worker not found');
}

export type ThumbnailOptions = {
  /** Cache directory. Default: `<tmpdir>/plimail-thumbnails-<uid>`. */
  dir?: string;
  /** Cache size cap in bytes. Default 128 MiB. */
  maxBytes?: number;
  /** A cached thumbnail older than this is made again. Default 7 days. */
  ttlMs?: number;
  timeoutMs?: number;
  /** Threads decoding at once. Default 2. */
  concurrency?: number;
  /** Jobs waiting for a thread; past it, `busy`. Default 16. */
  maxQueue?: number;
  /** Requests one owner (a user) may have reading or making a thumbnail at once (ownerSlot). Default 4. */
  maxPerOwner?: number;
  /** Requests of one owner waiting for one of those slots; past it, `busy` for that owner only. Default 32. */
  maxOwnerWaiting?: number;
  maxPixels?: number;
};

type Entry = { bytes: number; used: number };

/** The thumbnail maker and its disk cache, one per process. */
export class Thumbnails {
  private readonly o: Required<ThumbnailOptions>;
  private index: Map<string, Entry> | null = null;
  private loading: Promise<Map<string, Entry> | null> | null = null;
  private total = 0;
  private running = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly inFlight = new Map<string, Promise<Uint8Array>>();
  /** Slots held and requests waiting, per owner: one user cannot fill the queue everyone shares. */
  private readonly perOwner = new Map<string, { held: number; waiters: Array<() => void> }>();
  /** Used when the directory cannot be (a read-only root file system): in memory, a smaller cap. */
  private readonly memory = new Map<string, { bytes: Uint8Array; at: number }>();
  private memoryTotal = 0;

  constructor(opts: ThumbnailOptions = {}) {
    this.o = {
      dir: opts.dir ?? join(tmpdir(), `plimail-thumbnails-${process.getuid?.() ?? 'u'}`),
      maxBytes: opts.maxBytes ?? 128 * 1024 * 1024,
      ttlMs: opts.ttlMs ?? 7 * 24 * 3_600_000,
      timeoutMs: opts.timeoutMs ?? THUMBNAIL_TIMEOUT_MS,
      concurrency: opts.concurrency ?? 2,
      maxQueue: opts.maxQueue ?? 16,
      maxPerOwner: opts.maxPerOwner ?? 4,
      maxOwnerWaiting: opts.maxOwnerWaiting ?? 32,
      maxPixels: opts.maxPixels ?? THUMBNAIL_MAX_PIXELS,
    };
  }

  /** The file name of a cache key (its hash: keys hold message ids). */
  private file(key: string): string {
    return `${createHash('sha256').update(key).digest('hex')}.jpg`;
  }

  /** A cached thumbnail, or null. Disk trouble is a miss. */
  async cached(key: string): Promise<Uint8Array | null> {
    const index = await this.load();
    const name = this.file(key);
    if (!index) {
      const hit = this.memory.get(name);
      if (!hit || Date.now() - hit.at > this.o.ttlMs) return null;
      this.memory.delete(name);
      this.memory.set(name, hit);
      return hit.bytes;
    }
    const entry = index.get(name);
    if (!entry) return null;
    if (Date.now() - entry.used > this.o.ttlMs) {
      await this.drop(index, name);
      return null;
    }
    try {
      const bytes = await readFile(join(this.o.dir, name));
      entry.used = Date.now();
      const now = new Date();
      await utimes(join(this.o.dir, name), now, now).catch(() => {});
      return new Uint8Array(bytes);
    } catch {
      await this.drop(index, name);
      return null;
    }
  }

  /**
   * Waits for one of `owner`'s `maxPerOwner` slots and returns its release (idempotent). Taken before the
   * image is read: a user's requests past the slots wait here holding no bytes, in order, instead of failing
   * (a reader asks for every thumbnail of a message at once). Past `maxOwnerWaiting` waiting, `busy`.
   */
  async ownerSlot(owner: string): Promise<() => void> {
    let s = this.perOwner.get(owner);
    if (!s) {
      s = { held: 0, waiters: [] };
      this.perOwner.set(owner, s);
    }
    const slot = s;
    if (slot.held < this.o.maxPerOwner) slot.held++;
    else if (slot.waiters.length >= this.o.maxOwnerWaiting)
      throw new ThumbnailError('busy', 'Thumbnails are busy, try again shortly');
    // a slot that frees up is handed over as is: `held` stays the same
    else await new Promise<void>((resolve) => slot.waiters.push(resolve));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = slot.waiters.shift();
      if (next) return next();
      slot.held--;
      if (slot.held === 0 && this.perOwner.get(owner) === slot) this.perOwner.delete(owner);
    };
  }

  /**
   * Makes the thumbnail of `bytes` (already read whole) and caches it. One job per key at a time: a second
   * request for the same thumbnail waits for the first. `finish`: a last touch to the JPEG before it is kept.
   */
  make(
    key: string,
    bytes: Uint8Array,
    kind: ThumbnailKind,
    size: number,
    finish: (jpeg: Uint8Array) => Uint8Array = (jpeg) => jpeg,
  ): Promise<Uint8Array> {
    const running = this.inFlight.get(key);
    if (running) return running;
    const job = this.build(key, bytes, kind, size, finish).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, job);
    return job;
  }

  private async build(
    key: string,
    bytes: Uint8Array,
    kind: ThumbnailKind,
    size: number,
    finish: (jpeg: Uint8Array) => Uint8Array,
  ) {
    const out = finish(await this.resize(bytes, kind, size));
    await this.store(key, out);
    return out;
  }

  /**
   * Scales `bytes` down to fit `size` (JPEG out) with the same checks and worker as a thumbnail, without the
   * cache. `square`: the centre square of the image only, `size` x `size` (the chat photo).
   */
  async resize(
    bytes: Uint8Array,
    kind: ThumbnailKind,
    size: number,
    opts: { square?: boolean } = {},
  ): Promise<Uint8Array> {
    if (sniffKind(bytes) !== kind) throw new ThumbnailError('not_image', 'Not thumbnailable');
    const header = readImageHeader(bytes, kind);
    if (!header || header.width < 1 || header.height < 1)
      throw new ThumbnailError('not_image', 'Not thumbnailable');
    if (header.width * header.height > this.o.maxPixels)
      throw new ThumbnailError('too_large', 'Image too large for a thumbnail');
    return this.slot(() =>
      this.runWorker({
        bytes,
        kind,
        size,
        orientation: header.orientation,
        maxPixels: this.o.maxPixels,
        quality: THUMBNAIL_QUALITY,
        ...(opts.square ? { square: true } : {}),
      }),
    );
  }

  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.o.concurrency) {
      if (this.waiting.length >= this.o.maxQueue)
        throw new ThumbnailError('busy', 'Thumbnails are busy, try again shortly');
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.running++;
    try {
      return await fn();
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }

  private runWorker(job: ThumbnailJob): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(workerUrl(), {
        workerData: 'plimail-thumbnail',
        resourceLimits: { maxOldGenerationSizeMb: 256 },
      });
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker.terminate();
        fn();
      };
      // past the deadline the image is treated as too costly, the thread is killed
      const timer = setTimeout(
        () => done(() => reject(new ThumbnailError('too_large', 'Image too large for a thumbnail'))),
        this.o.timeoutMs,
      );
      worker.on('message', (m: { bytes?: Uint8Array; error?: string }) =>
        done(() =>
          m.bytes
            ? resolve(new Uint8Array(m.bytes))
            : reject(
                /pixels|resolution|memory/i.test(m.error ?? '')
                  ? new ThumbnailError('too_large', 'Image too large for a thumbnail')
                  : new ThumbnailError('not_image', 'Not thumbnailable'),
              ),
        ),
      );
      worker.on('error', (err) =>
        done(() =>
          reject(
            /memory|heap/i.test(err.message)
              ? new ThumbnailError('too_large', 'Image too large for a thumbnail')
              : err,
          ),
        ),
      );
      worker.on('exit', () => done(() => reject(new Error('thumbnail worker exited'))));
      // a copy: the caller's buffer stays usable
      const copy = new Uint8Array(job.bytes);
      worker.postMessage({ ...job, bytes: copy }, [copy.buffer]);
    });
  }

  /** Reads the cache directory once (creating it private to this user); null when it is unusable. */
  private load(): Promise<Map<string, Entry> | null> {
    if (this.index) return Promise.resolve(this.index);
    this.loading ??= (async () => {
      try {
        await mkdir(this.o.dir, { recursive: true, mode: 0o700 });
        const info = await lstat(this.o.dir);
        // a shared temp dir: refuse a directory someone else made, or a link
        if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) return null;
        const index = new Map<string, Entry>();
        for (const name of await readdir(this.o.dir)) {
          if (!/^[0-9a-f]{64}\.jpg$/.test(name)) continue;
          const s = await stat(join(this.o.dir, name)).catch(() => null);
          if (!s?.isFile()) continue;
          index.set(name, { bytes: s.size, used: s.mtimeMs });
          this.total += s.size;
        }
        this.index = new Map([...index].sort((a, b) => a[1].used - b[1].used));
        return this.index;
      } catch {
        return null;
      }
    })();
    return this.loading;
  }

  private async store(key: string, bytes: Uint8Array): Promise<void> {
    const index = await this.load();
    const name = this.file(key);
    if (!index) {
      const cap = Math.min(this.o.maxBytes, MEMORY_CACHE_BYTES);
      const old = this.memory.get(name);
      if (old) this.memoryTotal -= old.bytes.byteLength;
      this.memory.delete(name);
      this.memory.set(name, { bytes, at: Date.now() });
      this.memoryTotal += bytes.byteLength;
      for (const [victim, v] of this.memory) {
        if (this.memoryTotal <= cap) break;
        this.memory.delete(victim);
        this.memoryTotal -= v.bytes.byteLength;
      }
      return;
    }
    const tmp = join(this.o.dir, `.${randomBytes(8).toString('hex')}.tmp`);
    try {
      await writeFile(tmp, bytes, { mode: 0o600 });
      await rename(tmp, join(this.o.dir, name));
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
      return;
    }
    const old = index.get(name);
    if (old) this.total -= old.bytes;
    index.delete(name);
    index.set(name, { bytes: bytes.byteLength, used: Date.now() });
    this.total += bytes.byteLength;
    // oldest use first out (the map keeps use order only roughly: a hit does not move its entry)
    const byUse = [...index].sort((a, b) => a[1].used - b[1].used);
    for (const [victim] of byUse) {
      if (this.total <= this.o.maxBytes) break;
      await this.drop(index, victim);
    }
  }

  private async drop(index: Map<string, Entry>, name: string): Promise<void> {
    const entry = index.get(name);
    if (!entry) return;
    index.delete(name);
    this.total -= entry.bytes;
    await rm(join(this.o.dir, name), { force: true }).catch(() => {});
  }

  /** Bytes the cache holds (tests). */
  cacheBytes(): number {
    return this.index ? this.total : this.memoryTotal;
  }
}
