// The three backoff ladders (SPEC.md rule 21). In memory only: a restart clears them.
import { defaultTimings, type Timings } from './constants.ts';

type Ladder = { until: number; failures: number };

export function refusalDelayMs(failures: number, t: Pick<Timings, 'refusalBaseMs' | 'refusalMaxMs'>): number {
  const n = Math.max(1, Math.min(failures, 6));
  return Math.min(t.refusalBaseMs * 2 ** (n - 1), t.refusalMaxMs);
}

export function authDelayMs(failures: number, t: Pick<Timings, 'authBaseMs' | 'authMaxMs'>): number {
  const n = Number.isFinite(failures) && failures >= 1 ? failures : 1;
  return Math.min(t.authBaseMs * 2 ** Math.min(n - 1, 10), t.authMaxMs);
}

/** Wait after the n-th persistent connect attempt since the last stable session. */
export function reconnectDelayMs(
  attempts: number,
  t: Pick<Timings, 'reconnectBaseMs' | 'reconnectMaxMs'>,
): number {
  if (!(attempts >= 2)) return 0;
  return Math.min(t.reconnectBaseMs * 2 ** Math.min(attempts - 2, 20), t.reconnectMaxMs);
}

/**
 * Per account: the live ladder (refusal or auth, sharing one slot) and the secondary ladder
 * (pool grow, background logins), kept apart so a good sync tick does not reset the secondary one.
 */
export class Cooldowns {
  private readonly live = new Map<string, Ladder & { kind: 'refusal' | 'auth' }>();
  private readonly secondary = new Map<string, Ladder>();
  private readonly t: Timings;
  private readonly now: () => number;

  constructor(t: Timings = defaultTimings, now: () => number = Date.now) {
    this.t = t;
    this.now = now;
  }

  /** Arms the refusal ladder; returns the delay. */
  refusal(accountId: string): number {
    const prev = this.live.get(accountId);
    const failures = prev?.kind === 'refusal' ? prev.failures + 1 : 1;
    const delay = refusalDelayMs(failures, this.t);
    this.live.set(accountId, { kind: 'refusal', failures, until: this.now() + delay });
    return delay;
  }

  /** Arms the auth ladder; returns the delay. */
  auth(accountId: string): number {
    const prev = this.live.get(accountId);
    const failures = prev?.kind === 'auth' ? prev.failures + 1 : 1;
    const delay = authDelayMs(failures, this.t);
    this.live.set(accountId, { kind: 'auth', failures, until: this.now() + delay });
    return delay;
  }

  secondaryFailure(accountId: string): number {
    const failures = (this.secondary.get(accountId)?.failures ?? 0) + 1;
    const delay = refusalDelayMs(failures, this.t);
    this.secondary.set(accountId, { failures, until: this.now() + delay });
    return delay;
  }

  /** Until when the live ladder blocks connects and ticks, or 0. */
  liveUntil(accountId: string): number {
    const l = this.live.get(accountId);
    return l && l.until > this.now() ? l.until : 0;
  }

  /** Until when a refused password is not tried again, or 0. */
  authUntil(accountId: string): number {
    return this.live.get(accountId)?.kind === 'auth' ? this.liveUntil(accountId) : 0;
  }

  secondaryUntil(accountId: string): number {
    const s = this.secondary.get(accountId);
    return s && s.until > this.now() ? s.until : 0;
  }

  /** Live OR secondary armed. */
  blockedUntil(accountId: string): number {
    return Math.max(this.liveUntil(accountId), this.secondaryUntil(accountId));
  }

  /** A good live sync resets the live ladder only. */
  clearLive(accountId: string): void {
    this.live.delete(accountId);
  }

  clearSecondary(accountId: string): void {
    this.secondary.delete(accountId);
  }

  /** The user signed in again or edited credentials: start over. */
  clear(accountId: string): void {
    this.live.delete(accountId);
    this.secondary.delete(accountId);
  }
}
