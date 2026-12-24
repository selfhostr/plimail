// The chat with the assistant: the conversation so far goes to the server with each message, together with
// the context (what is being written and the message answered in Écrire, the mail or the event open elsewhere), and
// the answer streams back. Contract: `ai.chat` (packages/contract/src/api/ai.ts, specs/api/ai.md#aichat); the
// mock is mocks/aiChat.ts.
//
//   POST /api/ai/chat      Accept: text/event-stream      X-Requested-With: Plimail
//   200 text/event-stream:  `event: delta` `data: {"text": "..."}` (any number of times, pieces to append),
//                           then `event: done` `data: {}`; or `event: error` `data: {"error": "...", "code": AiErrorCode, "retryAfter"?: n}`.
//                           Search mode (`context.search`): `event: search` `data: {"query"}` for each search the
//                           model runs, and one `event: found` `data: {"messages": AiFoundMessage[]}` before `done`.
//                           The Assistant sends `found` too, when its text cites messages as `[m1]` or events as
//                           `[e1]`: those cited, each with its `ref`; and `event: read` `data: AiRead` for each mail
//                           it reads and each look into the calendar, as it does. `event: ask` `data: SseAsk`: what it
//                           wanted to look up in other mails and may not without the user (`context.otherMails`).
//   Errors before the first byte are JSON `{ error, code }` with the same codes and statuses as `ai.run`.
import { NetworkError } from '@plimail/client';
import {
  type AiEventItem,
  type AiFoundMessage,
  type AiRead,
  type AiRunInput,
  AiErrorCode as Codes,
  type ProposedEvent,
  type ProposedOverlap,
  type ProposedTask,
  SseAsk,
  SseDelta,
  SseDone,
  SseFound,
  SseProposal,
  SseRead,
  SseSearch,
} from '@plimail/contract';
import { eventLine, mailLine, spellCitations } from './citations.ts';
import { proposedText } from './proposed.ts';
import { AiRunError, codeOf, errorOf, retryAfterOf, sseParser } from './run.ts';

export const CHAT_PATH = '/api/ai/chat';

export type ChatMessage = {
  role: 'user' | 'assistant';
  content: string;
  /** Search mode: the searches the model ran for this answer, as it ran them. */
  searches?: string[];
  /** Search mode: the messages found, from the server's rows. */
  found?: AiFoundMessage[];
  /** The messages and events the answer cites as `[m1]` and `[e1]`, from the server's rows. */
  cited?: AiFoundMessage[];
  events?: AiEventItem[];
  /** What the assistant went to read by itself for this answer. */
  reads?: AiRead[];
  /** What it wanted to look up in other mails, for the user to allow. */
  asks?: SseAsk;
  /** A question of the user: other mails may be looked at for it. */
  otherMails?: boolean;
  /** A question of the user: the mail that went with it, named above it. */
  mail?: AiFoundMessage & { messageId?: string | null };
  /** A question of the user: the event that went with it. */
  event?: AiEventItem;
  /** A question about a draft: its subject; the draft itself goes with the request. */
  draft?: string;
  /** With a draft: the message it answers went too. `mail` names it when it is known. */
  answered?: boolean;
  /** A question of the user: the files that went with it. */
  files?: { id: string; name: string; size: number }[];
  /** A question put by one of the buttons of the empty conversation: which. */
  kind?: string;
  /** A question answered by an action of its own (`ai.run`) rather than by the chat. */
  run?: AiRunInput;
  /** What "Trouver les tâches" and "Ajouter à l'agenda" found, to be created by the user. */
  tasks?: ProposedTask[];
  proposed?: ProposedEvent | null;
  /** What the calendar has at the time of `proposed` already. */
  overlaps?: ProposedOverlap[];
  /** The model that answered, as the provider names it. */
  model?: string;
  /** The proposal was created: said in its place, so that coming back does not create it twice. */
  outcome?: { created: number; failed: number };
};

export type ChatContext = {
  /** What is being written, as plain text; null in Courrier, where nothing is. */
  draft: { subject: string; text: string; to: string[] } | null;
  /** The message answered, with a draft only: the server reads that mail itself. */
  replyTo: { messageId: string } | null;
  /** The mail the question is about, without a draft only: read by the server like `replyTo`. */
  message?: { messageId: string } | null;
  /** The event the question is about, in place of a mail: read by the server in the user's calendars. */
  event?: { eventId: string; recurrenceId: string | null };
  /** Files the user gave, by id: the server has read them (files.tsx). */
  files?: string[];
  /** The model may look into the calendar. Without a draft only. */
  calendar?: boolean;
  /** The zone days and times are said in. */
  timeZone?: string;
  /** The user agreed that other mails than what is open be looked at for this question. */
  otherMails?: boolean;
  /** "Chercher dans mes mails": the model searches the user's mail. Without a draft and a message only. */
  search?: boolean;
};

export type ChatRequest = { messages: ChatMessage[]; context: ChatContext };

/** Longest conversation sent: the oldest messages go first. */
export const CHAT_MAX_MESSAGES = 30;

/** Longest message the server takes (AI_CHAT_MAX_CONTENT). */
const MAX_CONTENT = 20_000;

