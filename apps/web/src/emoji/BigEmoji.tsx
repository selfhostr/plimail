// A message of emoji alone, drawn large. Nothing moves: they are the system's own emoji, as they are.
import { cx } from '@plimail/ui';
import s from './BigEmoji.module.css';
import type { EmojiOnly } from './emojiOnly.ts';

export function BigEmoji({ emoji }: { emoji: EmojiOnly }) {
  return (
    <p className={s.line} data-size={emoji.size}>
      {emoji.glyphs.map((g, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the same emoji may repeat; the list never changes
        <span key={i} className={cx(s.glyph, s[emoji.size])}>
          {g}
        </span>
      ))}
    </p>
  );
}
