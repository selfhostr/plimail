// A lock or a sign-out the server has not heard of yet (no network, often on waking up). It holds in this browser at
// once, on every tab and after a reload, and is sent again until the server answers.
import { useEffect, useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
const notify = () => {
  for (const l of [...listeners]) l();
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab: it writes, this one hears `storage`.
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

function mark(key: string) {
  // Only when the browser stores nothing for this page: then this tab alone knows.
  let memory: string | null = null;
  return {
    get(): string | null {
      try {
        return localStorage.getItem(key) ?? memory;
      } catch {
        return memory;
      }
    },
    set(value: string) {
      try {
        localStorage.setItem(key, value);
      } catch {
        memory = value;
      }
      notify();
    },
    clear() {
      memory = null;
      try {
        localStorage.removeItem(key);
      } catch {}
      notify();
    },
  };
}

export const unfinishedLock = mark('plimail-lock-unfinished');
/** The body of `auth.logout` and the notice of the sign-in page, as JSON. */
export const unfinishedSignOut = mark('plimail-signout-unfinished');

export function useMark(m: typeof unfinishedLock): string | null {
  return useSyncExternalStore(subscribe, m.get, m.get);
}

export const RETRY_MS = 5_000;
/** The longest one try may take: a network just back can swallow a request without an answer. */
export const TRY_MS = 10_000;

/**
 * While `active`: `attempt` now, when the network comes back and every few seconds, one at a time, until it is no
 * longer active. `attempt` is given whether its answer still counts.
 */
export function useRetry(
  active: boolean,
  attempt: (signal: AbortSignal, current: () => boolean) => Promise<void>,
): void {
  useEffect(() => {
    if (!active) return;
    let current = true;
    let running: AbortController | null = null;
    const run = () => {
      if (running) return;
      const ctl = new AbortController();
      running = ctl;
      const limit = setTimeout(() => ctl.abort(), TRY_MS);
      void attempt(ctl.signal, () => current)
        .catch(() => undefined)
        .finally(() => {
          clearTimeout(limit);
          running = null;
        });
    };
    run();
    const timer = setInterval(run, RETRY_MS);
    window.addEventListener('online', run);
    return () => {
      current = false;
      clearInterval(timer);
      window.removeEventListener('online', run);
    };
  }, [active, attempt]);
}
