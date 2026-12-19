// The arithmetic of dragging on the grid, in minutes from midnight. The grid is 1 px a minute.
import { DAY_MINUTES } from './zone.ts';

export const SNAP = 15;
/** A click, or a drag shorter than this many pixels, is not a drag. */
export const DRAG_THRESHOLD = 4;
/** The length of an event made by a plain click on the grid. */
export const CLICK_LENGTH = 60;

export function snap(minutes: number, step = SNAP): number {
  return Math.round(minutes / step) * step;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi);
}

/** The slot an empty-grid gesture makes: a click gives an hour from the snapped minute, a drag its span. */
export function slotFromGesture(
  anchor: number,
  current: number,
  moved: boolean,
): { start: number; end: number } {
  if (!moved) {
    const start = clamp(snap(anchor, 30), 0, DAY_MINUTES - CLICK_LENGTH);
    return { start, end: start + CLICK_LENGTH };
  }
  const a = clamp(snap(anchor), 0, DAY_MINUTES);
  const b = clamp(snap(current), 0, DAY_MINUTES);
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  return end - start < SNAP ? { start, end: Math.min(start + SNAP, DAY_MINUTES) } : { start, end };
}

/** A block moved by `dy` minutes keeps its length and stays within the day. */
export function moveSpan(span: { start: number; end: number }, dy: number): { start: number; end: number } {
  const length = span.end - span.start;
  const start = clamp(snap(span.start + dy), 0, DAY_MINUTES - length);
  return { start, end: start + length };
}

/** A block whose bottom edge moved by `dy` minutes is at least one snap step long and ends within the day. */
export function resizeSpan(span: { start: number; end: number }, dy: number): { start: number; end: number } {
  return { start: span.start, end: clamp(snap(span.end + dy), span.start + SNAP, DAY_MINUTES) };
}

/** The column of `columns` (left to right) that `x` falls in; before the first, the first; past the last, the last. */
export function columnAt(columns: { left: number; right: number }[], x: number): number {
  if (columns.length === 0) return -1;
  let found = 0;
  for (const [i, c] of columns.entries()) {
    if (x >= c.left) found = i;
    if (x < c.right) break;
  }
  return found;
}
