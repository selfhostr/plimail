// Marks the searched words in what the list and the subject show. The words come from the query through a
// context so that a row does not need to know about the search. Only text this app renders is marked: the
// body sits in a sandboxed iframe that is never touched (the render route has no parameter for it).
import { createContext, type ReactNode, useContext } from 'react';
import { highlight } from './query.ts';
import s from './Search.module.css';

const Terms = createContext<readonly string[]>([]);

export function HighlightTerms({ terms, children }: { terms: readonly string[]; children: ReactNode }) {
  return <Terms.Provider value={terms}>{children}</Terms.Provider>;
}

export function Marked({ text }: { text: string }) {
  const terms = useContext(Terms);
  if (terms.length === 0) return <>{text}</>;
  return (
    <>
      {highlight(text, terms).map((p, i) =>
        // The pieces never reorder: their index is their identity.
        p.match ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          <mark key={i} className={s.mark}>
            {p.text}
          </mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}
