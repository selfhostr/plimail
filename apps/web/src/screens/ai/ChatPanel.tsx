// A conversation with the assistant: beside the draft in Écrire (it sees the draft and the message answered),
// and beside the reading pane in Courrier (it sees the message open). An answer goes anywhere only on one of
// its buttons. Text is rendered as text, never as markup.
import { IconButton, IconClose, IconPlus, Button as UiButton } from '@plimail/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button, Link } from 'react-aria-components';
import s from './Ai.module.css';
import { aiBlocker } from './AiMenu.tsx';
import { IconSparkle } from './icons.tsx';
import { providerOf, useAiSettings } from './queries.ts';
import { RunFailure } from './ResultPanel.tsx';
import { AiRunError } from './run.ts';
import { ta } from './strings.ts';
import type { useChat } from './useChat.ts';

const c = ta.chat;

/** Failures the user fixes in Réglages › Assistant IA, not by asking again. */
const SETTINGS_CODES = new Set(['ai_disabled', 'ai_not_configured', 'ai_provider_error']);

/** What an answer can become, besides copied: put in the draft, or the start of a reply. */
export type AnswerAction = {
  id: string;
  label: string;
  /** Said once it is done. */
  done: string;
  run: (text: string) => void;
};

type Applied = { index: number; how: string };

export function ChatPanel({
  id,
  chat,
  title = c.title,
  intro = c.context,
  about,
  suggestions = c.suggestions,
  placeholder = c.placeholder,
  actions,
  onClose,
  className,
  autoFocus = true,
}: {
  id?: string;
  chat: ReturnType<typeof useChat>;
  title?: string;
  /** What the assistant reads, said before the first message. */
  intro?: ReactNode;
  /** What the conversation is about (the subject of the message open), under the title. */
  about?: string;
  suggestions?: readonly string[];
  placeholder?: string;
  /** The buttons under an answer, before Copier. */
  actions: readonly AnswerAction[];
  onClose: () => void;
  className?: string;
  /** The field takes the caret once the assistant can run. */
  autoFocus?: boolean;
}) {
  const settings = useAiSettings();
  const { state, send, stop, retry, reset } = chat;
  const [text, setText] = useState('');
  const [applied, setApplied] = useState<Applied | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const blocked = aiBlocker(settings);
  const ready = !blocked;

  const focusFirst = useRef(autoFocus);
  useEffect(() => {
    if (ready && focusFirst.current) input.current?.focus();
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
  const provider = providerOf(settings.data);

  return (
    <section
      id={id}
      className={className ? `${s.chat} ${className}` : s.chat}
      aria-label={title}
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
        <h3 className={s.panelTitle}>
          {title}
          {about ? <span className={s.chatAbout}>{about}</span> : null}
        </h3>
        {state.messages.length > 0 ? (
          <IconButton
            size="sm"
            aria-label={c.reset}
            icon={<IconPlus size="sm" />}
            onPress={() => {
              setApplied(null);
              reset();
              input.current?.focus();
            }}
          />
        ) : null}
        <IconButton size="sm" aria-label={ta.panel.close} icon={<IconClose size="sm" />} onPress={onClose} />
      </div>
      {blocked ? (
        <div className={s.chatOff}>{blocked}</div>
      ) : (
        <>
          <div className={s.chatLog} ref={log} role="log" aria-label={c.log} aria-live="polite">
            {state.messages.length === 0 ? (
              <>
                <p className={s.chatHint}>{intro}</p>
                {provider ? (
                  <p className={s.chatHint}>
                    {provider.local ? ta.sendsToLocal(provider.label) : ta.sendsTo(provider.label)}
                  </p>
                ) : null}
                <div className={s.suggestions}>
                  {suggestions.map((q) => (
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
                        {actions.map((a) => (
                          <UiButton
                            key={a.id}
                            onPress={() => {
                              a.run(m.content);
                              setApplied({ index: i, how: a.id });
                            }}
                          >
                            {a.label}
                          </UiButton>
                        ))}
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
                      {done && done !== 'copied' ? (
                        <p role="status" className={s.chatHint}>
                          {actions.find((a) => a.id === done)?.done}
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
              placeholder={placeholder}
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
