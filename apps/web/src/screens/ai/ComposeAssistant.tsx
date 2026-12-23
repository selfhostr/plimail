// The assistant in Écrire: the AI button at the foot of the window opens the menu, whose first entry opens the
// Assistant column about the draft (dock.ts, the one conversation panel of the app), and whose other entries
// rewrite what is written (Améliorer, Raccourcir, Corriger) or write from a few words. Nothing
// replaces the user's text until they press Remplacer or Insérer.
import type { AiRunInput, WriteAction } from '@plimail/contract';
import { Button } from '@plimail/ui';
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { Tip } from '../compose/Formatting.tsx';
import { AiMenu, type AiMenuItem, assistantItem } from './AiMenu.tsx';
import { IconAssistant } from './AssistantIcon.tsx';
import type { ChatContext } from './chat.ts';
import { type DockCompose, useAssistantDock } from './dock.ts';
import { useAiRun } from './queries.ts';
import { ResultPanel } from './ResultPanel.tsx';
import { ta } from './strings.ts';

/** A function, not a constant: the labels follow the language in force. */
export const writeItems = (): readonly AiMenuItem[] => [
  assistantItem(),
  { id: 'improve', glyph: '✦', ...ta.write.improve },
  { id: 'shorten', glyph: '−', ...ta.write.shorten },
  { id: 'fix', glyph: '✓', ...ta.write.fix },
];

/** Plain text as the editor's document: one paragraph per line, every character kept as text. */
export function textToDoc(text: string) {
  return {
    type: 'doc',
    content: text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) =>
        line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' },
      ),
  };
}

export type ComposeText = {
  /** What the body holds now, as plain text. */
  getText: () => string;
  /** Puts this text in place of the body. */
  replace: (text: string) => void;
  /** Puts this text at the caret. */
  insert: (text: string) => void;
  /** Joins these files to the message. */
  attach: (files: File[]) => void;
  /** What the Assistant column gives the assistant to read: the draft as it is now and the message being answered. */
  chatContext: () => ChatContext;
};

export function useComposeAssistant(
  body: ComposeText,
  { triggerClassName, subject }: { triggerClassName?: string; subject: () => string },
) {
  const { state, run, stop, reset } = useAiRun();
  const latest = useRef(body);
  useLayoutEffect(() => {
    latest.current = body;
  });
  // The Assistant column reads this draft, and puts its answers in it, for as long as this form is open.
  const key = useId();
  usePublishDockCompose({
    key,
    subject,
    chatContext: () => latest.current.chatContext(),
    replace: (text) => latest.current.replace(text),
    insert: (text) => latest.current.insert(text),
    attach: (files) => latest.current.attach(files),
    anchor: () => paneOf(key)?.closest<HTMLElement>('[data-compose-window]') ?? null,
  });

  const act = (action: WriteAction, options?: AiRunInput['options']) => {
    void run({ action, text: latest.current.getText(), options });
  };

  const menu = (
    <AiMenu
      label={ta.assistant}
      renderTrigger={(props) => (
        <Tip label={ta.assistant}>
          <AriaButton {...props} className={triggerClassName}>
            <IconAssistant px={18} />
          </AriaButton>
        </Tip>
      )}
      field={{ label: ta.draftLabel, placeholder: ta.draftPlaceholder }}
      items={writeItems()}
      onAsk={(prompt) => act('draft', { prompt })}
      onAction={(key) => {
        if (key === 'assistant') useAssistantDock.getState().openIn('compose');
        else if (key === 'improve' || key === 'shorten' || key === 'fix') act(key);
      }}
    />
  );

  let panel: ReactNode = null;
  if (state.status !== 'idle') {
    // `tone` is still a write action of the API, but Écrire no longer offers it.
    const action = state.input.action as WriteAction;
    const done = state.status === 'done' ? state.result : null;
    const hasText = latest.current.getText().trim() !== '';
    panel = (
      <ResultPanel
        title={ta.panel[action]}
        state={state}
        onClose={reset}
        onStop={stop}
        onRetry={() => void run(state.input)}
        actions={
          done?.text ? (
            <>
              {hasText ? (
                <Button
                  onPress={() => {
                    latest.current.insert(done.text);
                    reset();
                  }}
                >
                  {ta.panel.insert}
                </Button>
              ) : null}
              <Button
                onPress={() => {
                  if (hasText) latest.current.replace(done.text);
                  else latest.current.insert(done.text);
                  reset();
                }}
              >
                {hasText ? ta.panel.replace : ta.panel.insert}
              </Button>
            </>
          ) : null
        }
      />
    );
  }

  return { menu, panel, key };
}

/** The form that published the draft under this key (ComposePane marks itself with it). */
function paneOf(key: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-assistant-for="${CSS.escape(key)}"]`);
}

/** Écrire lends its draft to the column for as long as it is open. */
function usePublishDockCompose(compose: DockCompose | null) {
  const key = compose?.key ?? null;
  const latest = useLatest(compose);
  useEffect(() => {
    if (key === null) return;
    const read = () => latest.current;
    useAssistantDock.getState().setCompose({
      key,
      subject: () => read()?.subject() ?? '',
      chatContext: () => read()?.chatContext() ?? { draft: null, replyTo: null },
      replace: (text) => read()?.replace(text),
      insert: (text) => read()?.insert(text),
      attach: (files) => read()?.attach(files),
      anchor: () => read()?.anchor() ?? null,
    });
    return () => {
      if (useAssistantDock.getState().compose?.key === key) useAssistantDock.getState().setCompose(null);
    };
  }, [key, latest]);
}

function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
