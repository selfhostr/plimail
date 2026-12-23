// What a chip shows while its motion plays: a few small copies of the emoji flying off. Drawn only for the moment
// of the motion, so fifty chips at rest carry nothing.
import s from './burst.module.css';
import type { ChipMotion } from './motion.ts';

const DIRECTIONS = [
  [-26, -30],
  [-8, -38],
  [12, -36],
  [28, -26],
  [-20, -14],
  [22, -12],
] as const;

export default function Burst({ emoji, motion }: { emoji: string; motion: ChipMotion | undefined }) {
  if (motion !== 'new' && motion !== 'more') return null;
  const copies = motion === 'new' ? DIRECTIONS : DIRECTIONS.slice(0, 3);
  return (
    <span className={s.burst} aria-hidden="true">
      {copies.map(([x, y]) => (
        <span
          key={`${x}:${y}`}
          className={s.spark}
          style={{ '--x': `${x}px`, '--y': `${y}px` } as React.CSSProperties}
        >
          {emoji}
        </span>
      ))}
    </span>
  );
}
