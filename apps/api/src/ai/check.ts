// « Tester » on the administration's page: one short request to the account as it is saved, exactly as a run would
// send it, and what came of it in words an admin can act on (ai/reasons.ts). For the transcription, a built-in
// two-second recording in the two formats the apps record. Nothing of the answers is kept or logged.
import type { AiTestResult, ChatTranscriptionFormatTest } from '@plimail/contract';
import { failureOfHttp, failureOfStatus, unusableAnswer } from './errors.ts';
import type { AiHttp } from './http.ts';
import { buildRequest, readAll, type Target } from './providers.ts';
import { errorText, reasonOfFailure, reasonOfStatus } from './reasons.ts';
import { transcribeNote } from './transcribe.ts';
import type { Resolved } from './transcription.ts';
import { SAMPLE_M4A, SAMPLE_WEBM } from './voiceSamples.ts';

/** An admin is waiting in front of the page. */
export const TEST_TIMEOUT_MS = 30_000;

const PROMPT = {
  system: 'This is a connection test. Answer with the single word OK.',
  user: 'OK?',
  json: false,
};

/** The model a provider says it answered with: all three protocols name it `model`. */
function answeredBy(raw: string): string | null {
  try {
    const data = JSON.parse(raw) as { model?: unknown; error?: unknown } | null;
    if (!data || typeof data !== 'object' || data.error) throw unusableAnswer();
    return typeof data.model === 'string' && data.model ? data.model.slice(0, 200) : null;
  } catch {
    throw unusableAnswer();
  }
}

export async function checkAssistant(http: AiHttp, t: Target): Promise<AiTestResult> {
  const started = Date.now();
  const ms = () => Date.now() - started;
  try {
    const built = buildRequest(t, PROMPT, false);
    const res = await http({
      ...built,
      trusted: t.provider.trusted,
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    });
    if (res.status < 200 || res.status >= 300) {
      const failure = failureOfStatus(res.status, res.headers);
      failure.reason = reasonOfStatus(res.status, await errorText(res));
      throw failure;
    }
    const model = answeredBy(await readAll(res)) ?? t.model;
    return { ok: true, model, ms: ms(), reason: null };
  } catch (err) {
    return { ok: false, model: t.model, ms: ms(), reason: reasonOfFailure(failureOfHttp(err)) };
  }
}

const SAMPLES = [
  { format: 'm4a', contentType: 'audio/mp4', base64: SAMPLE_M4A },
  { format: 'webm', contentType: 'audio/webm', base64: SAMPLE_WEBM },
] as const;

/** Both formats at once, each through the same path as a real note, its second model included. */
export function checkTranscription(http: AiHttp, r: Resolved): Promise<ChatTranscriptionFormatTest[]> {
  return Promise.all(
    SAMPLES.map(async ({ format, contentType, base64 }) => {
      const started = Date.now();
      const done = (o: Pick<ChatTranscriptionFormatTest, 'ok' | 'model' | 'reason'>) => ({
        format,
        ms: Date.now() - started,
        ...o,
      });
      try {
        const out = await transcribeNote(
          http,
          r.target,
          r.fallback,
          { data: Buffer.from(base64, 'base64'), contentType },
          AbortSignal.timeout(TEST_TIMEOUT_MS),
        );
        // The sample speaks: a model that hears nothing in it does not read the format.
        if (!out.text) return done({ ok: false, model: null, reason: 'format' });
        return done({ ok: true, model: out.model, reason: out.left });
      } catch (err) {
        return done({ ok: false, model: null, reason: reasonOfFailure(err) });
      }
    }),
  );
}
