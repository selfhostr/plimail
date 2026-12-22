// The original of a reply or a forward, under the text. It goes with the message (`quotedBody` and
// `quotedBodyHtml`) and is edited here, in a frame of its own: what must not leave can be removed, header lines
// included. A forward opens on it, a reply keeps it folded. Until it is touched the message carries it as it came.
// The frame runs no script and is sandboxed like the reading pane's; its changes are watched from this side.
import { useEffect, useId, useRef, useState } from 'react';
import { appBodyTheme } from '../mail/readingTheme.ts';
import s from './Compose.module.css';
import { editedQuote, frameContent, frameDocument } from './quoteEdit.ts';
import { tc } from './strings.ts';

export type QuoteParts = { quotedBody: string; quotedBodyHtml: string };

export function QuoteFold({
  html,
  images,
  kind = 'reply',
  onChange,
}: {
  html: string | undefined;
  /** Where its pictures can be shown from (`quoteImages` of the draft). */
  images?: Readonly<Record<string, string>> | undefined;
  kind?: 'forward' | 'reply';
  onChange: (quote: QuoteParts) => void;
}) {
  const [open, setOpen] = useState(kind === 'forward');
  // Emptied while it is edited, it stays: an undo can still bring it back.
  const [had] = useState(!!html);
  const id = useId();
  if (!had) return null;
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
          <QuoteFrame html={html ?? ''} images={images} onChange={onChange} />
        </section>
      ) : null}
    </div>
  );
}

function QuoteFrame({
  html,
  images,
  onChange,
}: {
  html: string;
  images: Readonly<Record<string, string>> | undefined;
  onChange: (quote: QuoteParts) => void;
}) {
  // The frame holds the text once it is open: it is not written again from what it reports.
  const [page] = useState(() =>
    frameDocument(frameContent(html, images), appBodyTheme(), tc.quoteLabel, window.location.origin),
  );
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const latest = useRef(onChange);
  latest.current = onChange;
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const onLoad = () => {
    const frame = ref.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc?.body) return;
    stop.current?.();
    const body = doc.body;
    const measure = () =>
      setHeight(Math.ceil(Math.max(doc.documentElement.getBoundingClientRect().height, body.scrollHeight)));
    measure();

    // Every change, however it was made (typing, cut, undo, a drag), reaches the message at once: a send that
    // follows it never takes the text as it was.
    const changes = new MutationObserver(() => {
      latest.current(editedQuote(body));
      measure();
    });
    changes.observe(body, { subtree: true, childList: true, characterData: true, attributes: true });
    const size = 'ResizeObserver' in window ? new ResizeObserver(measure) : null;
    size?.observe(body);

    const onPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      const text = e.clipboardData?.getData('text/plain');
      if (text) doc.execCommand('insertText', false, text);
    };
    // A file dropped here would be loaded in the frame's place.
    const onDrop = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    const onClick = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.('a')) e.preventDefault();
    };
    // Ctrl+Entrée and Échap mean here what they mean in the rest of the window.
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || !(e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey)))) return;
      const same = new KeyboardEvent('keydown', {
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        bubbles: true,
        cancelable: true,
      });
      frame.dispatchEvent(same);
      if (same.defaultPrevented) e.preventDefault();
    };
    doc.addEventListener('paste', onPaste);
    doc.addEventListener('dragover', onDrop);
    doc.addEventListener('drop', onDrop);
    doc.addEventListener('click', onClick);
    doc.addEventListener('auxclick', onClick);
    doc.addEventListener('keydown', onKey);
    stop.current = () => {
      changes.disconnect();
      size?.disconnect();
    };
  };

  return (
    <iframe
      ref={ref}
      className={s.quoteFrame}
      title={tc.quoteLabel}
      srcDoc={page}
      sandbox="allow-same-origin"
      referrerPolicy="no-referrer"
      style={{ height, colorScheme: appBodyTheme() }}
      onLoad={onLoad}
    />
  );
}
