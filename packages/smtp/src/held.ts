import { randomUUID } from 'node:crypto';
import type { SendContent } from './content.ts';
import type { SendResult } from './deliver.ts';
import type { Log } from './ports.ts';
import { silentLog } from './ports.ts';
import { SEND_MAX_MS } from './transport.ts';

// Undo send (specs/api/mail-send.md, "Undo send" and "Idempotency of a send"). Held sends live in
// process memory (the new backend has no Redis); after a crash a status request therefore answers
// `unknown` ("check Sent") where the old backend could say `lost`, and a graceful stop delivers every
// held send first (flush). Idempotency keys go through `IdempotencyKeys`: in memory here, in Postgres in
// apps/api (send/pgIdempotency.ts), so they outlive a restart.

export const MAX_UNDO_SECONDS = 30;
const STATUS_TTL_MS = 60 * 60 * 1000;

export type HeldStatus =
  /** `awaitingServer`: the mail server has the whole message and has not answered yet. */
  | { status: 'sending'; awaitingServer?: true }
  | { status: 'pending' | 'cancelled' | 'lost' | 'unknown' }
  | { status: 'sent'; result: SendResult }
  | { status: 'failed'; error: string; code?: string };

/** The undo window asked for, in ms: `min(undoSeconds, 30)` s for a positive integer, else 0 (no hold). */
export function holdMs(undoSeconds: unknown): number {
  return Number.isInteger(undoSeconds) && (undoSeconds as number) > 0
    ? Math.min(undoSeconds as number, MAX_UNDO_SECONDS) * 1000
    : 0;
}

type Job = {
  userId: string;
  state: 'pending' | 'sending';
  awaitingServer?: true;
  timer: NodeJS.Timeout | null;
  run: (onAccepted: (early: SendResult) => void, onAwaitingAnswer: () => void) => Promise<SendResult>;
  onCancel?: () => Promise<void> | void;
  promise: Promise<void> | null;
};

type Recorded = { userId: string; status: HeldStatus; until: number };

export type HeldSendsOptions = { now?: () => number; log?: Log };

export class HeldSends {
  private readonly jobs = new Map<string, Job>();
  private readonly finished = new Map<string, Recorded>();
  private shuttingDown = false;
  private readonly now: () => number;
  private readonly log: Log;

