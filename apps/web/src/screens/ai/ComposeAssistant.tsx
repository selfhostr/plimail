// The assistant in Écrire: rewrite what is written (Améliorer, Raccourcir, Corriger, Changer le ton) or write
// from a few words. Nothing replaces the user's text until they press Remplacer or Insérer.
import type { AiRunInput, Tone, WriteAction } from '@plimail/contract';
import { Button } from '@plimail/ui';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { AiMenu, type AiMenuItem } from './AiMenu.tsx';
import { ChatPanel } from './ChatPanel.tsx';
import type { ChatContext } from './chat.ts';
import { useAiRun } from './queries.ts';
import { ResultPanel } from './ResultPanel.tsx';
import { ta } from './strings.ts';

export const writeItems: readonly AiMenuItem[] = [
  { id: 'chat', glyph: '…', ...ta.write.chat },
  { id: 'improve', glyph: '✦', ...ta.write.improve },
  { id: 'shorten', glyph: '−', ...ta.write.shorten },
  { id: 'fix', glyph: '✓', ...ta.write.fix },
  {
    id: 'tone',
    glyph: '≈',
    ...ta.write.tone,
    children: (Object.keys(ta.tones) as Tone[]).map((tone) => ({
      id: `tone:${tone}`,
      glyph: '·',
      label: ta.tones[tone],
    })),
  },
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
  /** What "Discuter" gives the assistant to read: the draft as it is now and the message being answered. */
  chatContext: () => ChatContext;
};

export function useComposeAssistant(
  body: ComposeText,
  { triggerClassName }: { triggerClassName?: string } = {},
) {
  const { state, run, stop, reset } = useAiRun();
  const [chat, setChat] = useState(false);
  const latest = useRef(body);
  useLayoutEffect(() => {
    latest.current = body;
  });

  const act = (action: WriteAction, options?: AiRunInput['options']) => {
    setChat(false);
    void run({ action, text: latest.current.getText(), options });
  };

  const menu = (
    <AiMenu
      label={ta.composeButton}
      className={triggerClassName}
      field={{ label: ta.draftLabel, placeholder: ta.draftPlaceholder }}
      items={writeItems}
      onAsk={(prompt) => act('draft', { prompt })}
      onAction={(key) => {
        if (key === 'chat') {
          reset();
          setChat(true);
        } else if (key.startsWith('tone:')) act('tone', { tone: key.slice(5) as Tone });
        else if (key === 'improve' || key === 'shorten' || key === 'fix') act(key);
      }}
    />
  );

  let panel: ReactNode = null;
  if (chat) {
    panel = (
      <ChatPanel
        context={() => latest.current.chatContext()}
        onInsert={(text) => latest.current.insert(text)}
        onClose={() => setChat(false)}
      />
    );
  } else if (state.status !== 'idle') {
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

  return { menu, panel };
}
