// The small animation of a reaction chip: a new one (or one more person on an emoji) pops and sends a few copies of
// the emoji flying; a removed one fades out. It happens only for what changes while the list is on screen, never
// for the reactions that were already there when it was drawn, and not at all with reduced motion.
import { useEffect, useState } from 'react';
import { prefersReducedMotion } from '../motion/reduced.ts';

export type Chip = { emoji: string; count: number };
export type ChipMotion = 'new' | 'more' | 'less' | 'leaving';
/** How long a burst lasts, and a leaving chip stays: the CSS durations are a little shorter. */
export const BURST_MS = 900;
export const LEAVE_MS = 220;

/** What changed between two lists of chips: the emoji added, the ones with more, the ones with fewer, the ones gone. */
export function diffChips<T extends Chip>(prev: readonly T[], next: readonly T[]) {
  const before = new Map(prev.map((c) => [c.emoji, c.count]));
  const now = new Set(next.map((c) => c.emoji));
  const motion = new Map<string, ChipMotion>();
  for (const c of next) {
    const was = before.get(c.emoji);
    if (was === undefined) motion.set(c.emoji, 'new');
    else if (c.count > was) motion.set(c.emoji, 'more');
    else if (c.count < was) motion.set(c.emoji, 'less');
  }
  const gone = prev.filter((c) => !now.has(c.emoji));
  return { motion, gone };
}

type State<T> = {
  signature: string | null;
  scope: string;
  list: readonly T[] | null;
  moving: ReadonlyMap<string, ChipMotion>;
  gone: readonly T[];
  /** Counts the changes that played, so that each one starts its own timers. */
  played: number;
};

/**
 * The chips to draw: `chips` with, behind them, the ones that just left (`leaving`), and the motion of each emoji
 * that just changed. `chips` is null while the list is not known yet: the first list is only taken as it is. Another
 * `scope` (another mail) is another list: it starts again from its first reading.
 */
export function useChipMotion<T extends Chip>(
  chips: readonly T[] | null,
  scope = '',
): { rows: { chip: T; motion: ChipMotion | undefined }[] } {
  const signature = chips ? chips.map((c) => `${c.emoji}:${c.count}`).join('|') : null;
  const [state, setState] = useState<State<T>>({
    signature,
    scope,
    list: chips,
    moving: new Map(),
    gone: [],
    played: 0,
  });
  // Read again as the list changes, while drawing (as the other lists that animate do), not in an effect.
  if (state.signature !== signature || state.scope !== scope) {
    const baseline = state.scope !== scope || state.list === null || chips === null || prefersReducedMotion();
    if (baseline) {
      setState({ signature, scope, list: chips, moving: new Map(), gone: [], played: state.played });
    } else {
      const change = diffChips(state.list as readonly T[], chips);
      setState({
        signature,
        scope,
        list: chips,
        moving: new Map([...state.moving, ...change.motion]),
        gone: [...state.gone.filter((g) => !chips.some((c) => c.emoji === g.emoji)), ...change.gone],
        played: change.motion.size + change.gone.length > 0 ? state.played + 1 : state.played,
      });
    }
  }
  const { played, gone } = state;
  useEffect(() => {
    if (played === 0) return;
    const timer = setTimeout(() => setState((s) => ({ ...s, moving: new Map() })), BURST_MS);
    return () => clearTimeout(timer);
  }, [played]);
  useEffect(() => {
    if (gone.length === 0) return;
    const timer = setTimeout(() => setState((s) => ({ ...s, gone: [] })), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [gone]);
  const rows = [
    ...(chips ?? []).map((chip) => ({ chip, motion: state.moving.get(chip.emoji) })),
    ...state.gone.map((chip) => ({ chip, motion: 'leaving' as const })),
  ];
  return { rows };
}
