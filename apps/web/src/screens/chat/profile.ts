// What the chat shows of a member besides the name: the job title (specs/api/chat-profile.md).

/** Characters as the server counts them (graphemes), so an emoji in the text is one. */
export function graphemes(text: string): number {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    let n = 0;
    for (const _ of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) n++;
    return n;
  }
  return [...text].length;
}
