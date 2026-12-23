// The quiet box an answer of the assistant shows in, under the header of the mail or of Écrire. The text
// is rendered as React text: whatever the model writes, markup included, reaches the page as characters.
import { Button, IconButton, IconClose } from '@plimail/ui';
import { type ReactNode, useEffect, useState } from 'react';
import s from './Ai.module.css';
import { IconAssistant } from './AssistantIcon.tsx';
import { countdown, errorMessage, type RunState } from './queries.ts';
import { AiRunError } from './run.ts';
import { ta } from './strings.ts';

type Props = {
  title: string;
  state: Exclude<RunState, { status: 'idle' }>;
  onClose: () => void;
  onStop: () => void;
  onRetry: () => void;
  /** Next to the title: the language of a translation. */
  headExtra?: ReactNode;
  /** Replaces the text once done: the proposals of `tasks` and `event`. */
  structured?: ReactNode;
  /** The buttons of a finished text, after Copier. */
  actions?: ReactNode;
};

export function ResultPanel({
  title,
  state,
  onClose,
  onStop,
  onRetry,
  headExtra,
  structured,
  actions,
}: Props) {
  const [copied, setCopied] = useState(false);
  const running = state.status === 'running';
  return (
    <section className={s.panel} aria-label={title} aria-busy={running}>
      <div className={s.panelHead}>
        <span className={s.panelIcon}>
          <IconAssistant px={16} />
        </span>
        <h3 className={s.panelTitle}>{title}</h3>
        {headExtra}
        <IconButton size="sm" aria-label={ta.panel.close} icon={<IconClose size="sm" />} onPress={onClose} />
      </div>
      <div className={s.panelBody}>
        {state.status === 'done' && structured ? (
          structured
        ) : state.text ? (
          <p className={s.text}>{state.text}</p>
        ) : running ? (
          <p role="status" className={s.writing}>
            {ta.panel.writing}
          </p>
        ) : null}
        {state.status === 'error' ? (
          <div className={s.panelFoot}>
            <RunFailure error={state.error} onRetry={onRetry} />
          </div>
        ) : running ? (
          <div className={s.panelFoot}>
            <span className={s.disclaimer} />
            <Button onPress={onStop}>{ta.panel.stop}</Button>
          </div>
        ) : structured ? null : (
          <div className={s.panelFoot}>
            <p className={s.disclaimer}>{ta.panel.disclaimer}</p>
            <Button
              onPress={() => {
                void navigator.clipboard?.writeText(state.text).then(() => setCopied(true));
              }}
            >
              {copied ? ta.panel.copied : ta.panel.copy}
            </Button>
            {actions}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * A failed run. A quota (429) counts down to `retryAfter`: the sentence announced is the first one, the
 * ticking time is only drawn, and Réessayer waits for the end. Any other code is said once, as it is.
 */
export function RunFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const wait = error instanceof AiRunError && error.code === 'ai_quota' ? error.retryAfter : null;
  const [left, setLeft] = useState(wait ?? 0);
  useEffect(() => {
    if (!wait) return;
    const end = Date.now() + wait * 1000;
    setLeft(wait);
    const t = setInterval(() => {
      const rest = Math.ceil((end - Date.now()) / 1000);
      setLeft(Math.max(0, rest));
      if (rest <= 0) clearInterval(t);
    }, 1000);
    return () => clearInterval(t);
  }, [wait]);
  const counting = wait !== null && wait > 0 && left > 0;
  return (
    <>
      <p role="alert" className={`${s.error} ${s.disclaimer}`}>
        {wait ? `${ta.errors.ai_quota} ` : errorMessage(error)}
        {wait ? (
          <span role="timer" className={s.countdown}>
            {counting ? ta.errors.ai_quota_in(countdown(left)) : ta.errors.ai_quota_ready}
          </span>
        ) : null}
      </p>
      <Button onPress={onRetry} isDisabled={counting}>
        {ta.panel.retry}
      </Button>
    </>
  );
}
