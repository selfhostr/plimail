// Which edges of the working hours the week and day grids have opened to the whole day. It is the session's, not
// a preference: it survives moving between weeks and days (the grids remount), and is gone with the page.
import { useState } from 'react';

export type Edge = 'before' | 'after';
type Open = Record<Edge, boolean>;

let open: Open = { before: false, after: false };

/** Back to both edges folded (the tests, between two screens). */
export function resetEdges(): void {
  open = { before: false, after: false };
}

export function useEdges(): { open: Open; set: (edge: Edge, value: boolean) => void } {
  const [state, setState] = useState<Open>(open);
  return {
    open: state,
    set: (edge, value) => {
      if (open[edge] === value) return;
      open = { ...open, [edge]: value };
      setState(open);
    },
  };
}
