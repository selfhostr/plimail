// Whether the palette and the shortcuts help are shown. Two flags in a tiny store, so that the keyboard
// handler and the dialogs need no shared parent state.
import { useSyncExternalStore } from 'react';

type Layer = 'palette' | 'help' | 'whatsnew';

let open: Layer | null = null;
const listeners = new Set<() => void>();

function set(next: Layer | null) {
  if (next === open) return;
  open = next;
  for (const l of listeners) l();
}

export const showLayer = (layer: Layer) => set(layer);
export const closeLayer = () => set(null);
export const toggleLayer = (layer: Layer) => set(open === layer ? null : layer);
export const openLayer = (): Layer | null => open;

export function useLayer(): Layer | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => open,
    () => null,
  );
}

// Ctrl or ⌘ K pressed before the app frame (the sign-in check, then the frame's own chunk) has mounted: the
// frame's listener does not exist yet, so the press used to vanish. This listener starts with the page; the
// frame takes over once mounted and opens the palette for a press made in the last few seconds.
const EARLY_MS = 5_000;
let frameMounted = false;
let earlyAt = 0;

export const isPaletteKey = (e: KeyboardEvent) =>
  !e.defaultPrevented &&
  !e.isComposing &&
  (e.metaKey || e.ctrlKey) &&
  !e.altKey &&
  !e.shiftKey &&
  e.key.toLowerCase() === 'k';

/** Start listening from the page's first moment; called once, from the entry point. */
export function listenEarlyPaletteKey(): void {
  document.addEventListener('keydown', (e) => {
    if (frameMounted || !isPaletteKey(e)) return;
    e.preventDefault();
    earlyAt = Date.now();
  });
}

/** The frame's mount: from now on its own listener handles the key. True when the key came earlier. */
export function frameReady(now = Date.now()): boolean {
  frameMounted = true;
  const early = earlyAt > 0 && now - earlyAt <= EARLY_MS;
  earlyAt = 0;
  return early;
}

export function frameGone(): void {
  frameMounted = false;
}
