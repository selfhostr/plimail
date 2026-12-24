// One call to `ai.run`, streamed when the server streams. `call()` of `packages/client` reads whole JSON
// bodies, so this is the one place of the assistant that does its own fetch: same headers, same errors.
import { ApiError, LockedError, NetworkError, SessionExpiredError, saysError } from '@plimail/client';
import {
  type AiErrorCode,
  type AiResult,
  type AiRunInput,
  ai,
  AiErrorCode as Codes,
  AiResult as Result,
  SseDelta,
} from '@plimail/contract';

export type SseEvent = { event: string; data: string };

/**
 * Splits a `text/event-stream` into events. Feed it chunks as they come; it keeps the unfinished tail.
 * Comment lines (`:`) are skipped, several `data:` lines join with a newline, as the spec says.
 */
export function sseParser(onEvent: (e: SseEvent) => void) {
  let buffer = '';
  /** The last chunk ended on a CR: an LF that starts the next one belongs to the same line end. */
  let afterCR = false;
  let event = 'message';
  let data: string[] = [];
  const line = (raw: string) => {
    if (raw === '') {
      if (data.length > 0) onEvent({ event, data: data.join('\n') });
      event = 'message';
      data = [];
      return;
    }
    if (raw.startsWith(':')) return;
    const colon = raw.indexOf(':');
    const field = colon === -1 ? raw : raw.slice(0, colon);
    let value = colon === -1 ? '' : raw.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  };
  return {
    push(chunk: string) {
      const text = afterCR && chunk.startsWith('\n') ? chunk.slice(1) : chunk;
      afterCR = text.endsWith('\r');
      buffer += text;
      const lines = buffer.split(/\r\n|\r|\n/);
      buffer = lines.pop() ?? '';
      for (const l of lines) line(l);
    },
    end() {
      if (buffer !== '') line(buffer);
      buffer = '';
      line('');
    },
  };
}

/** A failure of the assistant, with the code the UI words it from. */
export class AiRunError extends Error {
  override name = 'AiRunError';
  readonly code: AiErrorCode | 'unknown';
  readonly retryAfter: number | null;
  constructor(code: AiErrorCode | 'unknown', message: string, retryAfter: number | null = null) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function codeOf(body: unknown): AiErrorCode | 'unknown' {
  const parsed = Codes.safeParse((body as { code?: unknown } | null)?.code);
  return parsed.success ? parsed.data : 'unknown';
}

export function retryAfterOf(body: unknown): number | null {
  const { retryAfter, resetAfter } = (body ?? {}) as { retryAfter?: unknown; resetAfter?: unknown };
  // The daily limit says its hours in a field of its own.
  const v = resetAfter ?? retryAfter;
  return typeof v === 'number' ? v : null;
}

export async function errorOf(res: Response, route: string = ai.run.id): Promise<Error> {
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: a proxy's page. The status says enough.
  }
  if (res.status === 401 && saysError(body)) return new SessionExpiredError(route, res.status, body);
  if (res.status === 423) return new LockedError(route, res.status, body);
  const code = codeOf(body);
  if (code !== 'unknown')
    return new AiRunError(code, new ApiError(route, res.status, body).message, retryAfterOf(body));
  // A gateway in front of the API that times out says nothing about the provider: still "unreachable".
  if (res.status === 502 || res.status === 504) return new AiRunError('ai_unreachable', `HTTP ${res.status}`);
  return new ApiError(route, res.status, body);
}

function parseResult(data: unknown): AiResult {
  const parsed = Result.safeParse(data);
  if (!parsed.success) throw new AiRunError('unknown', 'response of ai.run does not match the contract');
  return parsed.data;
}

export type RunOptions = {
  signal?: AbortSignal;
  /** Called with the whole text so far, each time a piece arrives. */
  onText?: (text: string) => void;
  fetch?: typeof fetch;
};

/** Runs one action. Resolves with the final result; `onText` sees the text grow when it streams. */
export async function runAi(input: AiRunInput, opts: RunOptions = {}): Promise<AiResult> {
  const doFetch = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(ai.run.path, {
      method: 'POST',
      headers: {
        Accept: 'text/event-stream, application/json',
        'Content-Type': 'application/json',
        'X-Requested-With': 'Plimail',
      },
      body: JSON.stringify(input),
      credentials: 'same-origin',
      signal: opts.signal,
    });
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') throw err;
    throw new NetworkError(ai.run.id, err);
  }
  if (!res.ok) throw await errorOf(res);

  const type = res.headers.get('content-type') ?? '';
  if (!type.includes('text/event-stream') || !res.body) {
    const result = parseResult(await res.json());
    opts.onText?.(result.text);
    return result;
  }

  let text = '';
  let result: AiResult | null = null;
  let failure: Error | null = null;
  const parser = sseParser(({ event, data }) => {
    if (result || failure) return;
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
    } else if (event === 'result') {
      try {
        result = parseResult(json);
      } catch (err) {
        failure = err as Error;
      }
    } else if (event === 'error') {
      failure = new AiRunError(
        codeOf(json),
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
    if (result || failure) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  parser.end();
  if (failure) throw failure;
  // A stream cut before its `result` event is a failure, not a shorter answer.
  if (!result) throw new AiRunError('ai_unreachable', 'the stream ended before its result');
  const final: AiResult = result;
  if (final.text !== text) opts.onText?.(final.text);
  return final;
}
