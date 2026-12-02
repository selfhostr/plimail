import type { Log } from './app.ts';
import type { RegistrationStore } from './store.ts';

const DAY_MS = 86_400_000;

export type ExpiryOptions = {
  /** A registration neither registered again nor delivered to for this many days is deleted. */
  inactiveDays: number;
  intervalMs?: number;
  now?: () => number;
  log?: Log;
};

/** One pass: deletes the inactive registrations and logs how many. */
export function expireOnce(store: RegistrationStore, opts: ExpiryOptions): number {
  const now = opts.now ?? Date.now;
  const removed = store.expireInactive(now() - opts.inactiveDays * DAY_MS);
  if (removed > 0) {
    opts.log?.('info', 'inactive registrations expired', { removed, inactiveDays: opts.inactiveDays });
  }
  return removed;
}

/**
 * Runs `expireOnce` now, then every `intervalMs` (an hour by default). A device whose endpoint expired gets
 * 404 on the instance's next push, which drops the subscription until the device registers again.
 * Returns the function that stops it.
 */
export function startExpiry(store: RegistrationStore, opts: ExpiryOptions): () => void {
  const run = () => {
    try {
      expireOnce(store, opts);
    } catch (err) {
      opts.log?.('error', 'registration expiry failed', { error: (err as Error).message });
    }
  };
  run();
  const timer = setInterval(run, opts.intervalMs ?? 3_600_000);
  timer.unref();
  return () => clearInterval(timer);
}
