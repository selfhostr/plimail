// What the page « Services et clés » asks besides the settings themselves (routes/ai.ts): « Tester » for the
// assistant's account and for the transcription, and the models OpenRouter offers with their prices
// (specs/api/ai.md#aitestinstance, chat-voice.md#chatadmintesttranscription). Admins only; a test costs a real
// request, so it is counted; no answer and no log line carries a key or what a provider wrote.
import { type AiModel, ai, chatVoiceRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import { checkAssistant, checkTranscription } from '../ai/check.ts';
import { AI_OFF } from '../ai/config.ts';
import { AiFailure } from '../ai/errors.ts';
import { effectiveInstance, instanceProvider, instanceTarget, loadInstance } from '../ai/instance.ts';
import { isOpenRouter, transcriptionBase } from '../ai/transcription.ts';
import { tooMany } from '../auth/http.ts';
import { transcriptionNow } from '../chat/voiceJobs.ts';
import type { AppEnv } from '../env.ts';
import type { Api } from '../route.ts';

/** Tests an admin may run in ten minutes, the two kinds together. */
export const AI_TESTS_PER_WINDOW = 20;
const WINDOW_MS = 10 * 60 * 1000;

export function registerAiAdminRoutes(api: Api): void {
  const { deps } = api;
  const config = () => deps.ai?.config ?? AI_OFF;
  const admin = { guard: 'admin' as const };
  const testTranscription = chatVoiceRoutes[3];

  const limited = (c: Context<AppEnv>): Response | null => {
    const r = deps.auth.limiter.consume(`ai-test:${c.get('userId')}`, AI_TESTS_PER_WINDOW, WINDOW_MS);
    return r.limited ? tooMany(c, r.resetMs, { error: 'Too many tests. Try again later.' }) : null;
  };

  api.route(
    ai.testInstance,
    async (c) => {
      const cfg = config();
      const inst = await loadInstance(deps.db, deps.log);
      const eff = effectiveInstance(cfg, inst);
      const target = instanceTarget(cfg, eff, inst, deps.config.encryptionKey, deps.log);
      if (!deps.ai || !target) {
        return c.json({ ok: false, model: null, ms: 0, reason: 'not_configured' as const }, 200);
      }
      const refused = limited(c);
      if (refused) return refused;
      const result = await checkAssistant(deps.ai.http, target);
      deps.log.info({ provider: target.provider.id, ...result }, 'assistant account tested');
      return c.json(result, 200);
    },
    admin,
  );

  api.route(
    testTranscription,
    async (c) => {
      const resolved = deps.ai ? await transcriptionNow(deps) : null;
      if (!deps.ai || !resolved) {
        return c.json({ ok: false, model: null, reason: 'not_configured' as const, formats: [] }, 200);
      }
      const refused = limited(c);
      if (refused) return refused;
      const { model } = resolved.target;
      const formats = await checkTranscription(deps.ai.http, resolved);
      deps.log.info({ via: resolved.via, model, formats }, 'transcription service tested');
      return c.json({ ok: formats.every((f) => f.ok), model, reason: null, formats }, 200);
    },
    admin,
  );

  api.route(
    ai.listModels,
    async (c, { query }) => {
      c.header('Cache-Control', 'no-store');
      const cfg = config();
      const inst = await loadInstance(deps.db, deps.log);
      let base: string | null;
      if (query.kind === 'transcription') base = await transcriptionBase(deps.db, cfg, inst, deps.log);
      else {
        const eff = effectiveInstance(cfg, inst);
        const provider = instanceProvider(cfg, eff);
        base = provider?.protocol === 'openai' ? (provider.baseUrl ?? eff.baseUrl) : null;
      }
      if (!deps.ai || !isOpenRouter(base)) return c.json({ models: [] as AiModel[] }, 200);
      try {
        return c.json({ models: await deps.ai.models.list(query.kind) }, 200);
      } catch (err) {
        if (!(err instanceof AiFailure)) throw err;
        deps.log.warn({ kind: query.kind, code: err.code }, 'list of models not read');
        return c.json({ error: 'The list of models could not be read', code: 'ai_unreachable' }, 502);
      }
    },
    admin,
  );
}
