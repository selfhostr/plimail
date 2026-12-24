// The state of the conversation with the assistant, kept in `memory` between two openings of the panel. A question
// carries what it is about (`mail`, `event`, `draft`), and what goes to the server is read from the question itself:
// what is written above it is what was sent, also when it is asked again.
import { ApiError } from '@plimail/client';
import { type AiEventItem, type AiFoundMessage, type AiResult, ai } from '@plimail/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../app/api.ts';
import { type ChatContext, type ChatMessage, keptText, streamChat } from './chat.ts';
import { proposedText } from './proposed.ts';
import { AiRunError, runAi } from './run.ts';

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

/** The rows of the contract, without what only this browser knows of the open mail or event. */
const mailRow = ({
  messageId: _m,
  thread: _t,
  ...mail
}: AiFoundMessage & { messageId?: unknown; thread?: unknown }) => mail as AiFoundMessage;
const eventRow = ({ id: _i, guests: _g, ...event }: AiEventItem & { id?: unknown; guests?: unknown }) =>
  event as AiEventItem;

/** What the server keeps of a message: its text, what it was about, and what was found and read for it. */
const stored = (m: ChatMessage) => ({
  role: m.role,
  content: keptText(m),
  ...(m.searches?.length ? { searches: m.searches } : {}),
  // The citations of the Assistant are kept as `found`; their `ref` tells them from a list of search mode.
  // On a question of the user, `found` is the mail that went with it.
  ...(m.found || m.cited || m.mail ? { found: m.found ?? m.cited ?? (m.mail ? [mailRow(m.mail)] : []) } : {}),
  ...(m.event ? { event: eventRow(m.event) } : {}),
  ...(m.files?.length ? { files: m.files } : {}),
  ...(m.events?.length ? { events: m.events } : {}),
  ...(m.reads?.length ? { reads: m.reads } : {}),
  ...(m.model ? { model: m.model } : {}),
});

/** Without its empty answer: what a conversation cut short keeps. */
const settled = (list: ChatMessage[]) => {
  const last = list.at(-1);
  return last?.role === 'assistant' && !last.content && !last.found && !last.proposed && !last.asks
    ? list.slice(0, -1)
    : list;
};

/** The answer of an action: its text, and what it proposes to create. */
const actionAnswer = (r: AiResult): Partial<ChatMessage> => ({
  ...(r.action === 'tasks'
    ? { content: proposedText({ tasks: r.tasks ?? [] }), tasks: r.tasks ?? [] }
    : r.action === 'event'
      ? {
          content: proposedText({ event: r.event ?? null }),
          proposed: r.event ?? null,
          ...(r.overlaps ? { overlaps: r.overlaps } : {}),
        }
      : { content: r.text }),
  ...(r.model ? { model: r.model } : {}),
});

export function useChat(context: (question: ChatMessage) => ChatContext, memory?: ChatMemory) {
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
        const question = history.at(-1) as ChatMessage;
        let partial: ChatMessage = { role: 'assistant', content: '' };
        const show = (next: ChatMessage) => {
          partial = next;
          if (ctrl.current === c) setState((s) => ({ ...s, messages: [...history, next] }));
        };
        const onText = (text: string) => show({ ...partial, content: text });
        let done: ChatMessage;
        if (question.run) {
          const result = await runAi(question.run, { signal: c.signal, onText });
          done = { ...partial, ...actionAnswer(result) };
        } else {
          // The draft is read now, not when the panel opened: it is what the user has written since.
          const context = latest.current(question);
          const answer = await streamChat(
            { messages: history, context },
            {
              signal: c.signal,
              onText,
              onSearch: (query) => show({ ...partial, searches: [...(partial.searches ?? []), query] }),
              onRead: (read) => show({ ...partial, reads: [...(partial.reads ?? []), read] }),
            },
          );
          const { text, found, ...rest } = answer;
          done = { ...partial, ...rest, content: text };
          // The same event: a list in search mode, the messages its text cites in the Assistant.
          if (found) done[context.search ? 'found' : 'cited'] = found;
        }
        if (ctrl.current !== c) return;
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
    (question: Omit<ChatMessage, 'role'>) => {
      const content = question.content.trim();
      if (!content) return;
      void ask([...messages.current, { ...question, role: 'user', content }]);
    },
    [ask],
  );

  /** What a proposal became, kept with it. */
  const settle = useCallback((index: number, outcome: ChatMessage['outcome']) => {
    const list = messages.current.map((m, i) => (i === index ? { ...m, outcome } : m));
    messages.current = list;
    kept.current?.save(list);
    setState((s) => ({ ...s, messages: s.messages.map((m, i) => (i === index ? { ...m, outcome } : m)) }));
  }, []);

  /** Asks again for the last answer. */
  const retry = useCallback(() => {
    const history = messages.current;
    const last = history.at(-1);
    void ask(last?.role === 'assistant' ? history.slice(0, -1) : history);
  }, [ask]);

  /** Asks the last question again, other mails allowed this time. */
  const allowOtherMails = useCallback(() => {
    const history = messages.current;
    const at = history.findLastIndex((m) => m.role === 'user');
    const question = history[at];
    if (question) void ask([...history.slice(0, at), { ...question, otherMails: true }]);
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
        const { found, ...rest } = m;
        if (m.role === 'user') return { ...rest, ...(found?.[0] ? { mail: found[0] } : {}) };
        // An answer of the Assistant that cites only events has an empty list of messages.
        const cites = found?.some((f) => f.ref) || m.events?.length;
        return found ? { ...rest, [cites ? 'cited' : 'found']: found } : rest;
      });
      messages.current = list;
      kept.current?.save(list);
      adopt(conversation.id);
      setState({ messages: list, running: false, error: null });
    },
    [adopt],
  );

  return { state, send, settle, stop, retry, allowOtherMails, reset, open, savedId };
}
