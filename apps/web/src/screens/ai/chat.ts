// The chat with the assistant: the conversation so far goes to the server with each message, together with
// the context (what is being written and the message answered in Écrire, the message open in Courrier), and
// the answer streams back. Contract: `ai.chat` (packages/contract/src/api/ai.ts, specs/api/ai.md#aichat); the
// mock is mocks/aiChat.ts.
//
//   POST /api/ai/chat      Accept: text/event-stream      X-Requested-With: Plimail
//   200 text/event-stream:  `event: delta` `data: {"text": "..."}` (any number of times, pieces to append),
//                           then `event: done` `data: {}`; or `event: error` `data: {"error": "...", "code": AiErrorCode, "retryAfter"?: n}`.
//                           Search mode (`context.search`): `event: search` `data: {"query"}` for each search the
//                           model runs, and one `event: found` `data: {"messages": AiFoundMessage[]}` before `done`.
//                           The Assistant of Courrier sends `found` too, when its text cites messages as `[m1]`:
//                           the messages cited, each with its `ref`.
//   Errors before the first byte are JSON `{ error, code }` with the same codes and statuses as `ai.run`.
import { NetworkError } from '@plimail/client';
import { type AiFoundMessage, AiErrorCode as Codes, SseDelta, SseFound, SseSearch } from '@plimail/contract';
import { spellCitations } from './citations.ts';
import { AiRunError, codeOf, errorOf, retryAfterOf, sseParser } from './run.ts';

export const CHAT_PATH = '/api/ai/chat';

export type ChatMessage = {
  role: 'user' | 'assistant';
  content: string;
  /** Search mode: the searches the model ran for this answer, as it ran them. */
  searches?: string[];
  /** Search mode: the messages found, from the server's rows. */
  found?: AiFoundMessage[];
  /** The Assistant of Courrier: the messages its text cites as `[m1]`, from the server's rows. */
  cited?: AiFoundMessage[];
  /** A question of the user: the mail that went with it, shown as a tile on the turn. */
  mail?: AiFoundMessage;
};

export type ChatContext = {
  /** What is being written, as plain text; null in Courrier, where nothing is. */
  draft: { subject: string; text: string; to: string[] } | null;
  /** The message answered, with a draft only: the server reads that mail itself. */
  replyTo: { messageId: string } | null;
  /** The message open in Courrier, without a draft only: read by the server like `replyTo`. */
  message?: { messageId: string } | null;
  /** "Chercher dans mes mails": the model searches the user's mail. Without a draft and a message only. */
  search?: boolean;
};

export type ChatRequest = { messages: ChatMessage[]; context: ChatContext };

/** Longest conversation sent: the oldest messages go first. */
export const CHAT_MAX_MESSAGES = 30;

const mailLine = (f: AiFoundMessage) =>
  [f.date?.slice(0, 10), f.fromName || f.fromEmail, f.subject].filter(Boolean).join(' · ');

/** Longest message the server takes (AI_CHAT_MAX_CONTENT). */
const MAX_CONTENT = 20_000;

/**
 * A message as the server takes it: role and text. An answer of search mode carries the messages it listed
 * (subject, sender, date), so that "only the ones of 2025" can search again from there.
 * An earlier question carries the name of the mail it was about: the server reads only the one joined now.
 */
export function wireMessage(m: ChatMessage, last = false): { role: ChatMessage['role']; content: string } {
  if (m.mail && !last)
    return { role: m.role, content: `${m.content}\n\n[Mail: ${mailLine(m.mail)}]`.slice(0, MAX_CONTENT) };
  // The refs are those of one request: sent again they would name nothing, so they go as what they stood for.
  if (m.cited?.length)
    return { role: m.role, content: spellCitations(m.content, m.cited).slice(0, MAX_CONTENT) };
  if (!m.found?.length) return { role: m.role, content: m.content };
  const list = m.found.map(mailLine).join('\n');
  return { role: m.role, content: `${m.content}\n\n[Listed:\n${list}]`.slice(0, MAX_CONTENT) };
}

export type ChatAnswer = { text: string; found?: AiFoundMessage[] };

export async function streamChat(
  request: ChatRequest,
  opts: {
    signal?: AbortSignal;
    onText?: (text: string) => void;
    /** Search mode: a search the model runs now. */
    onSearch?: (query: string) => void;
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
  let found: AiFoundMessage[] | undefined;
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
    } else if (event === 'found') {
      const list = SseFound.safeParse(json);
      if (!list.success) failure = new AiRunError('unknown', 'unreadable found event');
      else found = list.data.messages;
    } else if (event === 'done') {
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
  return found ? { text, found } : { text };
}
