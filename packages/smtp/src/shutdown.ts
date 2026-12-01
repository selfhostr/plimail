import type { HeldSends } from './held.ts';
import type { ScheduledSender } from './scheduled/sender.ts';

// Graceful stop (SIGTERM): held sends are delivered at once and new ones are not held, the scheduled
// sender stops claiming and lets its sends in flight finish. apps/api calls `flushSends` when the
// signal arrives, closes the HTTP server, then `flushHeld` once more with what is left before the
// forced exit (a send request in flight may have held a send after the first flush looked).

export const FORCE_EXIT_MS = 28_000;
export const FLUSH_MS = 25_000;

/** Never rejects. */
export async function flushSends(
  held: HeldSends,
  scheduled: ScheduledSender | null,
  timeoutMs = FLUSH_MS,
): Promise<void> {
  held.beginShutdown();
  await Promise.all([held.flush(timeoutMs).catch(() => 0), scheduled?.stop(timeoutMs).catch(() => {})]);
}

/** The last flush, after the HTTP server closed. Never rejects. */
export async function flushHeld(held: HeldSends, timeoutMs: number): Promise<void> {
  await held.flush(Math.max(0, timeoutMs)).catch(() => 0);
}
