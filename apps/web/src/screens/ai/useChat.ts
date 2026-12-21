// The state of one conversation with the assistant. In Écrire it lives as long as the message being written:
// closing the panel keeps it, closing Écrire drops it. In Courrier it is kept in `memory` (one conversation per
// message), so that coming back to a message finds what was said about it.
import { ApiError } from '@plimail/client';
import { type AiFoundMessage, ai } from '@plimail/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../app/api.ts';
import { type ChatContext, type ChatMessage, streamChat } from './chat.ts';
import { AiRunError } from './run.ts';

export type ChatState = {
  messages: ChatMessage[];
  /** The assistant is answering: its message is the last, still growing. */
  running: boolean;
  error: unknown;
};

/** Where a conversation is kept between two mounts: read once on mount, written when it settles. */
export type ChatMemory = {
  load: () => ChatMessage[];
  save: (messages: ChatMessage[]) => void;
  /** The saved conversation (server side) these messages belong to, so that a return goes on with it. */
  loadId?: () => string | null;
  saveId?: (id: string | null) => void;
};

/** What the server keeps of a message: its text, and the searches and messages found in search mode. */
const stored = (m: ChatMessage) => ({
  role: m.role,
  content: m.content,
  ...(m.searches?.length ? { searches: m.searches } : {}),
  // The citations of the Assistant are kept as `found`; their `ref` tells them from a list of search mode.
  // On a question of the user, `found` is the mail that went with it.
  ...(m.found || m.cited || m.mail ? { found: m.found ?? m.cited ?? (m.mail ? [m.mail] : []) } : {}),
});

/** Without its empty answer: what a conversation cut short keeps. */
const settled = (list: ChatMessage[]) => {
  const last = list.at(-1);
  return last?.role === 'assistant' && !last.content && !last.found ? list.slice(0, -1) : list;
};

export function useChat(context: () => ChatContext, memory?: ChatMemory) {
  const [state, setState] = useState<ChatState>(() => ({
    messages: memory?.load() ?? [],
    running: false,
    error: null,
  }));
  const ctrl = useRef<AbortController | null>(null);
  const latest = useRef(context);
  latest.current = context;
  const messages = useRef<ChatMessage[]>(state.messages);
  const shown = useRef(state.messages);
  shown.current = state.messages;
  const kept = useRef(memory);
  kept.current = memory;
  const qc = useQueryClient();
  // The saved conversation this one is: set by the first save, by opening one from the history.
  const [savedId, setSavedId] = useState<string | null>(() => memory?.loadId?.() ?? null);
  const saved = useRef(savedId);
  // Bumped when the conversation is replaced (new, opened): a save still under way must not claim the new one.
  const generation = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const adopt = useCallback((id: string | null) => {
    saved.current = id;
    setSavedId(id);
    kept.current?.saveId?.(id);
  }, []);

  /** Saves a settled conversation, one save at a time: the first creates it, the next ones replace its messages. */
  const persist = useCallback(
    (list: ChatMessage[]) => {
      if (list.length === 0) return;
      const gen = generation.current;
      const body = { messages: list.map(stored) };
      queue.current = queue.current.then(async () => {
        if (gen !== generation.current) return;
        try {
          let id = saved.current;
          if (id) {
            try {
              await api.call(ai.updateConversation, { params: { id }, body });
            } catch (err) {
              // Deleted meanwhile (another tab): the conversation is saved again as a new one.
              if (!(err instanceof ApiError && err.status === 404)) throw err;
              id = null;
            }
          }
          if (!id) {
            const created = await api.call(ai.createConversation, { body });
            if (gen === generation.current) adopt(created.id);
          }
          void qc.invalidateQueries({ queryKey: [ai.listConversations.id] });
        } catch {
          // The history is a convenience: a failed save never breaks the conversation.
        }
      });
    },
    [adopt, qc],
  );

  // Leaving (another message, the panel closed) stops the answer; what it had written so far is kept.
  useEffect(
    () => () => {
      ctrl.current?.abort();
      kept.current?.save(settled(shown.current));
    },
    [],
  );

  const ask = useCallback(
    async (history: ChatMessage[]) => {
      ctrl.current?.abort();
      const c = new AbortController();
      ctrl.current = c;
      messages.current = history;
      setState({ messages: [...history, { role: 'assistant', content: '' }], running: true, error: null });
      try {
        // The draft is read now, not when the panel opened: it is what the user has written since.
        const search = latest.current().search === true;
        let partial: ChatMessage = { role: 'assistant', content: '' };
        const show = (next: ChatMessage) => {
          partial = next;
          if (ctrl.current === c) setState((s) => ({ ...s, messages: [...history, next] }));
        };
        const answer = await streamChat(
          { messages: history, context: latest.current() },
          {
            signal: c.signal,
            onText: (text) => show({ ...partial, content: text }),
            onSearch: (query) => show({ ...partial, searches: [...(partial.searches ?? []), query] }),
          },
        );
        if (ctrl.current !== c) return;
        const done: ChatMessage = { ...partial, role: 'assistant', content: answer.text };
        if (answer.found) {
          // The same event: a list in search mode, the messages its text cites in the Assistant.
          if (search) done.found = answer.found;
          else done.cited = answer.found;
        }
        messages.current = [...history, done];
        kept.current?.save(messages.current);
        persist(messages.current);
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
          const left = last?.role === 'assistant' && last.content ? s.messages : history;
          messages.current = left;
          return { messages: left, running: false, error };
        });
      }
    },
    [qc, persist],
  );

  const send = useCallback(
    (content: string, mail?: AiFoundMessage) => {
      const text = content.trim();
      if (!text) return;
      void ask([...messages.current, { role: 'user', content: text, ...(mail ? { mail } : {}) }]);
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
      const left = settled(s.messages);
      messages.current = left;
      return { messages: left, running: false, error: null };
    });
  }, []);

  /** Starts over: the conversation is forgotten, an answer being written stops. */
  const reset = useCallback(() => {
    ctrl.current?.abort();
    ctrl.current = null;
    messages.current = [];
    kept.current?.save([]);
    generation.current++;
    adopt(null);
    setState({ messages: [], running: false, error: null });
  }, [adopt]);

  /** Reopens a saved conversation: it goes on from there. */
  const open = useCallback(
    async (id: string) => {
      const conversation = await api.call(ai.getConversation, { params: { id } });
      ctrl.current?.abort();
      ctrl.current = null;
      generation.current++;
      const list: ChatMessage[] = conversation.messages.map((m) => {
        const mail = m.role === 'user' ? m.found?.[0] : undefined;
        if (mail) return { role: m.role, content: m.content, mail };
        return m.found?.some((f) => f.ref) ? { role: m.role, content: m.content, cited: m.found } : { ...m };
      });
      messages.current = list;
      kept.current?.save(list);
      adopt(conversation.id);
      setState({ messages: list, running: false, error: null });
    },
    [adopt],
  );

  return { state, send, stop, retry, reset, open, savedId };
}
