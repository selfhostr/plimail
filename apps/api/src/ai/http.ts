// How a provider call leaves the server. Two paths:
// - an address a user typed, or a vendor's: the outbound guard (mail/outbound.ts): https only, every
//   address public, the socket pinned to the checked address, no redirect followed (the request carries
//   the user's key, which must not be repeated to another host);
// - the operator's own address from the environment (`AI_OLLAMA_URL`, `AI_OPENAI_COMPATIBLE_URL`): a plain
//   fetch, http and private addresses allowed, redirects not followed either.
// Both stop at the deadline and at a byte cap. Nothing here logs: the body holds mail, the headers a key.
import { guardedFetch, type Outbound, OutboundError } from '../mail/outbound.ts';

export type AiHttpRequest = {
  /** `GET` for a provider's public list of models (ai/models.ts); everything else is a `POST`. */
  method?: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  /** A JSON text, or the bytes of a multipart form (speech-to-text); none on a `GET`. */
  body?: string | Uint8Array;
  /** The operator's own address: no outbound guard. */
  trusted: boolean;
  /** The client went away. */
  signal?: AbortSignal;
};

export type AiHttpResponse = {
  status: number;
  headers: Headers;
  /** The body as it arrives. Throws AiHttpError. */
  chunks(): AsyncIterable<Uint8Array>;
  /** Closes the connection without reading the rest. */
  cancel(): void;
};

export type AiHttp = (req: AiHttpRequest) => Promise<AiHttpResponse>;

export type AiHttpFailure = 'unreachable' | 'timeout' | 'refused' | 'too_large';

export class AiHttpError extends Error {
  override name = 'AiHttpError';
  readonly reason: AiHttpFailure;
  constructor(reason: AiHttpFailure, message: string) {
    super(message);
    this.reason = reason;
  }
}

/** Largest answer read from a provider. Mail-sized texts are far below it. */
export const AI_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

function fromOutbound(err: unknown): AiHttpError {
  if (err instanceof AiHttpError) return err;
  if (err instanceof OutboundError) {
    if (err.reason === 'timeout') return new AiHttpError('timeout', 'the provider did not answer in time');
    if (err.reason === 'too_large') return new AiHttpError('too_large', 'the provider answer is too large');
    if (err.reason === 'blocked' || err.reason === 'protocol' || err.reason === 'redirects') {
      return new AiHttpError('refused', 'the provider address is not allowed');
    }
  }
  return new AiHttpError('unreachable', 'the provider could not be reached');
}

export type AiHttpOptions = {
  outbound: Outbound;
  timeoutMs: number;
  /** The fetch of the trusted path (tests may replace it). */
  fetch?: typeof fetch;
};

export function createAiHttp(opts: AiHttpOptions): AiHttp {
  const doFetch = opts.fetch ?? fetch;
  return async (req) => {
    if (!req.trusted) {
      try {
        const res = await guardedFetch(opts.outbound, req.url, {
          method: req.method ?? 'POST',
          headers: req.headers,
          body: req.body,
          // The answer of a non-streamed completion only starts when the model is done.
          headersTimeoutMs: opts.timeoutMs,
          timeoutMs: opts.timeoutMs,
          signal: req.signal,
          followRedirects: false,
          anyPort: true,
        });
        return {
          status: res.status,
          headers: res.headers,
          cancel: () => res.cancel(),
          chunks: () => mapErrors(res.stream(AI_MAX_RESPONSE_BYTES)),
        };
      } catch (err) {
        throw fromOutbound(err);
      }
    }

    const deadline = req.signal
      ? AbortSignal.any([AbortSignal.timeout(opts.timeoutMs), req.signal])
      : AbortSignal.timeout(opts.timeoutMs);
    let res: Response;
    try {
      res = await doFetch(req.url, {
        method: req.method ?? 'POST',
        headers: req.headers,
        body: req.body as string | Uint8Array<ArrayBuffer> | undefined,
        redirect: 'manual',
        signal: deadline,
      });
    } catch {
      if (deadline.aborted) throw new AiHttpError('timeout', 'the provider did not answer in time');
      throw new AiHttpError('unreachable', 'the provider could not be reached');
    }
    const body = res.body;
    return {
      status: res.status,
      headers: res.headers,
      cancel: () => {
        body?.cancel().catch(() => {});
      },
      chunks: () => readCapped(body, deadline),
    };
  };
}

async function* mapErrors(source: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array> {
  try {
    yield* source;
  } catch (err) {
    throw fromOutbound(err);
  }
}

async function* readCapped(
  body: ReadableStream<Uint8Array> | null,
  deadline: AbortSignal,
): AsyncIterable<Uint8Array> {
  if (!body) return;
  const reader = body.getReader();
  let size = 0;
  let ended = false;
  try {
    for (;;) {
      let part: Awaited<ReturnType<typeof reader.read>>;
      try {
        part = await reader.read();
      } catch {
        if (deadline.aborted) throw new AiHttpError('timeout', 'the provider did not answer in time');
        throw new AiHttpError('unreachable', 'the provider connection failed');
      }
      if (part.done) break;
      size += part.value.byteLength;
      if (size > AI_MAX_RESPONSE_BYTES)
        throw new AiHttpError('too_large', 'the provider answer is too large');
      yield part.value;
    }
    ended = true;
  } finally {
    if (!ended) reader.cancel().catch(() => {});
  }
}
