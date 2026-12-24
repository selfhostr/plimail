import { FairSlots } from '@plimail/core';
import { TimeoutError } from './errors.ts';

type Waiter = { grant: () => void; timer: ReturnType<typeof setTimeout> | undefined };

/** A FIFO counting semaphore per key (an IMAP host). Empty keys are dropped. */
export class KeyedSemaphore {
  private readonly slots = new Map<string, { held: number; queue: Waiter[] }>();
  private readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  /** Resolves with a release function, which is safe to call twice. */
  acquire(key: string, timeoutMs?: number, timeoutMessage = 'Admission timed out'): Promise<() => void> {
    let s = this.slots.get(key);
    if (!s) {
      s = { held: 0, queue: [] };
      this.slots.set(key, s);
    }
    const slot = s;
    const releaser = () => {
      let done = false;
      return () => {
        if (done) return;
        done = true;
        this.release(key);
      };
    };
    if (slot.held < this.max && slot.queue.length === 0) {
      slot.held++;
      return Promise.resolve(releaser());
    }
    return new Promise((resolve, reject) => {
      const w: Waiter = {
        grant: () => {
          if (w.timer) clearTimeout(w.timer);
          slot.held++;
          resolve(releaser());
        },
        timer: undefined,
      };
      if (timeoutMs !== undefined) {
        w.timer = setTimeout(() => {
          const i = slot.queue.indexOf(w);
          if (i >= 0) slot.queue.splice(i, 1);
          this.dropIfEmpty(key);
          reject(new TimeoutError(timeoutMessage));
        }, timeoutMs);
      }
      slot.queue.push(w);
    });
  }

  async run<T>(key: string, fn: () => Promise<T>, timeoutMs?: number, timeoutMessage?: string): Promise<T> {
    const release = await this.acquire(key, timeoutMs, timeoutMessage);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  inUse(key: string): number {
    return this.slots.get(key)?.held ?? 0;
  }

  waiting(key: string): number {
    return this.slots.get(key)?.queue.length ?? 0;
  }

  private release(key: string): void {
    const s = this.slots.get(key);
    if (!s) return;
    s.held--;
    const next = s.queue.shift();
    if (next) next.grant();
    else this.dropIfEmpty(key);
  }

  private dropIfEmpty(key: string): void {
    const s = this.slots.get(key);
    if (s && s.held === 0 && s.queue.length === 0) this.slots.delete(key);
  }
}

/** Places per key (a server), shared between owners (users): see FairSlots. Empty keys are dropped. */
export class KeyedFairSlots {
  private readonly keys = new Map<string, FairSlots>();
  private readonly opts: { total: number; perOwner: number };

  constructor(opts: { total: number; perOwner: number }) {
    this.opts = opts;
  }

  /** Resolves with a release function, which is safe to call twice. */
  async acquire(key: string, owner: string): Promise<() => void> {
    let slots = this.keys.get(key);
    if (!slots) {
      slots = new FairSlots(this.opts);
      this.keys.set(key, slots);
    }
    const mine = slots;
    const release = await mine.acquire(owner);
    return () => {
      release();
      if (mine.inUse() === 0 && this.keys.get(key) === mine) this.keys.delete(key);
    };
  }

  inUse(key: string): number {
    return this.keys.get(key)?.inUse() ?? 0;
  }

  waiting(key: string, owner: string): number {
    return this.keys.get(key)?.waiting(owner) ?? 0;
  }
}
