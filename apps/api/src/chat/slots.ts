// A bounded number of tasks at once, per user and in all, the others waiting their turn. Unlike `UserLimiter`
// (mail/imageProxy.ts) the place is held until its holder says so, after an answer is really gone for instance, and
// the wait itself is bounded.

type Waiting = { userId: string; start: (release: () => void) => void };

export class Slots {
  private readonly active = new Map<string, number>();
  private total = 0;
  private waiting: Waiting[] = [];
  private readonly opts: { perUser: number; total: number; waitingPerUser: number };

  constructor(opts: { perUser: number; total: number; waitingPerUser: number }) {
    this.opts = opts;
  }

  /**
   * A place for the user, once there is one: call what it gives when done (more than once does nothing). Null when the
   * user already has too many waiting, or gave up (`signal`).
   */
  acquire(userId: string, signal?: AbortSignal): Promise<(() => void) | null> {
    if (signal?.aborted) return Promise.resolve(null);
    if (this.free(userId)) return Promise.resolve(this.take(userId));
    if (this.waiting.filter((w) => w.userId === userId).length >= this.opts.waitingPerUser) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const entry: Waiting = {
        userId,
        start: (release) => {
          signal?.removeEventListener('abort', gone);
          resolve(release);
        },
      };
      const gone = () => {
        this.waiting = this.waiting.filter((w) => w !== entry);
        resolve(null);
      };
      signal?.addEventListener('abort', gone, { once: true });
      this.waiting.push(entry);
    });
  }

  private free(userId: string): boolean {
    return this.total < this.opts.total && (this.active.get(userId) ?? 0) < this.opts.perUser;
  }

  private take(userId: string): () => void {
    this.total += 1;
    this.active.set(userId, (this.active.get(userId) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.total -= 1;
      const left = (this.active.get(userId) ?? 1) - 1;
      if (left > 0) this.active.set(userId, left);
      else this.active.delete(userId);
      this.next();
    };
  }

  /** Starts, in their order, the ones there is now a place for: a user at their own limit does not hold the others. */
  private next(): void {
    for (const w of [...this.waiting]) {
      if (this.total >= this.opts.total) return;
      if (!this.free(w.userId)) continue;
      this.waiting = this.waiting.filter((x) => x !== w);
      w.start(this.take(w.userId));
    }
  }
}
