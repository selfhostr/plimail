// Before `ChatMessage.replyTo`, « Reply » wrote a quote at the start of the text: `> Name: first line`, then a blank
// line. Such a text is still sent by an older app and kept in the history: these read it, so that it is shown as the
// reply it was meant to be (specs/api/chat.md#replies). In an ordinary conversation only: the texts of a posts channel
// are Markdown, where `>` is a quote.

const LEGACY_QUOTE = /^> ([^\n]{1,200}?): ([^\n]*)\n[ \t]*\n\s*/;
const LEGACY_QUOTE_MAX = 120;

export type LegacyChatQuote = {
  /** The name of the author of the original. */
  authorName: string;
  /** The start of its text, on one line; empty when it had none. */
  excerpt: string;
  /** What was written in answer. */
  text: string;
  /** The quote as it stands in the text: `prefix + text` is the whole of it. */
  prefix: string;
};

/** The quote a text starts with and what follows it; null: an ordinary text. */
export function splitLegacyChatQuote(text: string): LegacyChatQuote | null {
  const m = LEGACY_QUOTE.exec(text);
  if (!m || m[0].length >= text.length) return null;
  return {
    authorName: m[1] as string,
    excerpt: (m[2] as string).trim(),
    text: text.slice(m[0].length),
    prefix: m[0],
  };
}

/** Whether `quote` was made from this message: how the original is found among the messages at hand. */
export function isLegacyQuoteOf(
  quote: Pick<LegacyChatQuote, 'authorName' | 'excerpt'>,
  message: { authorName: string; text: string },
): boolean {
  if (message.authorName !== quote.authorName) return false;
  const first = message.text.split('\n').find((l) => l.trim() !== '') ?? '';
  const short = first.length > LEGACY_QUOTE_MAX ? `${first.slice(0, LEGACY_QUOTE_MAX)}…` : first;
  return short.trim() === quote.excerpt;
}
