// The Assistant cites the messages it found as `[m1]` in its text and the events of the agenda as `[e1]`, and the
// server sends those (`found` event, from the user's own rows, with their `ref`). A mark becomes a link only when its
// ref is among them: any other mark is dropped, never rendered as a link to something the server did not give.
import type { AiEventItem, AiFoundMessage } from '@plimail/contract';

export type Piece = { text: string } | { cite: AiFoundMessage } | { event: AiEventItem };

/** What an answer cites. */
export type Cited = {
  cited?: readonly AiFoundMessage[] | undefined;
  events?: readonly AiEventItem[] | undefined;
};

const MARK = / ?\[([me]\d{1,4})\]/g;

/** The text cut at its marks: known refs as `cite` or `event`, the others removed (with the space before them). */
export function citationPieces(content: string, { cited, events }: Cited): Piece[] {
  const byRef = new Map<string, Piece>();
  for (const m of cited ?? []) if (m.ref) byRef.set(m.ref, { cite: m });
  for (const e of events ?? []) if (e.ref) byRef.set(e.ref, { event: e });
  const out: Piece[] = [];
  let at = 0;
  for (const mark of content.matchAll(MARK)) {
    const start = mark.index ?? 0;
    const known = byRef.get(mark[1] as string);
    if (start > at) out.push({ text: content.slice(at, start) });
    if (known) {
      if (mark[0].startsWith(' ')) out.push({ text: ' ' });
      out.push(known);
    }
    at = start + mark[0].length;
  }
  if (at < content.length) out.push({ text: content.slice(at) });
  return out;
}

/** The text of an answer without its marks, for Copier and the buttons under it. */
export const plainCitations = (content: string): string => content.replace(MARK, '');

export const mailLine = (m: AiFoundMessage) =>
  [m.date?.slice(0, 10), m.fromName || m.fromEmail, m.subject].filter(Boolean).join(' · ');

export const eventLine = (e: AiEventItem) => [e.start.slice(0, 10), e.summary].filter(Boolean).join(' · ');

/** What the cited are called in the conversation sent back to the model: its marks mean nothing there. */
export function spellCitations(content: string, cited: Cited): string {
  return citationPieces(content, cited)
    .map((p) => ('text' in p ? p.text : `[${'cite' in p ? mailLine(p.cite) : eventLine(p.event)}]`))
    .join('');
}
