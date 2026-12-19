// The bounded per-account command pool (SPEC.md section 2).
import type { ImapFlow } from 'imapflow';
import { forceClose } from './connect.ts';
import { PoolExhaustedError, ProviderRefusingError, StallError, TimeoutError } from './errors.ts';

type Entry = {
  client: ImapFlow;
  busy: boolean;
  idleTimer?: ReturnType<typeof setTimeout>;
  /** When the idle TTL armed by the last real lease runs out. */
  idleExpiresAt?: number;
};
type Waiter = { wake: () => void; fail: (err: Error) => void; timer: ReturnType<typeof setTimeout> };

export type PoolDeps = {
  /** Opens one pooled (non-IDLE) connection. */
  open: () => Promise<ImapFlow>;
  /** Current ceiling: min(POOL_SIZE, profile.poolSize). */
  cap: () => number;
  /** Until when the secondary ladder (or the live one) refuses new logins, or 0. */
  blockedUntil: () => number;
  onGrowError: (err: unknown) => void;
  onGrowOk: () => void;
  acquireTimeoutMs: number;
  refreshTimeoutMs: number;
  stallTimeoutMs: number;
  /**
   * An unused session is closed cleanly after this long, before the socket idle timeout (imapflow:
   * 5 min) or the server's own limit cuts it with a "Socket timeout" error. Must stay below both.
   */
  idleTtlMs: number;
};

/** How long a retiring session gets to answer LOGOUT before its socket is cut. */
const LOGOUT_GRACE_MS = 2_000;

export type LeaseOptions = {
  /** Body prefetch and the like: leave the last idle session to the user. */
  background?: boolean;
  /** Cut the lease after this much silence on the socket. Off for APPEND, whose upload is invisible. */
  stallTimeout?: boolean;
};

export type EvictOptions = {
  /**
   * Close the sessions in use too, cutting the commands they run: the account stops, the process shuts
   * down, or the server refused its credentials. Otherwise a leased session finishes its command and is
   * closed when it is handed back (or after the stall timeout, if that comes first).
   */
  now?: boolean;
};

export class AccountPool {
  private entries: Entry[] = [];
  /**
   * Sessions an eviction found in use: no longer handed out, closed at release. They still count against
   * the cap until then, so an eviction never lets the account hold more connections than it may.
   */
  private readonly draining = new Map<ImapFlow, ReturnType<typeof setTimeout>>();
  private pending = 0;
  private waiters: Waiter[] = [];
  private generation = 0;
  private readonly d: PoolDeps;

  constructor(deps: PoolDeps) {
    this.d = deps;
  }

  stats(): { size: number; idle: number; waiting: number } {
    return {
      size: this.entries.length + this.draining.size,
      idle: this.entries.filter((e) => !e.busy).length,
      waiting: this.waiters.length,
    };
  }

  async lease<T>(fn: (client: ImapFlow) => Promise<T>, opts: LeaseOptions = {}): Promise<T> {
    const client = await this.acquire(opts.background ?? false);
    const ms = this.d.stallTimeoutMs;
    let stalled = false;
    let stop = () => {};
    const stall = new Promise<never>((_, reject) => {
      if (opts.stallTimeout === false) return;
      stop = watchSilence(client, ms, () => {
        stalled = true;
        forceClose(client);
        reject(new StallError(ms));
      });
    });
    try {
      const result = await Promise.race([fn(client), stall]);
      this.release(client);
      return result;
    } catch (err) {
      // never hand a session that failed a command to the next caller
      this.release(client, true);
      throw stalled ? new StallError(ms) : err;
    } finally {
      stop();
    }
  }

