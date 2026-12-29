// Where the folder (or favorite) being dragged would land, shown by the left column as a faded row that opens
// at that place. One intent for the whole column: what is shown is what a drop does.
//
// Opening the row moves the rows below it, so another row can come under a pointer that did not move. The shown
// place therefore only changes once the pointer has travelled STEP pixels since the last change: a still pointer
// can never make two places take turns.
import { useSyncExternalStore } from 'react';
import type { DraggedFolder, MoveTarget } from './folderMove.ts';

type Commit = (drag: DraggedFolder | null) => void;

export type DropIntent = { commit: Commit } & (
  | /** Between two siblings (the column's order only): `slot` 0 is above the first one. */
  {
      kind: 'place';
      accountId: string;
      row: string;
      zone: 'before' | 'after';
      parent: string | null;
      slot: number;
    }
  /** Under `target` (null: the top of the account), a move on the server. */
  | { kind: 'into'; accountId: string; row: string; zone: 'into'; target: MoveTarget }
  /** In Favoris, before the favorite `at` (null: last). */
  | { kind: 'favorite'; key: string; at: string | null }
);

export const STEP = 4;

type Point = { clientX: number; clientY: number };

let intent: DropIntent | null = null;
let anchor: { x: number; y: number } | null = null;
const listeners = new Set<() => void>();

const emit = () => {
  for (const l of listeners) l();
};

const identity = (i: DropIntent) =>
  i.kind === 'favorite' ? `${i.key}>${i.at}` : `${i.accountId}>${i.row}>${i.zone}`;

export function offerDrop(next: DropIntent, at: Point) {
  if (intent && identity(intent) === identity(next)) {
    // Same place: only the closure is refreshed.
    intent = next;
    return;
  }
  if (anchor && Math.hypot(at.clientX - anchor.x, at.clientY - anchor.y) < STEP) return;
  intent = next;
  anchor = { x: at.clientX, y: at.clientY };
  emit();
}

/** The pointer is somewhere that takes nothing: the row closes at once. */
export function refuseDrop(at: Point) {
  if (!intent) return;
  intent = null;
  anchor = { x: at.clientX, y: at.clientY };
  emit();
}

/** The drag ended or left the column. */
export function resetDrop() {
  anchor = null;
  if (!intent) return;
  intent = null;
  emit();
}

export function currentDrop(): DropIntent | null {
  return intent;
}

/** `select` must return the same value for the same intent: a primitive, or the intent itself. */
export function useDrop<T>(select: (i: DropIntent | null) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => select(intent),
    () => select(null),
  );
}
