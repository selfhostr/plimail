// Whether the `/ws` push is up. While it is, the server tells the page what changed (events, applied in
// live.ts), so what the events keep fresh needs no polling and no refetch on a timer; while it is down, those
// queries go back to the short stale time and to polling, since nothing says when they change.
import { useSyncExternalStore } from 'react';

let up = false;
const listeners = new Set<() => void>();

export function setPushUp(next: boolean) {
  if (up === next) return;
  up = next;
  for (const fn of listeners) fn();
}

export function isPushUp(): boolean {
  return up;
}

export function usePushUp(): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => up,
    () => false,
  );
}

/** How long data that events keep fresh stays fresh while the push is up. */
export const PUSHED_STALE_MS = 10 * 60_000;
/** The same data without the push: the default of the app. */
export const POLLED_STALE_MS = 30_000;

/** `staleTime` of a query that `/ws` events invalidate: long with the push up, short without it. */
export const pushedStale = (): number => (up ? PUSHED_STALE_MS : POLLED_STALE_MS);

/** `refetchInterval` of a query that events keep fresh: none with the push up, `ms` without it. */
export const pollUnlessPushed = (ms: number) => (): number | false => (up ? false : ms);