  /**
   * Runs `fn` on a session that is already idle, for checks that must cost no connection of their own
   * (the IDLE deafness probe, SPEC rule 37a): never logs in, never waits, never takes a session a caller
   * is queued for, and leaves the session's idle TTL where the last real lease put it, so the check
   * alone never keeps a session open. Null when no session is idle; a failed `fn` closes the session, and so
   * does one still running after `timeoutMs` (a TimeoutError with `message`): left busy, it would hold the
   * session until the socket timeout.
   */
  async withIdle<T>(
    fn: (client: ImapFlow) => Promise<T>,
    opts: { timeoutMs?: number; message?: string } = {},
  ): Promise<{ value: T } | null> {
    for (;;) {
      if (this.waiters.length > 0) return null;
      const entry = this.entries.find((e) => !e.busy && e.client.usable);
      if (!entry) return null;
      entry.busy = true;
      const expiresAt = entry.idleExpiresAt;
      clearTimeout(entry.idleTimer);
      if (!(await this.refresh(entry))) continue;
      let value: T;
      try {
        value =
          opts.timeoutMs === undefined
            ? await fn(entry.client)
            : await withTimeout(fn(entry.client), opts.timeoutMs, opts.message ?? 'Pooled command timed out');
      } catch (err) {
        this.release(entry.client, true);
        throw err;
      }
      if (!this.entries.includes(entry)) this.release(entry.client, true);
      else if (!entry.client.usable) this.remove(entry.client);
      else {
        entry.busy = false;
        if (expiresAt === undefined) this.armIdle(entry);
        else this.armIdle(entry, Math.max(0, expiresAt - Date.now()));
        this.wakeOne();
      }
      return { value };
    }
  }

  async acquire(background = false): Promise<ImapFlow> {
    const deadline = Date.now() + this.d.acquireTimeoutMs;
    const gen = this.generation;
    let queued = false;
    // FIFO: a newcomer does not overtake callers already waiting
    if (this.waiters.length > 0) {
      await this.wait(deadline, false);
      queued = true;
    }
    for (;;) {
      if (gen !== this.generation) throw new Error('IMAP pool evicted');
      const client = await this.tryTake(background);
      if (gen !== this.generation) {
        // evicted while connecting or refreshing: the session is no longer ours to hand out
        if (client) this.release(client, true);
        throw new Error('IMAP pool evicted');
      }
      if (client) {
        if (queued) this.wakeOne();
        return client;
      }
      await this.wait(deadline, queued);
      queued = true;
    }
  }

  /**
   * Opens one idle session ahead of the first command. Only into an empty pool and never queued:
   * a prewarm that waited would take a released session away from a real caller.
   */
  async prewarm(): Promise<void> {
    if (
      this.entries.length + this.draining.size + this.pending > 0 ||
      this.d.cap() < 1 ||
      this.d.blockedUntil() > 0
    )
      return;
    this.release(await this.grow());
  }

  /** Back to the pool, or closed when broken, dead or no longer ours (an evicted session among them). */
  release(client: ImapFlow, broken = false): void {
    const entry = this.entries.find((e) => e.client === client);
    if (!entry) {
      const drained = this.undrain(client);
      forceClose(client);
      if (drained) this.wakeOne();
      return;
    }
    if (broken || !client.usable) this.remove(client);
    else {
      entry.busy = false;
      this.armIdle(entry);
      this.wakeOne();
    }
  }

