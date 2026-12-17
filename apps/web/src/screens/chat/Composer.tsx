// The composer at the bottom of a conversation: Enter sends, Shift+Enter goes to a new line, `@` offers the
// members of the conversation and writes `@username`, which the server reads as a mention.
import { CHAT_TEXT_MAX, type ChatMember } from '@plimail/contract';
import { cx } from '@plimail/ui';
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { useSend } from './api.ts';
import s from './Chat.module.css';
import { Avatar } from './ChatNav.tsx';
import { IconSend } from './icons.tsx';
import { insertMention, mentionAt } from './model.ts';
import { tc } from './strings.ts';

/** Drafts kept per conversation while the page lives: a switch to another one and back keeps what was typed. */
const drafts = new Map<string, string>();

export function Composer(props: {
  conversationId: string;
  name: string;
  members: readonly ChatMember[];
  onSent: () => void;
}) {
  const [text, setTextState] = useState(() => drafts.get(props.conversationId) ?? '');
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const nextCaret = useRef<number | null>(null);
  const send = useSend(props.conversationId);
  const listId = useId();
  const hintId = useId();

  const setText = (value: string) => {
    setTextState(value);
    drafts.set(props.conversationId, value);
    setError(null);
  };

  // The field grows with its text, up to a third of the screen (CSS max-height), then scrolls.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    if (nextCaret.current !== null) {
      el.setSelectionRange(nextCaret.current, nextCaret.current);
      nextCaret.current = null;
    }
  });

  const at = mentionAt(text, caret);
  const q = at?.query.toLowerCase() ?? '';
  const suggestions =
    at && dismissed !== at.start
      ? props.members
          .filter(
            (m) =>
              m.username.toLowerCase().startsWith(q) || (m.displayName ?? '').toLowerCase().startsWith(q),
          )
          .slice(0, 6)
      : [];
  const open = suggestions.length > 0;

  const pick = (m: ChatMember) => {
    if (!at) return;
    const next = insertMention(text, at, m.username);
    setText(next.text);
    setCaret(next.caret);
    nextCaret.current = next.caret;
    setActive(0);
    field.current?.focus();
  };

  const submit = () => {
    const value = text.trim();
    if (!value || send.isPending) return;
    if (value.length > CHAT_TEXT_MAX) return setError(tc.tooLong(CHAT_TEXT_MAX));
    send.mutate(value, {
      onSuccess: () => {
        setText('');
        setCaret(0);
        props.onSent();
      },
      onError: () => setError(tc.sendFailed),
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = suggestions.length;
        setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        const m = suggestions[Math.min(active, suggestions.length - 1)];
        if (m) pick(m);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissed(at?.start ?? null);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className={s.composerWrap}>
      {open && (
        <div id={listId} role="listbox" aria-label={tc.mentionList} className={s.mentions}>
          {suggestions.map((m, i) => (
            <div
              key={m.id}
              tabIndex={-1}
              id={`${listId}-${m.id}`}
              role="option"
              aria-selected={i === active}
              className={cx(s.mentionOption, i === active && s.mentionActive)}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(m);
              }}
            >
              <Avatar name={m.displayName ?? m.username} small />
              <span>{m.displayName ?? m.username}</span>
              <span className={s.pickUser}>@{m.username}</span>
            </div>
          ))}
        </div>
      )}
      <div className={s.composer}>
        <textarea
          ref={field}
          className={s.composerField}
          rows={1}
          value={text}
          aria-label={tc.composer(props.name)}
          placeholder={tc.composer(props.name)}
          aria-describedby={hintId}
          aria-autocomplete="list"
          aria-controls={open ? listId : undefined}
          aria-activedescendant={
            open && suggestions[active] ? `${listId}-${suggestions[active].id}` : undefined
          }
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
            setActive(0);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          className={s.sendButton}
          aria-label={tc.send}
          disabled={!text.trim() || send.isPending}
          onClick={submit}
        >
          <IconSend />
        </button>
      </div>
      <p id={hintId} className={cx(s.composerHint, error && s.error)} role={error ? 'alert' : undefined}>
        {error ?? tc.composerHint}
      </p>
    </div>
  );
}
