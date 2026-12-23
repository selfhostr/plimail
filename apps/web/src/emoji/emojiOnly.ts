// A message made only of emoji is drawn large (specs/web: 1 to 3 very large, 4 to 10 large, more as text). The
// emoji are counted by grapheme, so that a family, a flag or an emoji with a skin tone is one.

/** The size classes: `huge` is 1 to 3 emoji, `big` 4 to 10. */
export type EmojiSize = 'huge' | 'big';
export type EmojiOnly = { glyphs: string[]; size: EmojiSize };

export const HUGE_MAX = 3;
export const BIG_MAX = 10;

// What a lone emoji grapheme starts with: a regional-indicator pair (flag), a keycap, a pictograph shown as emoji, or
// a text-style pictograph made an emoji by U+FE0F. Plain digits, `#`, `©` and friends are text.
const EMOJI =
  /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)/u;

const segmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

/**
 * The emoji of a text made only of emoji (spaces and new lines allowed), or null when there is any other character
 * or when there are more than `BIG_MAX`.
 */
export function emojiOnly(text: string): EmojiOnly | null {
  if (!segmenter || text.trim() === '' || text.length > 400) return null;
  const glyphs: string[] = [];
  for (const { segment } of segmenter.segment(text)) {
    if (/^\s+$/u.test(segment)) continue;
    if (!EMOJI.test(segment)) return null;
    glyphs.push(segment);
    if (glyphs.length > BIG_MAX) return null;
  }
  if (glyphs.length === 0) return null;
  return { glyphs, size: glyphs.length <= HUGE_MAX ? 'huge' : 'big' };
}
