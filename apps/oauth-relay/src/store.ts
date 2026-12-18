import { createHash } from 'node:crypto';

export type Provider = 'google' | 'microsoft';
export type Pending = { provider: Provider; origin: string; at: number };

export const STATE_TTL_MS = 10 * 60 * 1000;
export const STATE_RE = /^[A-Za-z0-9_-]{22,64}$/;

/** Only the hash of a state is kept: a memory dump or a log line holds nothing that can be replayed. */
export const hashState = (state: string): string => createHash('sha256').update(state).digest('hex');

/** Pending flows, in memory: a restart drops the flows in progress, nothing more. */
export class StateStore {
  private readonly map = new Map<string, Pending>();
  private readonly now: () => number;
  private readonly max: number;

  constructor(max: number, now: () => number = Date.now) {
    this.max = max;
    this.now = now;
  }

  get size(): number {
    return this.map.size;
  }

  /** 'full' past the cap (after dropping the expired), 'exists' for a known state, else 'ok'. */
  add(state: string, entry: Omit<Pending, 'at'>): 'ok' | 'exists' | 'full' {
    const t = this.now();
    const key = hashState(state);
    const known = this.map.get(key);
    if (known && t - known.at < STATE_TTL_MS) return 'exists';
    if (this.map.size >= this.max) this.sweep(t);
    if (this.map.size >= this.max && !known) return 'full';
    this.map.set(key, { ...entry, at: t });
    return 'ok';
  }

  /** The flow, removed whatever the caller does next: one use. */
  take(state: string): Pending | null {
    const key = hashState(state);
    const p = this.map.get(key);
    if (!p) return null;
    this.map.delete(key);
    return this.now() - p.at < STATE_TTL_MS ? p : null;
  }

  private sweep(t: number): void {
    for (const [k, p] of this.map) if (t - p.at >= STATE_TTL_MS) this.map.delete(k);
  }
}
