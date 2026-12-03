// Gravatar through the server, so the browser never contacts it (specs/api/contacts.md#contactsgravatar).
import { createHash } from 'node:crypto';
import { readBounded } from '../boundedBody.ts';

const HIT_TTL_MS = 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_ENTRIES = 2000;
const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 6000;

type Entry = { expires: number; image: { type: string; bytes: Buffer } | null };

export type GravatarResult = { status: 200; type: string; bytes: Buffer } | { status: 400 | 404 | 429 | 502 };

export type PublicFetch = (url: string, init?: RequestInit) => Promise<Response>;

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class GravatarProxy {
  readonly #cache = new Map<string, Entry>();
  readonly #fetch: PublicFetch;
  readonly #now: () => number;

  constructor(fetch: PublicFetch, now: () => number = Date.now) {
    this.#fetch = fetch;
    this.#now = now;
  }

  #remember(hash: string, entry: Entry): void {
    if (this.#cache.size >= MAX_ENTRIES) {
      const oldest = this.#cache.keys().next().value;
      if (oldest !== undefined) this.#cache.delete(oldest);
    }
    this.#cache.set(hash, entry);
  }

  /** `mayFetch` is asked only on a cache miss, before going out: false answers 429 (the caller's budget). */
  async lookup(rawEmail: string, mayFetch: () => boolean = () => true): Promise<GravatarResult> {
    const email = rawEmail.trim().toLowerCase();
    if (!email || email.length > 254 || !EMAIL_SHAPE.test(email)) return { status: 400 };
    const hash = createHash('sha256').update(email).digest('hex');
    const now = this.#now();
    const hit = this.#cache.get(hash);
    if (hit && hit.expires > now) return hit.image ? { status: 200, ...hit.image } : { status: 404 };
    if (!mayFetch()) return { status: 429 };
    try {
      // d=404: Gravatar answers 404 when the address has none, and the front falls back to initials.
      const res = await this.#fetch(`https://www.gravatar.com/avatar/${hash}?d=404&s=80&r=g`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'User-Agent': 'Plimail/1.0' },
      });
      if (res.status === 404) {
        this.#remember(hash, { expires: now + MISS_TTL_MS, image: null });
        return { status: 404 };
      }
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || !type.startsWith('image/')) return { status: 502 };
      const bytes = await readBounded(res, MAX_BYTES);
      if (bytes.length === 0 || bytes.length > MAX_BYTES) return { status: 502 };
      this.#remember(hash, { expires: now + HIT_TTL_MS, image: { type, bytes } });
      return { status: 200, type, bytes };
    } catch {
      return { status: 502 };
    }
  }
}