/**
 * A message as the server takes it: role and text. An answer of search mode carries the messages it listed
 * (subject, sender, date), so that "only the ones of 2025" can search again from there.
 * An earlier question carries the name of what it was about: the server reads only what is joined now.
 */
export function wireMessage(m: ChatMessage, last = false): { role: ChatMessage['role']; content: string } {
  const about = [
    m.mail && `Mail: ${mailLine(m.mail)}`,
    m.event && `Event: ${eventLine(m.event)}`,
    m.files?.length && `Files: ${m.files.map((f) => f.name).join(', ')}`,
  ]
    .filter(Boolean)
    .join('\n');
  if (about && !last) return { role: m.role, content: `${m.content}\n\n[${about}]`.slice(0, MAX_CONTENT) };
  // The refs are those of one request: sent again they would name nothing, so they go as what they stood for.
  if (m.cited?.length || m.events?.length)
    return { role: m.role, content: spellCitations(keptText(m), m).slice(0, MAX_CONTENT) };
  if (m.proposed) return { role: m.role, content: keptText(m).slice(0, MAX_CONTENT) };
  if (!m.found?.length) return { role: m.role, content: m.content };
  const list = m.found.map(mailLine).join('\n');
  return { role: m.role, content: `${m.content}\n\n[Listed:\n${list}]`.slice(0, MAX_CONTENT) };
}

/** An answer that proposes an event, in words: its text, then the event, once. */
export function keptText(m: ChatMessage): string {
  if (!m.proposed) return m.content;
  const event = proposedText({ event: m.proposed });
  return m.content.includes(event) ? m.content : [m.content, event].filter(Boolean).join('\n\n');
}

export type ChatAnswer = { text: string } & Pick<
  ChatMessage,
  'found' | 'events' | 'asks' | 'proposed' | 'overlaps' | 'model'
>;

export async function streamChat(
  request: ChatRequest,
  opts: {
    signal?: AbortSignal;
    onText?: (text: string) => void;
    /** Search mode: a search the model runs now. */
    onSearch?: (query: string) => void;
    /** A mail or a part of the calendar the model reads now. */
    onRead?: (read: AiRead) => void;
    fetch?: typeof fetch;
  } = {},
): Promise<ChatAnswer> {
  const doFetch = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(CHAT_PATH, {
      method: 'POST',
      headers: {
        Accept: 'text/event-stream',
        'Content-Type': 'application/json',
        'X-Requested-With': 'Plimail',
      },
      body: JSON.stringify({
        ...request,
        messages: request.messages
          .slice(-CHAT_MAX_MESSAGES)
          .map((m, i, all) => wireMessage(m, i === all.length - 1)),
      }),
      credentials: 'same-origin',
      signal: opts.signal,
    });
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') throw err;
    throw new NetworkError('ai.chat', err);
  }
  if (!res.ok) throw await errorOf(res, 'ai.chat');
  if (!res.body) throw new AiRunError('ai_unreachable', 'no stream');

  let text = '';
  let found: Omit<ChatAnswer, 'text'> = {};
  let finished = false;
  let failure: Error | null = null;
  const parser = sseParser(({ event, data }) => {
    if (finished || failure) return;
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      failure = new AiRunError('unknown', `unreadable ${event} event`);
      return;
    }
    if (event === 'delta') {
      const delta = SseDelta.safeParse(json);
      if (!delta.success) return;
      text += delta.data.text;
      opts.onText?.(text);
    } else if (event === 'search') {
      const search = SseSearch.safeParse(json);
      if (search.success) opts.onSearch?.(search.data.query);
    } else if (event === 'read') {
      const read = SseRead.safeParse(json);
      if (read.success) opts.onRead?.(read.data);
    } else if (event === 'found') {
      const list = SseFound.safeParse(json);
      if (!list.success) failure = new AiRunError('unknown', 'unreadable found event');
      else {
        found = {
          ...found,
          found: list.data.messages,
          ...(list.data.events ? { events: list.data.events } : {}),
        };
      }
    } else if (event === 'ask') {
      const asks = SseAsk.safeParse(json);
      if (asks.success) found = { ...found, asks: asks.data };
    } else if (event === 'proposal') {
      const p = SseProposal.safeParse(json);
      if (p.success) {
        found = {
          ...found,
          proposed: p.data.event,
          ...(p.data.overlaps ? { overlaps: p.data.overlaps } : {}),
        };
      }
    } else if (event === 'done') {
      const model = SseDone.safeParse(json).data?.model;
      if (model) found = { ...found, model };
      finished = true;
    } else if (event === 'error') {
      const code = Codes.safeParse((json as { code?: unknown }).code).success ? codeOf(json) : 'unknown';
      failure = new AiRunError(
        code,
        String((json as { error?: unknown }).error ?? 'error'),
        retryAfterOf(json),
      );
    }
  });

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      parser.push(decoder.decode());
      break;
    }
    parser.push(decoder.decode(value, { stream: true }));
    if (finished || failure) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  parser.end();
  if (failure) throw failure;
  // A stream cut before its `done` is a failure, not a shorter answer.
  if (!finished) throw new AiRunError('ai_unreachable', 'the stream ended before its end');
  return { text, ...found };
}
