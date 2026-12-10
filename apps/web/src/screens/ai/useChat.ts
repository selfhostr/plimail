// The state of one conversation with the assistant in Écrire. It lives as long as the message being written:
// closing the panel keeps it, closing Écrire drops it.
import { ai } from '@plimail/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type ChatContext, type ChatMessage, streamChat } from './chat.ts';
import { AiRunError } from './run.ts';

export type ChatState = {
  messages: ChatMessage[];
  /** The assistant is answering: its message is the last, still growing. */
  running: boolean;
  error: unknown;
};

const empty: ChatState = { messages: [], running: false, error: null };

export function useChat(context: () => ChatContext) {
  const [state, setState] = useState<ChatState>(empty);
  const ctrl = useRef<AbortController | null>(null);
  const latest = useRef(context);
  latest.current = context;
  const messages = useRef<ChatMessage[]>([]);
  const qc = useQueryClient();

  useEffect(() => () => ctrl.current?.abort(), []);

  const ask = useCallback(
    async (history: ChatMessage[]) => {
      ctrl.current?.abort();
      const c = new AbortController();
      ctrl.current = c;
      messages.current = history;
      setState({ messages: [...history, { role: 'assistant', content: '' }], running: true, error: null });
      try {
        // The draft is read now, not when the panel opened: it is what the user has written since.
        const text = await streamChat(
          { messages: history, context: latest.current() },
          {
            signal: c.signal,
            onText: (partial) => {
              if (ctrl.current === c)
                setState((s) => ({
                  ...s,
                  messages: [...history, { role: 'assistant', content: partial }],
                }));
            },
          },
        );
        if (ctrl.current !== c) return;
        messages.current = [...history, { role: 'assistant', content: text }];
        setState({ messages: messages.current, running: false, error: null });
      } catch (error) {
        if (ctrl.current !== c || c.signal.aborted) return;
        // The settings the button relies on are out of date: the server says the assistant is off or unset.
        if (
          error instanceof AiRunError &&
          (error.code === 'ai_disabled' || error.code === 'ai_not_configured')
        ) {
          void qc.invalidateQueries({ queryKey: [ai.getSettings.id] });
        }
        // What streamed before the failure stays, so that nothing readable is lost.
        setState((s) => {
          const last = s.messages.at(-1);
          const kept = last?.role === 'assistant' && last.content ? s.messages : history;
          messages.current = kept;
          return { messages: kept, running: false, error };
        });
      }
    },
    [qc],
  );

  const send = useCallback(
    (content: string) => {
      const text = content.trim();
      if (!text) return;
      void ask([...messages.current, { role: 'user', content: text }]);
    },
    [ask],
  );

  /** Asks again for the last answer. */
  const retry = useCallback(() => {
    const history = messages.current;
    const last = history.at(-1);
    void ask(last?.role === 'assistant' ? history.slice(0, -1) : history);
  }, [ask]);

  const stop = useCallback(() => {
    ctrl.current?.abort();
    ctrl.current = null;
    setState((s) => {
      const last = s.messages.at(-1);
      const kept = last?.role === 'assistant' && !last.content ? s.messages.slice(0, -1) : s.messages;
      messages.current = kept;
      return { messages: kept, running: false, error: null };
    });
  }, []);

  return { state, send, stop, retry };
}
