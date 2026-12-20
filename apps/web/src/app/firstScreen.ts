// When the first screen is on the page. What the first screen does not need (the other screens' code, the chunks
// of its own parts) is fetched and run after it, not beside it: on a slow device their evaluation keeps the list
// from being drawn. The mail list says so once its rows (or its error, or its empty state) are drawn; a page that
// is not the mail list falls back on a timer (`startFirstScreenClock`).
import { useSyncExternalStore } from 'react';

let ready = false;
let drawn = false;
const waiting = new Set<() => void>();
const listeners = new Set<() => void>();

/** The first screen has been drawn. Safe to call again. */
export function firstScreenReady(): void {
  if (ready) return;
  ready = true;
  // After the frame that draws it; a tab in the background gets no frame, so a timer stands in for it.
  requestAnimationFrame(() => setTimeout(announce, 0));
  setTimeout(announce, 1_000);
}

function announce(): void {
  if (drawn) return;
  drawn = true;
  for (const done of waiting) done();
  waiting.clear();
  for (const l of listeners) l();
}

/** Whatever the page shows first, it counts as drawn after `maxMs`. */
export function startFirstScreenClock(maxMs: number): void {
  setTimeout(firstScreenReady, maxMs);
}

/** Resolves once the first screen is drawn. */
export function whenFirstScreenReady(): Promise<void> {
  return new Promise((resolve) => {
    if (drawn) return resolve();
    waiting.add(resolve);
  });
}

/** True once the first screen is drawn: for a part of it that is code of its own and may arrive after. */
export function useFirstScreenDrawn(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => drawn,
    () => false,
  );
}
