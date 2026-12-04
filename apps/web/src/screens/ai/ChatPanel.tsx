// "Discuter": a conversation with the assistant that sees the draft and the message being answered. An answer can
// be put in the draft; nothing changes the draft by itself. Text is rendered as text, never as markup.
import { IconButton, IconClose, Button as UiButton } from '@plimail/ui';
import { useEffect, useRef, useState } from 'react';
import { Button } from 'react-aria-components';
import s from './Ai.module.css';
import type { ChatContext } from './chat.ts';
import { IconSparkle } from './icons.tsx';
import { errorMessage } from './queries.ts';
import { ta } from './strings.ts';
import { useChat } from './useChat.ts';

const c = ta.chat;

export function ChatPanel({
  context,
  onInsert,
  onClose,
}: {
  context: () => ChatContext;
  /** Puts this text in the draft, at the caret. */
  onInsert: (text: string) => void;
  onClose: () => void;
}) {
  const { state, send, stop, retry } = useChat(context);
  const [text, setText] = useState('');
  const [copied, setCopied] = useState<number | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => input.current?.focus(), []);
  // The newest words stay in view while the answer grows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls when the text changes.
  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.messages]);

  const submit = () => {
    if (state.running || !text.trim()) return;
    send(text);
    setText('');
  };

  return (
    <section className={s.chat} aria-label={c.title}>
      <div className={s.panelHead}>
        <span className={s.panelIcon}>
          <IconSparkle size="sm" />
        </span>
        <h3 className={s.panelTitle}>{c.title}</h3>
        <IconButton size="sm" aria-label={ta.panel.close} icon={<IconClose size="sm" />} onPress={onClose} />
      </div>
      <div className={s.chatLog} ref={log} role="log" aria-label={c.log} aria-live="polite">
        {state.messages.length === 0 ? (
          <>
            <p className={s.chatHint}>{c.context}</p>
            <div className={s.suggestions}>
              {c.suggestions.map((q) => (
                <Button key={q} className={s.suggestion} onPress={() => send(q)}>
                  {q}
                </Button>
              ))}
            </div>
          </>
        ) : null}
        {state.messages.map((m, i) => {
          const last = i === state.messages.length - 1;
          const writing = last && state.running && m.role === 'assistant';
          return (
            // The list only grows at its end: the position is the identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: append-only conversation.
            <div key={i} className={m.role === 'user' ? `${s.turn} ${s.turnUser}` : s.turn}>
              <span className={s.turnWho}>{m.role === 'user' ? c.you : c.ai}</span>
              {m.content ? (
                <p className={s.bubble}>{m.content}</p>
              ) : writing ? (
                <p role="status" className={s.chatHint}>
                  {c.thinking}
                </p>
              ) : null}
              {m.role === 'assistant' && m.content && !writing ? (
                <div className={s.turnActions}>
                  <UiButton onPress={() => onInsert(m.content)}>{c.insert}</UiButton>
                  <UiButton
                    onPress={() => {
                      void navigator.clipboard?.writeText(m.content).then(() => setCopied(i));
                    }}
                  >
                    {copied === i ? c.copied : c.copy}
                  </UiButton>
                </div>
              ) : null}
            </div>
          );
        })}
        {state.error ? (
          <div className={s.turnActions}>
            <p role="alert" className={s.error}>
              {errorMessage(state.error)}
            </p>
            <UiButton onPress={retry}>{ta.panel.retry}</UiButton>
          </div>
        ) : null}
      </div>
      {/* Not a form: this panel sits inside the one of the message, and Entrée here must not send it. */}
      <div className={s.chatForm}>
        <textarea
          ref={input}
          className={s.chatInput}
          aria-label={c.inputLabel}
          placeholder={c.placeholder}
          rows={1}
          maxLength={4000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Nothing typed here reaches the message's own shortcuts (Ctrl+Entrée sends it, Échap closes it).
            e.stopPropagation();
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
        />
        {state.running ? (
          <UiButton onPress={stop}>{c.stop}</UiButton>
        ) : (
          <UiButton variant="primary" onPress={submit} isDisabled={!text.trim()}>
            {c.send}
          </UiButton>
        )}
      </div>
    </section>
  );
}