  /**
   * A new generation: idle sessions are closed now, sessions in use are closed when released (SPEC rule 15),
   * or now with `now`. Every waiter is rejected, and an acquire under way gets no session of the old one.
   */
  evict(reason = 'IMAP pool evicted', opts: EvictOptions = {}): void {
    this.generation++;
    const entries = this.entries;
    this.entries = [];
    for (const e of entries) {
      clearTimeout(e.idleTimer);
      if (e.busy && !opts.now && e.client.usable) this.drain(e.client);
      else forceClose(e.client);
    }
    if (opts.now) {
      for (const client of [...this.draining.keys()]) {
        this.undrain(client);
        forceClose(client);
      }
    }
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer);
      w.fail(new Error(reason));
    }
  }

  private async tryTake(background: boolean): Promise<ImapFlow | null> {
    for (;;) {
      const idle = this.entries.filter((e) => !e.busy && e.client.usable);
      const canGrow = this.entries.length + this.draining.size + this.pending < this.d.cap();
      const blockedUntil = this.d.blockedUntil();
      let pick: Entry | undefined;
      if (!background || idle.length >= 2) pick = idle[0];
      else if (idle.length === 1 && (!canGrow || blockedUntil > 0)) pick = idle[0];
      if (pick) {
        pick.busy = true;
        clearTimeout(pick.idleTimer);
        if (await this.refresh(pick)) return pick.client;
        continue;
      }
      if (!canGrow) return null;
      // reusing an idle session is fine while the provider refuses; a new login is not
      if (blockedUntil > 0) throw new ProviderRefusingError(blockedUntil);
      return this.grow();
    }
  }

  /**
   * Some servers (Yahoo) report no change to a selected mailbox until poked, so STATUS and STORE
   * would act on a frozen view. A session that fails the NOOP is dropped. imapflow's noop() resolves
   * even when the server answers BYE and closes (Dovecot does, once another session renamed or deleted
   * the selected mailbox): only `usable` says the session survived.
   */
  private async refresh(entry: Entry): Promise<boolean> {
    if (!entry.client.mailbox) return true;
    try {
      await withTimeout(entry.client.noop(), this.d.refreshTimeoutMs, 'Pool NOOP refresh timed out');
      if (entry.client.usable) return true;
      this.remove(entry.client);
      return false;
    } catch {
      this.remove(entry.client);
      return false;
    }
  }

  private async grow(): Promise<ImapFlow> {
    const gen = this.generation;
    this.pending++;
    let client: ImapFlow;
    try {
      client = await this.d.open();
    } catch (err) {
      this.d.onGrowError(err);
      // the slot this grow reserved is free again for a waiter
      this.wakeOne();
      throw err;
    } finally {
      this.pending--;
    }
    if (gen !== this.generation) {
      forceClose(client);
      throw new Error('IMAP pool evicted');
    }
    this.entries.push({ client, busy: true });
    client.on('close', () => this.remove(client));
    this.d.onGrowOk();
    return client;
  }

  /** Out of the pool (or of the evicted sessions) and closed; its slot goes to a waiter. */
  private remove(client: ImapFlow): void {
    const i = this.entries.findIndex((e) => e.client === client);
    if (i >= 0) {
      clearTimeout(this.entries[i]?.idleTimer);
      this.entries.splice(i, 1);
    } else if (!this.undrain(client)) return;
    forceClose(client);
    this.wakeOne();
  }

  /**
   * An evicted session still in use. Its command may hang on a dead server with the stall watchdog off
   * (APPEND): it is cut after the stall timeout at the latest, as the eviction would have cut it at once.
   */
  private drain(client: ImapFlow): void {
    const timer = setTimeout(() => this.remove(client), this.d.stallTimeoutMs);
    timer.unref?.();
    this.draining.set(client, timer);
  }

  private undrain(client: ImapFlow): boolean {
    const timer = this.draining.get(client);
    if (timer === undefined) return false;
    clearTimeout(timer);
    this.draining.delete(client);
    return true;
  }

  private armIdle(entry: Entry, ms = this.d.idleTtlMs): void {
    clearTimeout(entry.idleTimer);
    if (this.d.idleTtlMs <= 0) return;
    entry.idleExpiresAt = Date.now() + ms;
    entry.idleTimer = setTimeout(() => this.retire(entry), ms);
    entry.idleTimer.unref?.();
  }

  /** Idle too long: leave the pool and close with a LOGOUT, cutting the socket if it does not answer. */
  private retire(entry: Entry): void {
    if (entry.busy) return;
    const i = this.entries.indexOf(entry);
    if (i < 0) return;
    this.entries.splice(i, 1);
    const client = entry.client;
    const cut = setTimeout(() => forceClose(client), LOGOUT_GRACE_MS);
    cut.unref?.();
    client
      .logout()
      .catch(() => {})
      .finally(() => {
        clearTimeout(cut);
        forceClose(client);
      });
  }

  private wakeOne(): void {
    const w = this.waiters.shift();
    if (!w) return;
    clearTimeout(w.timer);
    w.wake();
  }

  private wait(deadline: number, atHead: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const w: Waiter = {
        wake: resolve,
        fail: reject,
        timer: setTimeout(
          () => {
            const i = this.waiters.indexOf(w);
            if (i >= 0) this.waiters.splice(i, 1);
            reject(new PoolExhaustedError());
          },
          Math.max(0, deadline - Date.now()),
        ),
      };
      if (atHead) this.waiters.unshift(w);
      else this.waiters.push(w);
    });
  }
}

/** Calls onSilence once nothing was sent or received for `ms`. Returns the stop function. */
export function watchSilence(client: ImapFlow, ms: number, onSilence: () => void): () => void {
  const bytes = () => {
    const s = client.stats();
    return s.sent + s.received;
  };
  let last = bytes();
  let lastAt = Date.now();
  const timer = setInterval(
    () => {
      const now = bytes();
      if (now !== last) {
        last = now;
        lastAt = Date.now();
      } else if (Date.now() - lastAt >= ms) {
        clearInterval(timer);
        onSilence();
      }
    },
    Math.max(10, Math.min(1000, Math.floor(ms / 4))),
  );
  return () => clearInterval(timer);
}

export async function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
