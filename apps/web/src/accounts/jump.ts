// `g` then `1`…`9`: jump to the nth account (in the order of the left column), landing on its inbox.

/** How long the `g` waits for its digit. */
export const JUMP_WINDOW_MS = 1500;

export type JumpKey = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
};

export type JumpState = { armedAt: number | null };

/**
 * One key press of the sequence. Returns the new state and, when a digit completes it, the 1-based number.
 * Any other key disarms: `g` then `j` is not a jump.
 */
export function jumpStep(state: JumpState, e: JumpKey, now: number): { state: JumpState; jump?: number } {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return { state: { armedAt: null } };
  if (e.key === 'g' && !e.shiftKey) return { state: { armedAt: now } };
  const armed = state.armedAt !== null && now - state.armedAt <= JUMP_WINDOW_MS;
  if (armed && /^[1-9]$/.test(e.key)) return { state: { armedAt: null }, jump: Number(e.key) };
  return { state: { armedAt: null } };
}
