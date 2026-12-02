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
