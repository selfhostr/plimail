// The small animation of a reaction chip: a new one (or one more person on an emoji) pops and sends a few copies of
// the emoji flying; a removed one fades out. It happens only for what changes while the list is on screen, never
// for the reactions that were already there when it was drawn, and not at all with reduced motion.
import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../motion/reduced.ts';

export type Chip = { emoji: string; count: number };
export type ChipMotion = 'new' | 'more' | 'less' | 'leaving';
/** How long a burst lasts, and a leaving chip stays: the CSS durations are a little shorter. */
export const BURST_MS = 900;
export const LEAVE_MS = 220;

/** What changed between two lists of chips: the emoji added, the ones with more, the ones with fewer, the ones gone. */
export function diffChips(prev: readonly Chip[], next: readonly Chip[]) {
  const before = new Map(prev.map((c) => [c.emoji, c.count]));
  const now = new Map(next.map((c) => [c.emoji, c.count]));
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

/**
 * The chips to draw: `chips` with, behind them, the ones that just left (`leaving`), and the motion of each emoji
 * that just changed. `chips` is null while the list is not known yet: the first list is only taken as it is. Another
 * `scope` (another mail) is another list: it starts again from its first reading.
 */
export function useChipMotion<T extends Chip>(
  chips: readonly T[] | null,
  scope = '',
): { rows: { chip: T; motion: ChipMotion | undefined }[] } {
  const last = useRef<readonly T[] | null>(null);
  const lastScope = useRef(scope);
  if (lastScope.current !== scope) {
    lastScope.current = scope;
    last.current = null;
  }
  const [moving, setMoving] = useState<ReadonlyMap<string, ChipMotion>>(new Map());
  const [gone, setGone] = useState<readonly T[]>([]);
  const signature = chips ? chips.map((c) => `${c.emoji}:${c.count}`).join('|') : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature stands for the list
  useEffect(() => {
    if (!chips) return;
    const previous = last.current;
    last.current = chips;
    if (previous === null || prefersReducedMotion()) return;
    const change = diffChips(previous, chips);
    if (change.motion.size === 0 && change.gone.length === 0) return;
    setMoving((m) => new Map([...m, ...change.motion]));
    setGone((g) => [...g.filter((x) => !chips.some((c) => c.emoji === x.emoji)), ...change.gone]);
    const burst = setTimeout(() => setMoving(new Map()), BURST_MS);
    const leave = change.gone.length > 0 ? setTimeout(() => setGone([]), LEAVE_MS) : null;
    return () => {
      clearTimeout(burst);
      if (leave) clearTimeout(leave);
    };
  }, [signature]);
  const rows = [
    ...(chips ?? []).map((chip) => ({ chip, motion: moving.get(chip.emoji) })),
    ...gone.map((chip) => ({ chip, motion: 'leaving' as const })),
  ];
  return { rows };
}