  constructor(options: HeldSendsOptions = {}) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? silentLog;
  }

  /**
   * Holds `run` for `delayMs`. `run` gets a callback to call as soon as SMTP accepted: that records
   * `sent` for when the job is gone, while a status request on the live job still reads `sending`
   * until the full result is known. During a shutdown the send starts at once.
   */
  hold(args: { userId: string; delayMs: number; run: Job['run']; onCancel?: Job['onCancel'] }): {
    id: string;
    sendAt: string;
  } {
    const id = randomUUID();
    const sendAt = new Date(this.now() + args.delayMs).toISOString();
    const job: Job = {
      userId: args.userId,
      state: 'pending',
      timer: null,
      run: args.run,
      onCancel: args.onCancel,
      promise: null,
    };
    this.jobs.set(id, job);
    if (this.shuttingDown) this.start(id);
    else {
      job.timer = setTimeout(() => this.start(id), args.delayMs);
      job.timer.unref?.();
    }
    return { id, sendAt };
  }

  private record(userId: string, id: string, status: HeldStatus): void {
    this.finished.set(id, { userId, status, until: this.now() + STATUS_TTL_MS });
    for (const [key, r] of this.finished) {
      if (r.until > this.now()) break;
      this.finished.delete(key);
    }
  }

  private start(id: string): Promise<void> | null {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (job.state !== 'pending') return job.promise;
    job.state = 'sending';
    if (job.timer) clearTimeout(job.timer);
    job.promise = (async () => {
      try {
        const result = await job.run(
          (early) => this.record(job.userId, id, { status: 'sent', result: early }),
          () => {
            job.awaitingServer = true;
          },
        );
        this.record(job.userId, id, { status: 'sent', result });
      } catch (err) {
        const e = err as { publicMessage?: string; publicCode?: string };
        this.record(job.userId, id, {
          status: 'failed',
          error: e?.publicMessage ?? 'Failed to send message. Please try again.',
          ...(e?.publicCode ? { code: e.publicCode } : {}),
        });
      } finally {
        this.jobs.delete(id);
      }
    })();
    return job.promise;
  }

  /** Undo. Cancel and send-now test the same synchronous state: whichever comes first wins. */
  async cancel(
    userId: string,
    id: string,
  ): Promise<{ cancelled: true } | ({ cancelled: false } & HeldStatus)> {
    const job = this.jobs.get(id);
    if (job && job.userId === userId && job.state === 'pending') {
      if (job.timer) clearTimeout(job.timer);
      this.jobs.delete(id);
      this.record(userId, id, { status: 'cancelled' });
      try {
        await job.onCancel?.();
      } catch (err) {
        this.log.warn({ err }, 'held send cancel cleanup failed');
      }
      return { cancelled: true };
    }
    return { cancelled: false, ...this.status(userId, id) };
  }

  /** Skips what is left of the window. */
  sendNow(
    userId: string,
    id: string,
  ): { started: true; status: 'sending' } | ({ started: false } & HeldStatus) {
    const job = this.jobs.get(id);
    if (job && job.userId === userId && job.state === 'pending') {
      this.start(id);
      return { started: true, status: 'sending' };
    }
    return { started: false, ...this.status(userId, id) };
  }

  /** Another user's id, an unknown one or one expired (1 h) is `unknown`, never an error. */
  status(userId: string, id: string): HeldStatus {
    const job = this.jobs.get(id);
    // A live job reads `pending` or `sending` until its bookkeeping is over: the front takes the first
    // `sent` as final and reads the full result from it (Sent folder, refused recipients, Sent copy).
    if (job && job.userId === userId)
      return job.state === 'sending' && job.awaitingServer
        ? { status: 'sending', awaitingServer: true }
        : { status: job.state };
    const r = this.finished.get(id);
    if (!r || r.userId !== userId || r.until <= this.now()) return { status: 'unknown' };
    return r.status;
  }

  /** From now on a new held send starts at once. */
  beginShutdown(): void {
    this.shuttingDown = true;
  }

  /** Delivers every held send now and waits for them, at most `timeoutMs`. Resolves how many. */
  async flush(timeoutMs: number): Promise<number> {
    const running = [...this.jobs.keys()]
      .map((id) => this.start(id))
      .filter((p): p is Promise<void> => p !== null);
    if (!running.length) return 0;
    this.log.info({ count: running.length }, 'delivering held sends before shutdown');
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled(running),
      new Promise<void>((r) => {
        timer = setTimeout(r, timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    return running.length;
  }

  get size(): number {
    return this.jobs.size;
  }
}

/** The answer of a held send, as sent and as replayed with a fresh `remainingMs`. */
export type HeldAnswer = { ok: true; pending: true; pendingId: string; sendAt: string; remainingMs: number };

/**
 * A held answer as kept under its idempotency key. `started` is set when the job begins its delivery: a
 * retry that no longer finds the job (another process, after a crash) then knows whether it may send anew.
 */
export type StoredHeldAnswer = HeldAnswer & { started?: true };

/**
 * A held send whose job is unknown here, never started and this long past its `sendAt` is taken as lost
 * (its process stopped without delivering): a live process, this one or a replica, starts it at `sendAt`.
 */
export const HELD_LOST_AFTER_MS = 60_000;

/** True when `v` is the held answer `pendingId` and its job never started delivering. */
export function isUnstartedHeld(v: IdempotencyValue | null, pendingId: string): boolean {
  return (
    v !== null && typeof v === 'object' && 'pending' in v && v.pendingId === pendingId && v.started !== true
  );
}

/**
 * Kept under a key whose send may have gone out: the body was handed to SMTP and then the connection
 * dropped or timed out without a reply. A retry never sends it again: it gets `409 check_sent`.
 */
export type MaybeSentMark = { ok: false; maybeSent: true };

export const MAYBE_SENT_MARK: MaybeSentMark = { ok: false, maybeSent: true };

export const isMaybeSentMark = (v: IdempotencyValue | null): v is MaybeSentMark =>
  v !== null && typeof v === 'object' && 'maybeSent' in v && v.maybeSent === true;

/** What a key holds: the in-flight marker, the answer to replay, or the "may have been sent" mark. */
export type IdempotencyValue = 'inflight' | SendResult | StoredHeldAnswer | MaybeSentMark;

/** What a key holds, and the content of the send it was used for (null: kept by an older version, or OpenPGP). */
export type IdempotencyEntry = { value: IdempotencyValue; content: SendContent | null };

export type Reserved = 'fresh' | 'again' | false;

type IdemEntry = IdempotencyEntry & { until: number; again: boolean };

/**
 * An in-flight marker lapses after this (a process that died mid-send frees the key). Longer than any send can take:
 * a retry that found its key free while the first one still waits for its server would send the message twice.
 */
export const IDEMPOTENCY_INFLIGHT_TTL_MS = SEND_MAX_MS + 5 * 60 * 1000;
/** An answer is replayed for this long. */
export const IDEMPOTENCY_RESULT_TTL_MS = 24 * 60 * 60 * 1000;
const INFLIGHT_TTL_MS = IDEMPOTENCY_INFLIGHT_TTL_MS;
const RESULT_TTL_MS = IDEMPOTENCY_RESULT_TTL_MS;
/** A key that lapsed is remembered this long, for `reserve` to answer `again`. */
export const IDEMPOTENCY_TRACE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_KEYS = 50_000;

/**
 * Where the `X-Idempotency-Key`s of sends are kept, per user: `IdempotencyCache` (process memory) or, in
 * apps/api, a Postgres table that outlives a restart. `reserve` must be atomic: of two concurrent calls for
 * one key, only one gets true.
 */
export interface IdempotencyKeys {
  entry(userId: string, key: string): IdempotencyEntry | null | Promise<IdempotencyEntry | null>;
  /**
   * Takes the in-flight marker; false when the key is already taken (answer 409). `again` when it was used before, even
   * by a try that lapsed: what became of that one is not known, and the key says so until it is pruned, whatever frees it.
   */
  reserve(userId: string, key: string, content?: SendContent | null): Reserved | Promise<Reserved>;
  /** Replaces the marker by the answer (24 h); the key keeps its content. */
  store(userId: string, key: string, value: Exclude<IdempotencyValue, 'inflight'>): void | Promise<void>;
  release(userId: string, key: string): void | Promise<void>;
  /**
   * Frees the key only while it still holds the never-started held answer `pendingId` (compare and
   * delete): of two concurrent retries of a lost held send, only one gets true and sends it anew.
   */
  releaseLost(userId: string, key: string, pendingId: string): boolean | Promise<boolean>;
}

/**
 * The `X-Idempotency-Key` of a send, per user, in memory. A reservation is taken just before delivery,
 * replaced by the answer (24 h), freed by a failure before delivery or by Undo. A failure that
 * may have delivered the message keeps it, as the "may have been sent" mark (24 h).
 */
export class IdempotencyCache implements IdempotencyKeys {
  private readonly entries = new Map<string, IdemEntry>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** The header value as the spec reads it: a string cut to 128 characters, else none. */
  static key(header: unknown): string | null {
    return typeof header === 'string' && header ? header.slice(0, 128) : null;
  }

  private k(userId: string, key: string) {
    return `${userId}\u0000${key}`;
  }

  get(userId: string, key: string): IdempotencyValue | null {
    return this.entry(userId, key)?.value ?? null;
  }

  entry(userId: string, key: string): IdempotencyEntry | null {
    const e = this.entries.get(this.k(userId, key));
    return e && e.until > this.now() ? { value: e.value, content: e.content } : null;
  }

  /** Takes the in-flight marker; false when the key is already taken (answer 409). */
  reserve(userId: string, key: string, content: SendContent | null = null): Reserved {
    if (this.entry(userId, key)) return false;
    const again = this.entries.has(this.k(userId, key));
    this.set(userId, key, { value: 'inflight', content, again, until: this.now() + INFLIGHT_TTL_MS });
    return again ? 'again' : 'fresh';
  }

  store(userId: string, key: string, value: Exclude<IdempotencyValue, 'inflight'>): void {
    const e = this.entries.get(this.k(userId, key));
    this.set(userId, key, {
      value,
      content: e?.content ?? null,
      again: e?.again ?? false,
      until: this.now() + RESULT_TTL_MS,
    });
  }

  release(userId: string, key: string): void {
    const e = this.entries.get(this.k(userId, key));
    if (e?.again) this.set(userId, key, { ...e, value: 'inflight', content: null, until: this.now() });
    else this.entries.delete(this.k(userId, key));
  }

  releaseLost(userId: string, key: string, pendingId: string): boolean {
    const v = this.get(userId, key);
    if (!isUnstartedHeld(v, pendingId)) return false;
    this.release(userId, key);
    return true;
  }

  private set(userId: string, key: string, entry: IdemEntry): void {
    const k = this.k(userId, key);
    this.entries.delete(k);
    this.entries.set(k, entry);
    // Oldest first: drop those that lapsed long ago, and the oldest ones past the cap.
    for (const [old, e] of this.entries) {
      if (e.until > this.now() - IDEMPOTENCY_TRACE_MS && this.entries.size <= MAX_KEYS) break;
      this.entries.delete(old);
    }
  }
}
