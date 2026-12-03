// Ctrl/⌘ F in the reading pane: a small bar that marks the words in the body frames and steps through them.
import { IconButton, IconClose } from '@plimail/ui';
import { useEffect, useRef, useState } from 'react';
import { t } from '../../strings.ts';
import { clearFind, focusMark, markFind } from './findInDoc.ts';
import s from './ReadingPane.module.css';

function framesOf(pane: HTMLElement | null): Document[] {
  return [...(pane?.querySelectorAll('iframe') ?? [])]
    .map((f) => f.contentDocument)
    .filter((d): d is Document => !!d?.body);
}

export function FindBar({
  pane,
  focusKey,
  onClose,
}: {
  pane: HTMLElement | null;
  /** Bumped by each Ctrl F, to put the cursor back in the field. */
  focusKey: number;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const marks = useRef<HTMLElement[]>([]);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [count, setCount] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusKey is the trigger
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusKey]);

  useEffect(() => {
    const docs = framesOf(pane);
    marks.current = docs.flatMap((d) => markFind(d, query));
    setCount(marks.current.length);
    setIndex(0);
    focusMark(marks.current, 0);
  }, [pane, query]);

  useEffect(
    () => () => {
      for (const d of framesOf(pane)) clearFind(d);
    },
    [pane],
  );

  const go = (step: number) => {
    if (marks.current.length === 0) return;
    const next = (index + step + marks.current.length) % marks.current.length;
    setIndex(next);
    focusMark(marks.current, next);
  };

  return (
    <search className={s.find} aria-label={t.find.label}>
      <input
        ref={input}
        className={s.findInput}
        type="search"
        value={query}
        placeholder={t.find.placeholder}
        aria-label={t.find.label}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            go(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <span className={s.findCount} role="status">
        {query ? (count === 0 ? t.find.none : t.find.position(index + 1, count)) : ''}
      </span>
      <IconButton
        size="sm"
        aria-label={t.find.previous}
        icon={<span aria-hidden="true">↑</span>}
        onPress={() => go(-1)}
      />
      <IconButton
        size="sm"
        aria-label={t.find.next}
        icon={<span aria-hidden="true">↓</span>}
        onPress={() => go(1)}
      />
      <IconButton size="sm" aria-label={t.find.close} icon={<IconClose size="sm" />} onPress={onClose} />
    </search>
  );
}
