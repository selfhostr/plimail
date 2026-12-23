// What the week and day grids have unfolded: the edges of the working hours, opened to the whole day, and the
// all-day zone, opened to all its rows. It is the session's, not a preference: it survives moving between weeks and
// days (the grids remount), and is gone with the page.
import { useState } from 'react';

export type Edge = 'before' | 'after';
export type Fold = Edge | 'allDay';
type Open = Record<Fold, boolean>;

const FOLDED: Open = { before: false, after: false, allDay: false };
let open = FOLDED;

/** Back to everything folded (the tests, between two screens). */
export function resetEdges(): void {
  open = FOLDED;
}

export type Edges = { open: Open; set: (fold: Fold, value: boolean) => void };

export function useEdges(): Edges {
  const [state, setState] = useState<Open>(open);
  return {
    open: state,
    set: (fold, value) => {
      if (open[fold] === value) return;
      open = { ...open, [fold]: value };
      setState(open);
    },
  };
}
