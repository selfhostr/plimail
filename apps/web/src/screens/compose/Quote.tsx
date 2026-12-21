// The original of a reply or a forward, folded under the text: it goes with the message (`quotedBody`)
// and can be read here without entering the editor. With the original's id it shows as the reading pane does,
// with its images; without (a forwarded conversation), as text.
import { useId, useState } from 'react';
import { BodyFrame } from '../mail/BodyFrame.tsx';
import { appBodyTheme } from '../mail/readingTheme.ts';
import s from './Compose.module.css';
import { tc } from './strings.ts';

/** The header lines of the quote (De, Date, Objet, À for a forward; "Le …, X a écrit" for a reply). */
function headOf(quote: string, kind: 'forward' | 'reply'): string {
  return kind === 'forward' ? (quote.split('\n\n')[0] ?? '') : (quote.split('\n')[0] ?? '');
}

export function QuoteFold({
  text,
  messageId,
  kind = 'reply',
}: {
  text: string | undefined;
  /** The original, shown in its frame; absent: the text. */
  messageId?: string;
  kind?: 'forward' | 'reply';
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const quote = text?.replace(/^\n+/, '');
  if (!quote) return null;
  return (
    <div className={s.quoteFold}>
      <button
        type="button"
        className={s.quoteToggle}
        aria-expanded={open}
        aria-controls={id}
        aria-label={open ? tc.hideQuote : tc.showQuote}
        title={open ? tc.hideQuote : tc.showQuote}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">•••</span>
      </button>
      {open ? (
        <section id={id} aria-label={tc.quoteLabel} className={s.quoteText}>
          {messageId ? (
            <>
              {headOf(quote, kind)}
              <BodyFrame id={messageId} theme={appBodyTheme()} />
            </>
          ) : (
            quote
          )}
        </section>
      ) : null}
    </div>
  );
}
