// The size of the floating window of Écrire: dragged from its edges and corners, kept from one window to the next
// (and across reloads, in this browser), within bounds that keep the form usable and the window on the screen.

export type Size = { width: number; height: number };
export type Rect = Size & { left: number; top: number };
/** The side or corner held: n, s, e, w, or two of them. */
export type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const EDGES: readonly Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

/** Below this the recipients, the bar and the footer no longer fit. */
export const MIN_SIZE: Size = { width: 420, height: 360 };
/** Wider than this, lines of text get too long to read. */
export const MAX_SIZE: Size = { width: 1400, height: 1200 };
/** The default, as the stylesheet has it. */
export const DEFAULT_SIZE: Size = { width: 620, height: 700 };

/** Room kept between the window and the edges of the viewport. */
const MARGIN = 16;

const KEY = 'plimail.compose.size';

function limit(n: number, min: number, max: number): number {
  return Math.round(Math.min(Math.max(n, min), Math.max(min, max)));
}

/** Within the bounds, and within a viewport of `view` when given. */
export function clampSize(size: Size, view?: Size): Size {
  const maxW = view ? Math.min(MAX_SIZE.width, view.width - 2 * MARGIN) : MAX_SIZE.width;
  const maxH = view ? Math.min(MAX_SIZE.height, view.height - MARGIN) : MAX_SIZE.height;
  return {
    width: limit(size.width, MIN_SIZE.width, maxW),
    height: limit(size.height, MIN_SIZE.height, maxH),
  };
}

/**
 * The window once its `edge` has moved by (dx, dy) from `start`. The opposite side stays where it was, and the
 * moving side stops at the bounds of the size and at the edge of the viewport.
 */
export function resizeRect(start: Rect, edge: Edge, dx: number, dy: number, view: Size): Rect {
  let { left, top, width, height } = start;
  if (edge.includes('e')) {
    width = limit(start.width + dx, MIN_SIZE.width, Math.min(MAX_SIZE.width, view.width - start.left));
  } else if (edge.includes('w')) {
    width = limit(start.width - dx, MIN_SIZE.width, Math.min(MAX_SIZE.width, start.left + start.width));
    left = start.left + start.width - width;
  }
  if (edge.includes('s')) {
    height = limit(start.height + dy, MIN_SIZE.height, Math.min(MAX_SIZE.height, view.height - start.top));
  } else if (edge.includes('n')) {
    height = limit(start.height - dy, MIN_SIZE.height, Math.min(MAX_SIZE.height, start.top + start.height));
    top = start.top + start.height - height;
  }
  return { left, top, width, height };
}

/** The size last given to a window, or null when none was (the stylesheet's default then applies). */
export function storedSize(): Size | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Size> | null;
    if (!raw || !Number.isFinite(raw.width) || !Number.isFinite(raw.height)) return null;
    return clampSize({ width: raw.width as number, height: raw.height as number });
  } catch {
    return null;
  }
}

export function storeSize(size: Size): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(clampSize(size)));
  } catch {
    // a browser without storage forgets the size at the next reload; the window still works
  }
}

/** The narrowest a folded window's bar gets in the row before the row is full. */
export const BAR_MIN_WIDTH = 160;

/** A window of the row at the bottom right, as `foldToFit` weighs it. */
export type RowItem = {
  key: number;
  /** Its width open; a folded one counts as its bar. */
  width: number;
  minimized: boolean;
  /** When it was last brought forward (store.ts). */
  front: number;
};

/**
 * The windows to fold so that the row fits in `room` pixels: the open ones brought forward longest ago go first,
 * and the one in front always stays open, even alone in too small a room.
 */
export function foldToFit(items: readonly RowItem[], room: number, gap: number): number[] {
  if (!Number.isFinite(room) || items.length === 0) return [];
  const widthOf = (x: RowItem, folded: boolean) => (folded ? BAR_MIN_WIDTH : x.width);
  const folded = new Set(items.filter((x) => x.minimized).map((x) => x.key));
  const need = () =>
    items.reduce((n, x) => n + widthOf(x, folded.has(x.key)), 0) + gap * Math.max(0, items.length - 1);
  const open = items.filter((x) => !x.minimized).sort((a, b) => a.front - b.front);
  const out: number[] = [];
  while (need() > room && open.length > 1) {
    const oldest = open.shift() as RowItem;
    folded.add(oldest.key);
    out.push(oldest.key);
  }
  return out;
}
