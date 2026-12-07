// The assistant of Écrire, beside the draft: a conversation that sees the draft and the message being answered.
// An answer goes in the draft only on Remplacer le brouillon or Insérer. Text is rendered as text, never as markup.
import { IconButton, IconClose, Button as UiButton } from '@plimail/ui';
import { useEffect, useRef, useState } from 'react';
import { Button, Link } from 'react-aria-components';
import s from './Ai.module.css';
import { aiBlocker } from './AiMenu.tsx';
import { IconSparkle } from './icons.tsx';
import { useAiSettings } from './queries.ts';
import { RunFailure } from './ResultPanel.tsx';
import { AiRunError } from './run.ts';
import { ta } from './strings.ts';
import type { useChat } from './useChat.ts';

const c = ta.chat;

/** Failures the user fixes in Réglages › Assistant IA, not by asking again. */
const SETTINGS_CODES = new Set(['ai_disabled', 'ai_not_configured', 'ai_provider_error']);

type Applied = { index: number; how: 'replaced' | 'inserted' | 'copied' };

export function ChatPanel({
  id,
  chat,
  onReplace,
  onInsert,
  onClose,
}: {
  id?: string;
  chat: ReturnType<typeof useChat>;
  /** Puts this text in place of the draft's body. */
  onReplace: (text: string) => void;
  /** Puts this text in the draft, at the caret. */
  onInsert: (text: string) => void;
  onClose: () => void;
}) {
  const settings = useAiSettings();
  const { state, send, stop, retry } = chat;
  const [text, setText] = useState('');
  const [applied, setApplied] = useState<Applied | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const blocked = aiBlocker(settings);
  const ready = !blocked;

  useEffect(() => {
    if (ready) input.current?.focus();
  }, [ready]);
  // The newest words stay in view while the answer grows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls when the text changes.
  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.messages]);

  const ask = (q: string) => {
    if (state.running || !q.trim()) return;
    setApplied(null);
    send(q);
  };
  const submit = () => {
    if (state.running || !text.trim()) return;
    ask(text);
    setText('');
  };
  const settingsError =
    state.error instanceof AiRunError && SETTINGS_CODES.has(state.error.code) ? state.error.code : null;

  return (
    <section
      id={id}
      className={s.chat}
      aria-label={c.title}
      aria-busy={state.running}
      onKeyDown={(e) => {
        // Nothing typed here reaches the message's own shortcuts (Ctrl+Entrée sends it, Échap closes it).
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          onClose();
        }
        e.stopPropagation();
      }}
    >
      <div className={s.panelHead}>
        <span className={s.panelIcon}>
          <IconSparkle size="sm" />
        </span>
        <h3 className={s.panelTitle}>{c.title}</h3>
        <IconButton size="sm" aria-label={ta.panel.close} icon={<IconClose size="sm" />} onPress={onClose} />
      </div>
      {blocked ? (
        <div className={s.chatOff}>{blocked}</div>
      ) : (
        <>
          <div className={s.chatLog} ref={log} role="log" aria-label={c.log} aria-live="polite">
            {state.messages.length === 0 ? (
              <>
                <p className={s.chatHint}>{c.context}</p>
                <div className={s.suggestions}>
                  {c.suggestions.map((q) => (
                    <Button key={q} className={s.suggestion} onPress={() => ask(q)}>
                      {q}
                    </Button>
                  ))}
                </div>
              </>
            ) : null}
            {state.messages.map((m, i) => {
              const last = i === state.messages.length - 1;
              const writing = last && state.running && m.role === 'assistant';
              const done = applied?.index === i ? applied.how : null;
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
                    <>
                      <div className={s.turnActions}>
                        <UiButton
                          onPress={() => {
                            onReplace(m.content);
                            setApplied({ index: i, how: 'replaced' });
                          }}
                        >
                          {c.replace}
                        </UiButton>
                        <UiButton
                          onPress={() => {
                            onInsert(m.content);
                            setApplied({ index: i, how: 'inserted' });
                          }}
                        >
                          {c.insert}
                        </UiButton>
                        <UiButton
                          onPress={() => {
                            void navigator.clipboard
                              ?.writeText(m.content)
                              .then(() => setApplied({ index: i, how: 'copied' }));
                          }}
                        >
                          {done === 'copied' ? c.copied : c.copy}
                        </UiButton>
                      </div>
                      {done === 'replaced' || done === 'inserted' ? (
                        <p role="status" className={s.chatHint}>
                          {done === 'replaced' ? c.replaced : c.inserted}
                        </p>
                      ) : null}
                    </>
                  ) : null}
                </div>
              );
            })}
            {state.error ? (
              <div className={s.panelFoot}>
                <RunFailure error={state.error} onRetry={retry} />
                {settingsError ? (
                  <Link href="/settings/ai" className={s.link}>
                    {settingsError === 'ai_disabled' ? ta.enableIn : ta.openSettings}
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
          {/* Not a form: Entrée here asks the assistant, it must never send the message. */}
          <div className={s.chatForm}>
            <textarea
              ref={input}
              className={s.chatInput}
              aria-label={c.inputLabel}
              placeholder={c.placeholder}
              rows={2}
              maxLength={4000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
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
        </>
      )}
    </section>
  );
}
