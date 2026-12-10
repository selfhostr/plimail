// The assistant in the reading pane: the menu goes in the toolbar, the answer under the mail's header.
// The pane holds one `useReadAssistant` per open message, so switching message drops the answer.

import type { AiRunInput, ReadAction } from '@plimail/contract';
import { Button } from '@plimail/ui';
import { type ReactNode, Suspense, useEffect, useLayoutEffect, useRef } from 'react';
import { EventProposal, TasksProposal } from '../../app/lazy.ts';
import s from './Ai.module.css';
import { AiMenu, type AiMenuItem, assistantItem } from './AiMenu.tsx';
import { useAssistantDock } from './dock.ts';
import { useAiRun, useAiSettings } from './queries.ts';
import { ResultPanel } from './ResultPanel.tsx';
import { languageLabel, languages, ta } from './strings.ts';

/** A function, not a constant: the labels follow the language in force. */
export const readItems = (): readonly AiMenuItem[] => [
  assistantItem(),
  { id: 'summarize', glyph: '≡', ...ta.read.summarize },
  { id: 'reply', glyph: '↩', ...ta.read.reply },
  { id: 'translate', glyph: 'A', ...ta.read.translate },
  { id: 'tasks', glyph: '✓', ...ta.read.tasks },
  { id: 'event', glyph: '◷', ...ta.read.event },
];

type Message = {
  /** The API's id of the message. */
  id: string;
  /** Its Message-ID header, which a created task points back to. */
  messageId: string | null;
};

type Options = {
  /** "Rédiger une réponse" is done: open Écrire on a reply holding this text. */
  onReplyDraft?: (text: string) => void;
};

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function useReadAssistant(message: Message | undefined, { onReplyDraft }: Options = {}) {
  const { state, run, stop, reset } = useAiRun();
  const settings = useAiSettings();
  const onReply = useRef(onReplyDraft);
  useLayoutEffect(() => {
    onReply.current = onReplyDraft;
  });

  // Another message, another answer.
  const id = message?.id;
  useEffect(() => {
    if (id !== undefined) reset();
  }, [id, reset]);

  const start = async (input: AiRunInput) => {
    const result = await run(input);
    if (result && input.action === 'reply' && result.text) onReply.current?.(result.text);
  };

  const act = (action: ReadAction, options?: AiRunInput['options']) => {
    if (!message) return;
    void start({ action, messageId: message.id, options });
  };

  const onAction = (key: string) => {
    if (key === 'assistant') useAssistantDock.getState().openIn('read');
    else if (key === 'translate') act('translate', { language: settings.data?.translateTo ?? 'fr' });
    else if (key === 'tasks' || key === 'event') act(key, { timeZone: zone() });
    else if (key === 'summarize' || key === 'reply') act(key);
  };

  const menu = (
    <AiMenu
      label={ta.assistant}
      field={{ label: ta.askLabel, placeholder: ta.askPlaceholder }}
      items={readItems()}
      onAsk={(prompt) => act('ask', { prompt })}
      onAction={onAction}
      crossOffset={18}
    />
  );

  let panel: ReactNode = null;
  if (state.status !== 'idle' && message) {
    const action = state.input.action as ReadAction;
    const language = state.input.options?.language ?? settings.data?.translateTo ?? 'fr';
    const title =
      action === 'translate'
        ? ta.panel.translate(languageLabel(language))
        : ta.panel[action as Exclude<ReadAction, 'translate'>];
    const done = state.status === 'done' ? state.result : null;
    panel = (
      <ResultPanel
        title={title}
        state={state}
        onClose={reset}
        onStop={stop}
        onRetry={() => void start(state.input)}
        headExtra={
          action === 'translate' ? (
            <select
              className={s.smallSelect}
              aria-label={ta.panel.language}
              value={language}
              disabled={state.status === 'running'}
              onChange={(e) => act('translate', { language: e.target.value })}
            >
              {languages.map((l) => (
                <option key={l.tag} value={l.tag}>
                  {l.label}
                </option>
              ))}
            </select>
          ) : null
        }
        structured={
          done && action === 'tasks' ? (
            <Suspense fallback={null}>
              <TasksProposal tasks={done.tasks ?? []} messageId={message.messageId} />
            </Suspense>
          ) : done && action === 'event' ? (
            <Suspense fallback={null}>
              <EventProposal event={done.event ?? null} />
            </Suspense>
          ) : undefined
        }
        actions={
          action === 'reply' && done?.text && onReplyDraft ? (
            <Button onPress={() => onReply.current?.(done.text)}>{ta.panel.openCompose}</Button>
          ) : null
        }
      />
    );
  }

  return { menu, panel };
}

/**
 * `useReadAssistant` as a component, so that the reading pane loads this file (the menu, the answer panel, the
 * assistant's words) only when a message is open, and not with the first screen.
 */
export function ReadAssistantHost({
  message,
  onReplyDraft,
  children,
}: {
  message: Message | undefined;
  onReplyDraft?: (text: string) => void;
  children: (assistant: { menu: ReactNode; panel: ReactNode }) => ReactNode;
}) {
  return children(useReadAssistant(message, { onReplyDraft }));
}
