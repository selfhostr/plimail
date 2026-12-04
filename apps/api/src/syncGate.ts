// What the "sync now" button may start. The web can click as often as it likes; this decides what runs: one
// run per key at a time (a call during one joins it), and a cooldown after it ends.
export type GateOutcome = 'started' | 'merged' | 'cooling';

export class SyncGate {
  readonly #running = new Map<string, Promise<void>>();
  readonly #readyAt = new Map<string, number>();
  readonly #cooldownMs: number;
  readonly #now: () => number;

  constructor(cooldownMs: number, now: () => number = Date.now) {
    this.#cooldownMs = cooldownMs;
    this.#now = now;
  }

  /** Starts `run` unless one is under way for `key` or `key` ended less than the cooldown ago. Never throws. */
  request(key: string, run: () => Promise<unknown>, onError?: (err: unknown) => void): GateOutcome {
    if (this.#running.has(key)) return 'merged';
    if (this.#now() < (this.#readyAt.get(key) ?? 0)) return 'cooling';
    const done = (async () => run())()
      .then(
        () => undefined,
        (err) => onError?.(err),
      )
      .finally(() => {
        this.#running.delete(key);
        this.#readyAt.set(key, this.#now() + this.#cooldownMs);
        // the map only holds keys for the cooldown
        if (this.#readyAt.size > 5000) this.#sweep();
      });
    this.#running.set(key, done);
    return 'started';
  }

  /** Resolves when every run under way has ended (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.#running.size) await Promise.all([...this.#running.values()]);
  }

  #sweep(): void {
    const t = this.#now();
    for (const [k, at] of this.#readyAt) if (at <= t) this.#readyAt.delete(k);
  }
}
