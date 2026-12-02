// The quiet box an answer of the assistant shows in, under the header of the mail or of Écrire. The text
// is rendered as React text: whatever the model writes, markup included, reaches the page as characters.
import { Button, IconButton, IconClose } from '@plimail/ui';
import { type ReactNode, useState } from 'react';
import s from './Ai.module.css';
import { IconSparkle } from './icons.tsx';
import { errorMessage, type RunState } from './queries.ts';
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
          <IconSparkle size="sm" />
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
            <p role="alert" className={`${s.error} ${s.disclaimer}`}>
              {errorMessage(state.error)}
            </p>
            <Button onPress={onRetry}>{ta.panel.retry}</Button>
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
