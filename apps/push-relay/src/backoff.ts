import type { Delivery, DeliveryResult, Provider } from './providers/types.ts';
import type { Registration } from './store.ts';

export type Backoff = {
  /** Tries in all, the first one included. */
  attempts: number;
  baseMs: number;
  /** No single wait is longer; a Retry-After above it is not waited for and goes back to the sender. */
  maxMs: number;
  /** No retry starts once this much time has gone since the first try: the instance is waiting on the answer. */
  budgetMs: number;
};

export const DEFAULT_BACKOFF: Backoff = { attempts: 3, baseMs: 500, maxMs: 4000, budgetMs: 15_000 };

export type BackoffDeps = {
  backoff: Backoff;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
};

/**
 * Sends once, then again on a retryable failure (429, 5xx, a network error, an expired provider token)
 * after an exponential wait with jitter: base·2^n, at least half of it, capped at `maxMs`. A provider's
 * Retry-After wins when it is longer. Gone devices and other refusals are returned at once.
 */
export async function sendWithBackoff(
  provider: Provider,
  reg: Registration,
  delivery: Delivery,
  deps: BackoffDeps,
): Promise<DeliveryResult & { attempts: number }> {
  const { backoff, now, sleep, random } = deps;
  const start = now();
  for (let attempt = 1; ; attempt++) {
    let result: DeliveryResult;
    try {
      result = await provider.send(reg, delivery);
    } catch (err) {
      result = { ok: false, gone: false, retryable: true, reason: (err as Error).message };
    }
    if (result.ok || !result.retryable || attempt >= backoff.attempts)
      return { ...result, attempts: attempt };
    const exp = Math.min(backoff.maxMs, backoff.baseMs * 2 ** (attempt - 1));
    const wait = Math.max(Math.round(exp / 2 + (random() * exp) / 2), result.retryAfterMs ?? 0);
    if (wait > backoff.maxMs || now() - start + wait > backoff.budgetMs)
      return { ...result, attempts: attempt };
    await sleep(wait);
  }
}
