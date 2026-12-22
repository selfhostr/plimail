// The remote image proxy (specs/api/mail-read.md#mailgetimage). The body route rewrites the remote
// images a reader allowed to /api/mail/messages/<id>/image?u=<reference>, so the sender's server sees
// Plimail, never the reader.
//
// It is not an open proxy: a reference is fetched only when it carries the signature the body route gave it
// (an HMAC of user, message and reference: only a body served with its images allowed holds one, so a URL the
// message writes itself loads nothing) and that message of the user's holds it, as written, among its remote
// image references (trackers excluded). The fetch goes through the outbound
// guard (outbound.ts: https only, public addresses only on every hop, socket pinned to the checked
// address), sends no cookie and no referrer, must start answering within 8 s and end within 15 s, and
// reads at most 10 MiB. At most 6 fetches run at once per user; the rest wait. Only raster images
// recognized by their first bytes are served (never SVG), under the sniffed type.
//
// Images are not resized: `w` only takes part in the cache key and the ETag (no image library in the
// workspace). A small in-memory cache keeps recent images; failures are remembered for 10 minutes.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { deriveKey } from '@plimail/core';
import { remoteImageRefs, splitDarkScheme, withoutCidMarker, withoutInlineMarker } from '@plimail/mime';
import { guardedFetch, type Outbound, OutboundError } from './outbound.ts';

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const IMAGE_TIMEOUT_MS = 15_000;
export const IMAGE_HEADERS_TIMEOUT_MS = 8_000;
export const IMAGE_PER_USER = 6;
export const IMAGE_FAILURE_TTL_MS = 10 * 60_000;
const REFS_TTL_MS = 5 * 60_000;
const REFS_MAX = 200;
const CACHE_MAX_BYTES = 32 * 1024 * 1024;
const FAILURES_MAX = 5000;

export const IMAGE_CACHE_CONTROL = 'private, max-age=2592000, immutable';
export const IMAGE_FAILURE_CACHE_CONTROL = 'private, max-age=600';

/** Headers every image answer (200 and 304) carries besides its type and length. */
export const imageHeaders = (etag: string): Record<string, string> => ({
  'Cache-Control': IMAGE_CACHE_CONTROL,
  ETag: etag,
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
});

/** The signature of one proxy reference of one message, for the user it was served to. */
export type ImageSigner = (messageId: string, reference: string) => string;

const signingKeys = new Map<string, Buffer>();

/** Signs the proxy references served to `userId`, under a key derived from ENCRYPTION_KEY. */
export function imageSigner(encryptionKey: string, userId: string): ImageSigner {
  let key = signingKeys.get(encryptionKey);
  if (!key) {
    key = deriveKey(encryptionKey, 'image-proxy-reference');
    signingKeys.set(encryptionKey, key);
  }
  const k = key;
  return (messageId, reference) =>
    createHmac('sha256', k).update(`${userId}\n${messageId}\n${reference}`).digest('base64url').slice(0, 32);
}

/** True when `given` is the signature of the reference. */
export function imageSignatureValid(
  sign: ImageSigner,
  messageId: string,
  reference: string,
  given: string | undefined,
): boolean {
  if (!given) return false;
  const want = Buffer.from(sign(messageId, reference));
  const got = Buffer.from(given);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The shown width when it is a whole number of pixels from 1 to 4000, else null. */
export function proxyWidth(value: string | undefined): number | null {
  if (value === undefined || !/^\d{1,4}$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= 4000 ? n : null;
}

/** The raster image type from the first bytes, or null. The upstream Content-Type is not trusted. */
export function sniffImageType(b: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 4) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a)
    return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return 'image/gif';
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 12 && ascii(4, 8) === 'ftyp' && ['avif', 'avis'].includes(ascii(8, 12)))
    return 'image/avif';
  if (b.length >= 2 && ascii(0, 2) === 'BM') return 'image/bmp';
  if (b.length >= 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return 'image/x-icon';
  return null;
}

/** The remote image references of a stored body, as served (dark CSS split out) and as stored. */
export function imageRefsOf(storedHtml: string): Map<string, string> {
  const stored = withoutInlineMarker(withoutCidMarker(storedHtml) ?? '');
  const served = splitDarkScheme(stored).html;
  return new Map([...remoteImageRefs(served), ...remoteImageRefs(stored)]);
}

/** A failed image: the HTTP status to answer with. */
export class ImageFailure extends Error {
  override name = 'ImageFailure';
  readonly status: 404 | 413 | 415 | 502;

  constructor(status: ImageFailure['status'], message: string) {
    super(message);
    this.status = status;
  }
}

export type ProxiedImage = { bytes: Uint8Array; type: string };

