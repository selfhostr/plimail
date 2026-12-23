// Why a provider refused, in the few words an admin can act on (`AiTestReason`): a wrong key, no credit left, an
// unknown model, an audio format the model does not take. Providers say the last two with the same 400, so the
// start of their answer is read to tell them apart. That text is matched here and dropped: it can echo the request
// and is never logged nor sent back (ai/errors.ts).
import type { AiTestReason } from '@plimail/contract';
import { AiFailure } from './errors.ts';
import type { AiHttpResponse } from './http.ts';

/** How much of an error answer is read: a provider's own words come first. */
const ERROR_MAX_CHARS = 4096;

/** The start of an error answer, as text; empty when it cannot be read. The rest is dropped. */
export async function errorText(res: AiHttpResponse): Promise<string> {
  const decoder = new TextDecoder();
  let out = '';
  try {
    for await (const chunk of res.chunks()) {
      out += decoder.decode(chunk, { stream: true });
      if (out.length >= ERROR_MAX_CHARS) break;
    }
  } catch {
    // What was read is enough, or there is nothing to read.
  }
  res.cancel();
  return out.slice(0, ERROR_MAX_CHARS);
}

const CREDIT = /insufficient[_ ](?:quota|credit|funds|balance)|out of credit|payment required|billing/i;
const FORMAT =
  /(?:unsupported|invalid|unrecogni[sz]ed|unknown|not supported|(?:does not|doesn't) support|could not|cannot|unable|failed)[^"\n]{0,80}(?:format|codec|audio|file|media|mime|decode|container|extension)|(?:format|codec|file type|media type|mime|extension)[^"\n]{0,60}(?:not supported|unsupported|invalid|not allowed|must be)|supported (?:file )?(?:formats|types|extensions)/i;
const MODEL =
  /model[^"\n]{0,120}(?:not (?:a valid|found|exist|available)|does not exist|unknown)|(?:not a valid|unknown|invalid|no such) model|no (?:allowed )?(?:endpoints|providers)|model_not_found/i;

/** What a non-2xx answer means. `body`: how it starts. */
export function reasonOfStatus(status: number, body: string): AiTestReason {
  if (status === 402) return 'credit';
  if (status === 401) return 'key';
  if (CREDIT.test(body) && (status === 400 || status === 403 || status === 429)) return 'credit';
  if (status === 403) return 'key';
  if (status === 429) return 'quota';
  if (status === 415) return 'format';
  if (MODEL.test(body)) return 'model';
  if (FORMAT.test(body)) return 'format';
  return status === 404 ? 'model' : 'error';
}

/** The same, for a failure that already happened. */
export function reasonOfFailure(err: unknown): AiTestReason {
  if (!(err instanceof AiFailure)) return 'error';
  if (err.reason) return err.reason;
  if (err.code === 'ai_quota') return 'quota';
  return err.code === 'ai_unreachable' ? 'unreachable' : 'error';
}
