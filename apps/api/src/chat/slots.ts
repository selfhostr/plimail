// A bounded number of tasks at once, per user and in all, the others waiting their turn. Unlike `UserLimiter`
// (mail/imageProxy.ts) the place is held until its holder says so, after an answer is really gone for instance, and
// the wait itself is bounded.

export type SlotRules = {
  /** Places of one user, and of all of them. */
  perUser: number;
  total: number;
  waitingPerUser: number;
  /** Longest wait: `acquire` then gives null. Default: as long as it takes. */
  maxWaitMs?: number;
  /** What the holders of one user, and all of them, may weigh together (`acquire`). Default: no bound. */
  userWeight?: number;
  totalWeight?: number;
  /**
   * After `afterMs` of waiting for their own places only, a user is given one more as long as fewer than `below` are
   * taken in all: a client that gives up on a silent server is answered, and the others keep a share.
   */
  overflow?: { afterMs: number; below: number };
};

type Waiting = {
  userId: string;
  weight: number;
  patient: boolean;
  start: (release: () => void) => void;
};

export class Slots {
  private readonly active = new Map<string, { places: number; weight: number }>();
  private total = 0;
  private weight = 0;
  private waiting: Waiting[] = [];
  private readonly rules: SlotRules;

  constructor(rules: SlotRules) {
    this.rules = rules;
  }

  /**
   * A place for the user, once there is one: call what it gives when done (more than once does nothing). Null when the
   * user already has too many waiting, waited `maxWaitMs`, or gave up (`signal`).
   */
  acquire(
    userId: string,
    { signal, weight = 0 }: { signal?: AbortSignal; weight?: number } = {},
  ): Promise<(() => void) | null> {
    if (signal?.aborted) return Promise.resolve(null);
    if (this.free({ userId, weight, patient: false })) return Promise.resolve(this.take(userId, weight));
    if (this.waiting.filter((w) => w.userId === userId).length >= this.rules.waitingPerUser) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      let limit: NodeJS.Timeout | undefined;
      const entry: Waiting = {
        userId,
        weight,
        patient: false,
        start: (release) => {
          clearTimeout(timer);
          clearTimeout(limit);
          signal?.removeEventListener('abort', gone);
          resolve(release);
        },
      };
      const gone = () => {
        clearTimeout(timer);
        clearTimeout(limit);
        signal?.removeEventListener('abort', gone);
        this.waiting = this.waiting.filter((w) => w !== entry);
        resolve(null);
      };
      signal?.addEventListener('abort', gone, { once: true });
      this.waiting.push(entry);
      if (this.rules.maxWaitMs !== undefined) limit = setTimeout(gone, this.rules.maxWaitMs);
      if (this.rules.overflow) {
        timer = setTimeout(() => {
          entry.patient = true;
          this.next();
        }, this.rules.overflow.afterMs);
        timer.unref?.();
      }
    });
  }

  private free(w: Pick<Waiting, 'userId' | 'weight' | 'patient'>): boolean {
    const { perUser, total, userWeight, totalWeight, overflow } = this.rules;
    if (this.total >= total || this.weight + w.weight > (totalWeight ?? Number.POSITIVE_INFINITY))
      return false;
    const mine = this.active.get(w.userId);
    if ((mine?.weight ?? 0) + w.weight > (userWeight ?? Number.POSITIVE_INFINITY)) return false;
    return (mine?.places ?? 0) < perUser || (w.patient && this.total < (overflow?.below ?? 0));
  }

  private take(userId: string, weight: number): () => void {
    const mine = this.active.get(userId) ?? { places: 0, weight: 0 };
    this.active.set(userId, mine);
    mine.places += 1;
    mine.weight += weight;
    this.total += 1;
    this.weight += weight;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.total -= 1;
      this.weight -= weight;
      mine.places -= 1;
      mine.weight -= weight;
      if (mine.places === 0) this.active.delete(userId);
      this.next();
    };
  }

  /** Starts, in their order, the ones there is now a place for: a user at their own limit does not hold the others. */
  private next(): void {
    for (const w of [...this.waiting]) {
      if (this.total >= this.rules.total) return;
      if (!this.free(w)) continue;
      this.waiting = this.waiting.filter((x) => x !== w);
      w.start(this.take(w.userId, w.weight));
    }
  }
}
