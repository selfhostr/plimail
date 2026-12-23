// A message of emoji alone, drawn large. When it arrives, and when it is clicked, each emoji plays its animation once
// or twice and stops (an animated picture that ends on its last frame, or a short CSS movement when there is no
// file), so that nothing moves in the list the rest of the time. With reduced motion nothing moves.
import { cx } from '@plimail/ui';
import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../motion/reduced.ts';
import { type Animation, animationOf, decoded, TURNS } from './animated.ts';
import s from './BigEmoji.module.css';
import type { EmojiOnly } from './emojiOnly.ts';

/** How long the CSS movement of an emoji without a file lasts. */
const MOVE_MS = 900;

/** The CSS movement that suits an emoji with no file: hearts beat, laughter shakes, the rest bounces. */
export function moveOf(glyph: string): 'beat' | 'shake' | 'bounce' {
  if (/[❤🧡💛💚💙💜🖤🤍🤎💕💞💓💗💖💘💝]/u.test(glyph)) return 'beat';
  if (/[😂🤣😆😹]/u.test(glyph)) return 'shake';
  return 'bounce';
}

function Glyph({ glyph, size, fresh }: { glyph: string; size: EmojiOnly['size']; fresh: boolean }) {
  const [run, setRun] = useState<{ n: number; file: Animation | null } | null>(null);
  const turns = useRef(0);
  const play = async () => {
    if (prefersReducedMotion()) return;
    const found = await animationOf(glyph);
    const file = found && (await decoded(found.url)) ? found : null;
    turns.current += 1;
    setRun({ n: turns.current, file });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the message arrives
  useEffect(() => {
    if (fresh) void play();
  }, []);
  useEffect(() => {
    if (!run) return;
    const timer = setTimeout(() => setRun(null), run.file ? run.file.ms * TURNS + 120 : MOVE_MS);
    return () => clearTimeout(timer);
  }, [run]);
  return (
    <button
      type="button"
      className={cx(s.glyph, s[size])}
      aria-label={glyph}
      data-playing={run ? '' : undefined}
      onClick={() => void play()}
    >
      {run?.file ? (
        // A new address each time, so that the picture starts again from its first frame.
        <img
          key={run.n}
          className={s.picture}
          src={run.n > 1 ? `${run.file.url}?${run.n}` : run.file.url}
          alt=""
          draggable={false}
        />
      ) : (
        <span
          key={run?.n ?? 0}
          className={s.still}
          data-move={run ? moveOf(glyph) : undefined}
          aria-hidden="true"
        >
          {glyph}
        </span>
      )}
    </button>
  );
}

export function BigEmoji({ emoji, fresh = false }: { emoji: EmojiOnly; fresh?: boolean }) {
  return (
    <p className={s.line} data-size={emoji.size}>
      {emoji.glyphs.map((g, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the same emoji may repeat; the list never changes
        <Glyph key={i} glyph={g} size={emoji.size} fresh={fresh} />
      ))}
    </p>
  );
}

/** A message that arrived a moment ago (not one read back from the history). */
export function isFresh(createdAt: string, now = Date.now()): boolean {
  return now - Date.parse(createdAt) < 10_000;
}
