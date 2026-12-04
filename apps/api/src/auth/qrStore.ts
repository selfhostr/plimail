// QR sign-in requests (specs/api/auth.md#qr-sign-in), in memory: one API process, as the rate limits. Codes,
// ids and challenges are kept only as SHA-256. A finished request stays 30 s (so the clients read why it ended)
// and is then forgotten. Each request has at most one waiting long-poll; a state change wakes it.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const PAIR_CLAIM_MS = 60 * 1000;
export const PAIR_DECIDE_MS = 120 * 1000;
export const LOGIN_MS = 120 * 1000;
export const LOGIN_COMPLETE_MS = 30 * 1000;
export const ENDED_KEPT_MS = 30 * 1000;
/** Open (and recently ended) requests per flow: flow B spam cannot block pairing, and the reverse. */
export const MAX_OPEN = 50_000;
/**
 * Open (and recently ended) sign-in requests (flow B) from one source (an IPv4 address or an IPv6 /48): the
 * instance cap then takes 5 000 sources to reach, not a few hundred.
 */
export const MAX_OPEN_PER_SOURCE = 10;
export const MAX_VERIFIER_FAILURES = 5;
export const MAX_WAIT_S = 25;

export const QR_RANDOM_RE = /^[A-Za-z0-9_-]{43}$/;
export const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** 32 random bytes, base64url (43 characters). */
export const qrRandom = (): string => randomBytes(32).toString('base64url');

/** RFC 7636 S256: base64url of SHA-256 of the verifier, compared in constant time. */
export function verifierMatches(verifier: string, challenge: string): boolean {
  const got = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const want = Buffer.from(challenge);
  return got.length === want.length && timingSafeEqual(got, want);
}

export type Requester = { ip: string | null; userAgent: string | null };

export type PairStatus = 'waiting' | 'claimed' | 'approved' | 'completed' | 'denied' | 'expired';
export type PairReason = 'denied' | 'contested' | 'too_many_attempts' | 'replaced';

export type Pairing = {
  kind: 'pair';
  id: string;
  userId: string;
  /** Hash of the session (or device) that created it: only that one sees and decides it. */
  owner: string;
  status: PairStatus;
  reason: PairReason | null;
  createdAt: number;
  expiresAt: number;
  endedAt: number | null;
  challenge: string | null;
  device: { name: string; platform: string; claimedAt: number; requester: Requester } | null;
  /** The approving session's epoch: the token is issued under it. */
  epoch: number | null;
  failures: number;
};

export type LoginStatus = 'waiting' | 'scanned' | 'approved' | 'completed' | 'denied' | 'expired';

export type LoginRequest = {
  kind: 'login';
  id: string;
  status: LoginStatus;
  createdAt: number;
  expiresAt: number;
  endedAt: number | null;
  challenge: string;
  requester: Requester;
  /** Set by the first scan: the user and the session (or device) that alone may decide. */
  userId: string | null;
  owner: string | null;
  approverIp: string | null;
  epoch: number | null;
  failures: number;
};

type Entry = Pairing | LoginRequest;

const ACTIVE = new Set(['waiting', 'claimed', 'scanned', 'approved']);

export const isActive = (e: Entry): boolean => ACTIVE.has(e.status);

/** The opaque owner key of a session id (`device:<id>` for a device token). */
export const ownerKey = (sessionId: string): string => sha256(`owner:${sessionId}`);

export class QrStore {
  readonly #now: () => number;
  readonly #entries = new Map<string, Entry>();
  /** sha256(code) -> sha256(pairing id), and back. */
  readonly #codes = new Map<string, string>();
  readonly #codeOf = new Map<string, string>();
  readonly #count = { pair: 0, login: 0 };
  /** Entry key -> source of a sign-in request, and the count per source. */
  readonly #sourceOf = new Map<string, string>();
  readonly #bySource = new Map<string, number>();
  readonly #waiters = new Map<string, () => void>();

  constructor(now: () => number) {
    this.#now = now;
  }

  get size(): number {
    return this.#entries.size;
  }

  /** Drops what was forgotten; true when the flow has room for one more. */
  hasRoom(kind: 'pair' | 'login'): boolean {
    this.prune();
    return this.#count[kind] < MAX_OPEN;
  }

