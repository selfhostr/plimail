// A failure of `ai.run` with the status and code the frontend words it from (specs/api/ai.md#errors).
// The message is ours, never a provider's text: a provider error body can echo the request.
import type { AiErrorCode, AiTestReason } from '@plimail/contract';
import { AiHttpError } from './http.ts';

export class AiFailure extends Error {
  override name = 'AiFailure';
  readonly status: 400 | 403 | 404 | 409 | 429 | 502;
  readonly code: AiErrorCode | 'invalid_request' | null;
  readonly retryAfter: number | null;
  /** The provider's own HTTP status when it answered with one (never sent back: ours is `status`). */
  readonly upstream: number | null;
  /** What the provider's own words said it was, where they were read (ai/reasons.ts). */
  reason: AiTestReason | null = null;
  /** The provider was asked and did not answer in time: it may well have done, and billed, the work. */
  timedOut = false;
  constructor(
    status: AiFailure['status'],
    code: AiFailure['code'],
    message: string,
    retryAfter: number | null = null,
    upstream: number | null = null,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.upstream = upstream;
  }

  /** The JSON body of the answer. */
  body(): Record<string, unknown> {
    const out: Record<string, unknown> = { error: this.message };
    if (this.code) out.code = this.code;
    if (this.code === 'ai_quota') out.retryAfter = this.retryAfter;
    return out;
  }
}

export const unusableAnswer = () =>
  new AiFailure(502, 'ai_provider_error', 'The assistant answered with something that could not be used');

/** Seconds of a `Retry-After` header (seconds or an HTTP date); null when absent or unreadable. */
export function retryAfterSeconds(value: string | null, now: number = Date.now()): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Math.min(Number(v), 86_400);
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.min(Math.ceil((at - now) / 1000), 86_400));
}

/** A provider's non-2xx status as our answer. */
export function failureOfStatus(status: number, headers: Headers): AiFailure {
  if (status === 429) {
    return new AiFailure(
      429,
      'ai_quota',
      'The AI provider refused: quota or rate limit reached',
      retryAfterSeconds(headers.get('retry-after')),
      429,
    );
  }
  if (status === 401 || status === 403) {
    return new AiFailure(502, 'ai_provider_error', 'The AI provider refused the key');
  }
  if (status === 404) {
    return new AiFailure(502, 'ai_provider_error', 'The AI provider does not know this model or address');
  }
  if (status >= 300 && status < 400) {
    return new AiFailure(
      502,
      'ai_provider_error',
      'The AI provider redirected the request; check its address',
    );
  }
  return new AiFailure(
    502,
    'ai_provider_error',
    `The AI provider answered with an error (${status})`,
    null,
    status,
  );
}

/** A transport failure as our answer. */
export function failureOfHttp(err: unknown): AiFailure {
  if (err instanceof AiFailure) return err;
  if (err instanceof AiHttpError) {
    if (err.reason === 'too_large') return unusableAnswer();
    if (err.reason === 'refused') {
      return new AiFailure(502, 'ai_unreachable', 'The AI provider address is not allowed on this server');
    }
    if (err.reason === 'timeout') {
      const failure = new AiFailure(502, 'ai_unreachable', 'The AI provider did not answer in time');
      failure.timedOut = true;
      return failure;
    }
  }
  return new AiFailure(502, 'ai_unreachable', 'The AI provider could not be reached');
}
