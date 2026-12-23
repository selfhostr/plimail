// Where the Assistant column docks against the window of Écrire it talks about (AssistantDock.tsx). Pure, so that
// the rule is tested without a browser: right of the window when there is room, else left of it, else over its
// right side, inside it (a narrow page, or a window enlarged to the whole page).

export const DOCK_WIDTH = 380;
/** Over the window, the column leaves its header (title and buttons) uncovered. */
const HEADER = 52;
/** A folded window (its bar) is not something to dock against: the column waits, hidden, until it opens again. */
const MIN_HEIGHT = 120;

export type Box = {
  side: 'right' | 'left' | 'over';
  top: number;
  left: number;
  width: number;
  height: number;
  hidden: boolean;
};

type Rect = { left: number; right: number; top: number; bottom: number; width: number; height: number };

export function dockBox(r: Rect, viewportWidth: number, viewportHeight: number): Box {
  const hidden = r.height < MIN_HEIGHT;
  const top = Math.max(0, r.top);
  const height = Math.min(viewportHeight, r.bottom) - top;
  if (r.right + DOCK_WIDTH <= viewportWidth) {
    return { side: 'right', top, left: r.right, width: DOCK_WIDTH, height, hidden };
  }
  if (r.left - DOCK_WIDTH >= 0) {
    return { side: 'left', top, left: r.left - DOCK_WIDTH, width: DOCK_WIDTH, height, hidden };
  }
  const width = Math.min(DOCK_WIDTH, r.width);
  return {
    side: 'over',
    top: top + HEADER,
    left: r.right - width,
    width,
    height: Math.max(0, height - HEADER),
    hidden,
  };
}

export function sameBox(a: Box | null, b: Box | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.side === b.side &&
    a.hidden === b.hidden &&
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}
