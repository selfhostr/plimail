// The Assistant of Courrier cites the messages it found as `[m1]` in its text, and the server sends those
// messages (`found` event, from the user's own rows, with their `ref`). A mark becomes a link only when its ref
// is among them: any other mark is dropped, never rendered as a link to something the server did not give.
import type { AiFoundMessage } from '@plimail/contract';

export type Piece = { text: string } | { cite: AiFoundMessage };

const MARK = / ?\[(m\d{1,4})\]/g;

/** The text cut at its marks: known refs as `cite`, the others removed (with the space before them). */
export function citationPieces(content: string, cited: readonly AiFoundMessage[] | undefined): Piece[] {
  const byRef = new Map<string, AiFoundMessage>();
  for (const m of cited ?? []) if (m.ref) byRef.set(m.ref, m);
  const out: Piece[] = [];
  let at = 0;
  for (const mark of content.matchAll(MARK)) {
    const start = mark.index ?? 0;
    const known = byRef.get(mark[1] as string);
    if (start > at) out.push({ text: content.slice(at, start) });
    if (known) {
      if (mark[0].startsWith(' ')) out.push({ text: ' ' });
      out.push({ cite: known });
    }
    at = start + mark[0].length;
  }
  if (at < content.length) out.push({ text: content.slice(at) });
  return out;
}

/** The text of an answer without its marks, for Copier and the buttons under it. */
export const plainCitations = (content: string): string => content.replace(MARK, '');

/** What a cited message is called in the conversation sent back to the model: its marks mean nothing there. */
export function spellCitations(content: string, cited: readonly AiFoundMessage[] | undefined): string {
  return citationPieces(content, cited)
    .map((p) => {
      if ('text' in p) return p.text;
      const m = p.cite;
      const what = [m.date?.slice(0, 10), m.fromName || m.fromEmail, m.subject].filter(Boolean).join(' · ');
      return `[${what}]`;
    })
    .join('');
}
