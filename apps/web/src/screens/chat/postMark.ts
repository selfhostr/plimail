// The mark that may open a post's name: the webhook's state, or the emoji the title starts with. Nothing else
// takes its place: a post with neither has no mark and no empty room for one.
import type { ChatCardStatus } from '@plimail/contract';

export type PostMark =
  /** A coloured dot: the state of a webhook, or a coloured circle the title started with. */
  | { kind: 'dot'; status: ChatCardStatus; fromEmoji: boolean; emoji?: string }
  /** Any other emoji the title started with. */
  | { kind: 'emoji'; emoji: string };

/** The coloured circles that read as a state, like the dot of a webhook. */
const CIRCLES: Record<string, ChatCardStatus> = { '🔴': 'bad', '🟠': 'warn', '🟡': 'warn', '🟢': 'ok' };

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** An emoji, however composed (a flag, a family, a skin tone, a keycap-free symbol): a digit or « # » is not one. */
const isEmoji = (grapheme: string) => /\p{Emoji_Presentation}|\uFE0F|\p{Regional_Indicator}/u.test(grapheme);

/**
 * The name of a post split into its mark and the title that goes after it. A webhook's state wins over an emoji
 * (the emoji is left out of the title all the same). A title made of an emoji only stays as it is, with no mark
 * of its own.
 */
export function postMark(
  name: string,
  status: ChatCardStatus | null | undefined,
): { mark: PostMark | null; title: string } {
  const first = segmenter.segment(name)[Symbol.iterator]().next().value?.segment;
  const rest = first && isEmoji(first) ? name.slice(first.length).trimStart() : '';
  if (!first || !isEmoji(first) || rest === '') {
    return { mark: status ? { kind: 'dot', status, fromEmoji: false } : null, title: name };
  }
  if (status) return { mark: { kind: 'dot', status, fromEmoji: false }, title: rest };
  const circle = CIRCLES[first];
  return {
    mark: circle
      ? { kind: 'dot', status: circle, fromEmoji: true, emoji: first }
      : { kind: 'emoji', emoji: first },
    title: rest,
  };
}
