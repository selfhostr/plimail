// The chat with the assistant: the conversation so far goes to the server with each message, together with
// the context (what is being written and the message answered in Écrire, the message open in Courrier), and
// the answer streams back. Contract: `ai.chat` (packages/contract/src/api/ai.ts, specs/api/ai.md#aichat); the
// mock is mocks/aiChat.ts.
//
//   POST /api/ai/chat      Accept: text/event-stream      X-Requested-With: Plimail
//   200 text/event-stream:  `event: delta` `data: {"text": "..."}` (any number of times, pieces to append),
//                           then `event: done` `data: {}`; or `event: error` `data: {"error": "...", "code": AiErrorCode, "retryAfter"?: n}`.
//   Errors before the first byte are JSON `{ error, code }` with the same codes and statuses as `ai.run`.
import { NetworkError } from '@plimail/client';
import { AiErrorCode as Codes, SseDelta } from '@plimail/contract';
import { AiRunError, codeOf, errorOf, retryAfterOf, sseParser } from './run.ts';

export const CHAT_PATH = '/api/ai/chat';

export type ChatMessage = { role: 'user' | 'assistant'; content: string };

export type ChatContext = {
  /** What is being written, as plain text; null in Courrier, where nothing is. */
  draft: { subject: string; text: string; to: string[] } | null;
  /** The message answered, with a draft only: the server reads that mail itself. */
  replyTo: { messageId: string } | null;
  /** The message open in Courrier, without a draft only: read by the server like `replyTo`. */
  message?: { messageId: string } | null;
};

export type ChatRequest = { messages: ChatMessage[]; context: ChatContext };

/** Longest conversation sent: the oldest messages go first. */
export const CHAT_MAX_MESSAGES = 30;

export async function streamChat(
  request: ChatRequest,
  opts: { signal?: AbortSignal; onText?: (text: string) => void; fetch?: typeof fetch } = {},
): Promise<string> {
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
      body: JSON.stringify({ ...request, messages: request.messages.slice(-CHAT_MAX_MESSAGES) }),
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
  return text;
}