/** Fetches one remote image under the proxy's rules. Throws ImageFailure. */
export async function fetchImage(outbound: Outbound, reference: string): Promise<ProxiedImage> {
  // Plenty of mail still says http://: the guard fetches https only, so those are tried over https
  // (what every image proxy does) instead of never loading.
  const url = reference.replace(/^http:/i, 'https:');
  let res: Awaited<ReturnType<typeof guardedFetch>>;
  try {
    res = await guardedFetch(outbound, url, {
      method: 'GET',
      headers: {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8',
        'User-Agent': 'Mozilla/5.0 (compatible; Plimail image proxy)',
      },
      headersTimeoutMs: IMAGE_HEADERS_TIMEOUT_MS,
      timeoutMs: IMAGE_TIMEOUT_MS,
    });
  } catch {
    throw new ImageFailure(502, 'fetch failed');
  }
  if (res.status !== 200) {
    res.cancel();
    throw new ImageFailure(res.status === 404 || res.status === 410 ? 404 : 502, `upstream ${res.status}`);
  }
  const declared = (res.headers.get('content-type') ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (declared.includes('svg')) {
    res.cancel();
    throw new ImageFailure(415, 'svg');
  }
  const length = Number(res.headers.get('content-length'));
  if (Number.isFinite(length) && length > IMAGE_MAX_BYTES) {
    res.cancel();
    throw new ImageFailure(413, 'too large');
  }
  let bytes: Uint8Array;
  try {
    bytes = await res.read(IMAGE_MAX_BYTES);
  } catch (err) {
    throw new ImageFailure(
      err instanceof OutboundError && err.reason === 'too_large' ? 413 : 502,
      'body failed',
    );
  }
  const type = sniffImageType(bytes);
  if (!type) throw new ImageFailure(415, 'not a raster image');
  return { bytes, type };
}

/** At most `limit` tasks at once per user; the others wait their turn, in order. */
export class UserLimiter {
  private readonly users = new Map<string, { active: number; waiting: Array<() => void> }>();
  private readonly limit: number;

  constructor(limit = IMAGE_PER_USER) {
    this.limit = limit;
  }

  async run<T>(userId: string, task: () => Promise<T>): Promise<T> {
    let entry = this.users.get(userId);
    if (!entry) {
      entry = { active: 0, waiting: [] };
      this.users.set(userId, entry);
    }
    const e = entry;
    if (e.active >= this.limit) await new Promise<void>((go) => e.waiting.push(go));
    else e.active += 1;
    try {
      return await task();
    } finally {
      const next = e.waiting.shift();
      if (next) next();
      else {
        e.active -= 1;
        if (e.active === 0) this.users.delete(userId);
      }
    }
  }
}

/** What the image route keeps between requests: reference lists, images, failures, in-flight fetches. */
export class ImageProxyState {
  readonly limiter = new UserLimiter();
  private readonly refs = new Map<string, { at: number; refs: Map<string, string> }>();
  private readonly images = new Map<string, ProxiedImage>();
  private imageBytes = 0;
  private readonly failures = new Map<string, { until: number; status: ImageFailure['status'] }>();
  private readonly inflight = new Map<string, Promise<ProxiedImage>>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** A message's references, kept a few minutes: a newsletter's images all arrive together. */
  cachedRefs(key: string): Map<string, string> | null {
    const hit = this.refs.get(key);
    return hit && this.now() - hit.at < REFS_TTL_MS ? hit.refs : null;
  }

  keepRefs(key: string, refs: Map<string, string>): void {
    this.refs.delete(key);
    this.refs.set(key, { at: this.now(), refs });
    if (this.refs.size > REFS_MAX) this.refs.delete(this.refs.keys().next().value as string);
  }

  failure(key: string): ImageFailure['status'] | null {
    const f = this.failures.get(key);
    if (!f) return null;
    if (f.until > this.now()) return f.status;
    this.failures.delete(key);
    return null;
  }

  /** The image from the cache, a fetch already running for it, or a new fetch. Failures are remembered. */
  async load(key: string, fetch: () => Promise<ProxiedImage>): Promise<ProxiedImage> {
    const hit = this.images.get(key);
    if (hit) {
      this.images.delete(key);
      this.images.set(key, hit);
      return hit;
    }
    let running = this.inflight.get(key);
    if (!running) {
      running = fetch().finally(() => this.inflight.delete(key));
      this.inflight.set(key, running);
    }
    try {
      const image = await running;
      this.keep(key, image);
      return image;
    } catch (err) {
      const status = err instanceof ImageFailure ? err.status : 502;
      this.failures.set(key, { until: this.now() + IMAGE_FAILURE_TTL_MS, status });
      if (this.failures.size > FAILURES_MAX)
        this.failures.delete(this.failures.keys().next().value as string);
      throw err instanceof ImageFailure ? err : new ImageFailure(502, 'fetch failed');
    }
  }

  private keep(key: string, image: ProxiedImage): void {
    if (this.images.has(key) || image.bytes.byteLength > CACHE_MAX_BYTES / 8) return;
    this.images.set(key, image);
    this.imageBytes += image.bytes.byteLength;
    while (this.imageBytes > CACHE_MAX_BYTES) {
      const [oldest, img] = this.images.entries().next().value as [string, ProxiedImage];
      this.images.delete(oldest);
      this.imageBytes -= img.bytes.byteLength;
    }
  }
}

/** Cache key and ETag of one image for one user at one width. */
export function imageKey(userId: string, url: string, width: number | null): string {
  return createHash('sha256')
    .update(`${userId}\0${width ?? 0}\0${url}`)
    .digest('hex');
}