  /** Drops what was forgotten; true when `source` may open one more sign-in request. */
  sourceHasRoom(source: string): boolean {
    this.prune();
    return (this.#bySource.get(source) ?? 0) < MAX_OPEN_PER_SOURCE;
  }

  prune(): void {
    for (const [k, e] of this.#entries) if (this.#forgotten(e)) this.#drop(k, e);
  }

  addPairing(p: Omit<Pairing, 'id'>, code: string, id: string): Pairing {
    const entry = { ...p, id } as Pairing;
    const key = sha256(`pair:${id}`);
    this.#entries.set(key, entry);
    this.#codes.set(sha256(code), key);
    this.#codeOf.set(key, sha256(code));
    this.#count.pair++;
    return entry;
  }

  addLogin(r: Omit<LoginRequest, 'id'>, id: string, source?: string): LoginRequest {
    const entry = { ...r, id } as LoginRequest;
    const key = sha256(`login:${id}`);
    this.#entries.set(key, entry);
    this.#count.login++;
    if (source !== undefined) {
      this.#sourceOf.set(key, source);
      this.#bySource.set(source, (this.#bySource.get(source) ?? 0) + 1);
    }
    return entry;
  }

  pairing(id: string): Pairing | null {
    return this.#lookup(`pair:${id}`) as Pairing | null;
  }

  pairingByCode(code: string): Pairing | null {
    const key = this.#codes.get(sha256(code));
    if (!key) return null;
    const e = this.#entries.get(key);
    return e ? (this.#fresh(key, e) as Pairing | null) : null;
  }

  login(id: string): LoginRequest | null {
    return this.#lookup(`login:${id}`) as LoginRequest | null;
  }

  /** The user's open pairings created by `owner`. */
  pairingsOf(owner: string): Pairing[] {
    const out: Pairing[] = [];
    for (const [k, e] of this.#entries) {
      const f = this.#fresh(k, e);
      if (f?.kind === 'pair' && f.owner === owner && isActive(f)) out.push(f);
    }
    return out;
  }

  /** Ends an entry (denied, expired, completed): it answers its final state for 30 s, then is forgotten. */
  end(e: Entry, status: 'denied' | 'expired' | 'completed', reason: PairReason | null = null): void {
    e.status = status;
    e.endedAt = this.#now();
    if (e.kind === 'pair') e.reason = reason;
    this.wake(e);
  }

  /** Forgets an entry now. */
  forget(e: Entry): void {
    const key = sha256(`${e.kind}:${e.id}`);
    this.#drop(key, e);
  }

  /** Wakes the waiting long-poll of an entry. */
  wake(e: Entry): void {
    const key = sha256(`${e.kind}:${e.id}`);
    const w = this.#waiters.get(key);
    if (w) {
      this.#waiters.delete(key);
      w();
    }
  }

  /**
   * Waits up to `seconds` for a change of the entry (a `wake`). A newer waiter of the same entry answers the
   * older one at once.
   */
  wait(e: Entry, seconds: number): Promise<void> {
    if (seconds <= 0) return Promise.resolve();
    const key = sha256(`${e.kind}:${e.id}`);
    this.#waiters.get(key)?.();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        if (this.#waiters.get(key) === done) this.#waiters.delete(key);
        resolve();
      };
      const timer = setTimeout(done, Math.min(seconds, MAX_WAIT_S) * 1000);
      timer.unref?.();
      this.#waiters.set(key, done);
    });
  }

  #lookup(raw: string): Entry | null {
    const key = sha256(raw);
    const e = this.#entries.get(key);
    return e ? this.#fresh(key, e) : null;
  }

  /** The entry with its expiry applied, or null once forgotten. */
  #fresh(key: string, e: Entry): Entry | null {
    if (isActive(e) && this.#now() >= e.expiresAt) {
      e.status = 'expired';
      e.endedAt = e.expiresAt;
      this.wake(e);
    }
    if (this.#forgotten(e)) {
      this.#drop(key, e);
      return null;
    }
    return e;
  }

  #forgotten(e: Entry): boolean {
    const t = this.#now();
    const ended = e.endedAt ?? (isActive(e) && t >= e.expiresAt ? e.expiresAt : null);
    return ended !== null && t >= ended + ENDED_KEPT_MS;
  }

  #drop(key: string, e: Entry): void {
    this.wake(e);
    if (!this.#entries.delete(key)) return;
    this.#count[e.kind]--;
    const source = this.#sourceOf.get(key);
    if (source !== undefined) {
      this.#sourceOf.delete(key);
      const left = (this.#bySource.get(source) ?? 1) - 1;
      if (left > 0) this.#bySource.set(source, left);
      else this.#bySource.delete(source);
    }
    const code = this.#codeOf.get(key);
    if (code !== undefined) {
      this.#codes.delete(code);
      this.#codeOf.delete(key);
    }
  }
}

/** Browser and system names from a `User-Agent`, for the approval screen. Null when not recognised. */
export function describeUserAgent(ua: string | null): { browser: string | null; os: string | null } {
  if (!ua) return { browser: null, os: null };
  const v = (re: RegExp) => re.exec(ua)?.[1]?.split('.')[0];
  let browser: string | null = null;
  const named: [RegExp, string][] = [
    [/Edg(?:e|A|iOS)?\/([\d.]+)/, 'Edge'],
    [/OPR\/([\d.]+)/, 'Opera'],
    [/SamsungBrowser\/([\d.]+)/, 'Samsung Internet'],
    [/Vivaldi\/([\d.]+)/, 'Vivaldi'],
    [/(?:Firefox|FxiOS)\/([\d.]+)/, 'Firefox'],
    [/(?:Chrome|CriOS)\/([\d.]+)/, 'Chrome'],
    [/Version\/([\d.]+).*Safari\//, 'Safari'],
    [/Plimail(?:App)?\/([\d.]+)/, 'Plimail app'],
  ];
  for (const [re, name] of named) {
    const version = v(re);
    if (version) {
      browser = `${name} ${version}`;
      break;
    }
  }
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /iPhone|iPad|iPod/.test(ua)
      ? 'iOS'
      : /Mac OS X|Macintosh/.test(ua)
        ? 'macOS'
        : /Android/.test(ua)
          ? 'Android'
          : /CrOS/.test(ua)
            ? 'ChromeOS'
            : /Linux|X11/.test(ua)
              ? 'Linux'
              : null;
  return { browser, os };
}
