// The AI assistant (specs/api/ai.md): per-user settings and `ai.run`. Off unless the operator allows a
// provider (`AI_PROVIDERS`) and the user turns it on; until then nothing leaves the server. Neither the key
// nor any mail text is logged or sent back.
import { type AiProvider, type AiResult, type AiSettingsData, ai, ReadAction } from '@plimail/contract';
import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { validateHostLiteral } from '../accounts/hosts.ts';
import { AI_OFF, type AiConfig, type AiProviderConfig } from '../ai/config.ts';
import { AiFailure } from '../ai/errors.ts';
import { type AiKeyTarget, openAiKey, sealAiKey } from '../ai/key.ts';
import { threadText } from '../ai/mailText.ts';
import { buildChat, isTimeZone, LANGUAGE_TAG, parseEvent, parseTasks } from '../ai/prompts.ts';
import { complete, deltas, open, type Target } from '../ai/providers.ts';
import { loadAiState, type StoredAiSettings, saveAiSettings, type UserAiState } from '../ai/store.ts';
import type { AppEnv } from '../env.ts';
import { MailOps } from '../mail/engine.ts';
import type { Api } from '../route.ts';

const HOUR_MS = 60 * 60 * 1000;

/** The providers this user may pick: the operator's list, empty when an admin turned AI off for them. */
function available(config: AiConfig, state: UserAiState): AiProviderConfig[] {
  return state.allowed ? config.providers : [];
}

/** `hasKey` is whether a key this user can use is stored (see ai/key.ts), not whether the column is set. */
function view(config: AiConfig, state: UserAiState, hasKey: boolean): AiSettingsData {
  const providers: AiProvider[] = available(config, state).map((p) => ({
    id: p.id,
    label: p.label,
    local: p.local,
    needsKey: p.needsKey,
    needsBaseUrl: p.baseUrl === null,
    defaultModel: p.defaultModel,
  }));
  const s = state.settings;
  const fallback = state.language && LANGUAGE_TAG.test(state.language) ? state.language : 'en';
  return {
    enabled: s.enabled && providers.length > 0,
    provider: s.provider,
    model: s.model,
    baseUrl: s.baseUrl,
    hasKey,
    translateTo: s.translateTo ?? fallback,
    providers,
  };
}

const bad = (c: Context<AppEnv>, code: string, error: string) => c.json({ error, code }, 400);

/** A base URL a user typed: https, no credentials, no query, not a local or private literal. */
function userBaseUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
  if (validateHostLiteral(url.hostname.replace(/^\[|\]$/g, ''))) return null;
  return url.toString().replace(/\/+$/, '');
}

function failure(c: Context<AppEnv>, f: AiFailure): Response {
  return c.json(f.body() as never, f.status);
}

function wantsStream(c: Context<AppEnv>): boolean {
  return (c.req.header('accept') ?? '').toLowerCase().includes('text/event-stream');
}

export function registerAiRoutes(api: Api): void {
  const { deps } = api;
  const config = () => deps.ai?.config ?? AI_OFF;
  const invalidRequest = (c: Context<AppEnv>) => bad(c, 'invalid_request', 'Invalid request');
  // The key is bound to the address a request would go to: the operator's or vendor's for the provider,
  // else the user's own. A row whose provider or address changed (or an operator URL set later) no
  // longer opens the key.
  const targetOf = (userId: string, s: StoredAiSettings): AiKeyTarget => ({
    userId,
    provider: s.provider,
    baseUrl: config().providers.find((p) => p.id === s.provider)?.baseUrl ?? s.baseUrl,
  });
  const keyOf = (userId: string, s: StoredAiSettings) =>
    openAiKey(targetOf(userId, s), s.apiKey, deps.config.encryptionKey, deps.log);

  api.route(ai.getSettings, async (c) => {
    c.header('Cache-Control', 'no-store');
    const userId = c.get('userId');
    const state = await loadAiState(deps.db, userId);
    return c.json(view(config(), state, keyOf(userId, state.settings) !== null), 200);
  });

  api.route(
    ai.updateSettings,
    async (c, { body }) => {
      const userId = c.get('userId');
      const state = await loadAiState(deps.db, userId);
      const providers = available(config(), state);
      const before = state.settings;
      const next: StoredAiSettings = { ...before };

      if (body.provider !== undefined) {
        if (body.provider === null) next.provider = null;
        else if (!providers.some((p) => p.id === body.provider)) {
          return bad(c, 'invalid_provider', 'This provider is not offered on this server');
        } else next.provider = body.provider;
      }
      const provider = providers.find((p) => p.id === next.provider);
      if (next.provider !== before.provider && provider?.baseUrl) next.baseUrl = null;
      if (body.model !== undefined) next.model = body.model?.trim() || null;
      if (body.baseUrl !== undefined) {
        if (!body.baseUrl?.trim()) next.baseUrl = null;
        else {
          if (!provider || provider.baseUrl !== null) {
            return bad(c, 'invalid_base_url', 'This provider does not take an address');
          }
          const url = userBaseUrl(body.baseUrl);
          if (!url) {
            return bad(c, 'invalid_base_url', 'The address must be an https URL on a public host');
          }
          next.baseUrl = url;
        }
      }
      // A key belongs to one provider at one address: it is never sent to another one.
      if (next.provider !== before.provider || next.baseUrl !== before.baseUrl) next.apiKey = null;
      if (body.apiKey !== undefined) {
        const key = body.apiKey?.trim();
        next.apiKey = key ? sealAiKey(targetOf(userId, next), key, deps.config.encryptionKey) : null;
      }
      if (body.translateTo !== undefined) {
        if (!LANGUAGE_TAG.test(body.translateTo)) {
          return bad(c, 'invalid_language', 'translateTo must be a language tag such as "fr" or "pt-BR"');
        }
        next.translateTo = body.translateTo;
      }
      if (body.enabled !== undefined) {
        if (body.enabled && providers.length === 0) {
          return bad(c, 'ai_unavailable', 'The assistant is not available on this server');
        }
        next.enabled = body.enabled;
      }
      await saveAiSettings(deps.db, userId, next);
      return c.json(view(config(), { ...state, settings: next }, keyOf(userId, next) !== null), 200);
    },
    { onInvalid: invalidRequest },
  );

  api.route(
    ai.run,
    async (c, { body }) => {
      const userId = c.get('userId');
      const services = deps.ai;
      const state = await loadAiState(deps.db, userId);
      const providers = services ? available(services.config, state) : [];
      if (!services || providers.length === 0 || !state.settings.enabled) {
        return c.json(
          { error: 'The assistant is turned off: nothing was sent', code: 'ai_disabled' as const },
          403,
        );
      }

      // The request itself.
      const isRead = ReadAction.safeParse(body.action).success;
      const options = body.options ?? {};
      const text = body.text?.trim() ?? '';
      const prompt = options.prompt?.trim() ?? '';
      if (isRead && !body.messageId)
        return bad(c, 'invalid_request', 'messageId is required for this action');
      if (!isRead && body.action !== 'draft' && !text) return bad(c, 'invalid_request', 'text is required');
      if (body.action === 'draft' && !text && !prompt) return bad(c, 'invalid_request', 'prompt is required');
      if (body.action === 'ask' && !prompt) return bad(c, 'invalid_request', 'prompt is required');
      const language = options.language ?? view(services.config, state, false).translateTo;
      if (!LANGUAGE_TAG.test(language)) return bad(c, 'invalid_request', 'language is not a language tag');
      const timeZone = options.timeZone ?? 'UTC';
      if (!isTimeZone(timeZone)) return bad(c, 'invalid_request', 'timeZone is not a known time zone');

      // The user's provider.
      const s = state.settings;
      const provider = providers.find((p) => p.id === s.provider);
      const baseUrl = provider?.baseUrl ?? s.baseUrl;
      const apiKey = openAiKey(
        { userId, provider: provider?.id ?? null, baseUrl },
        s.apiKey,
        deps.config.encryptionKey,
        deps.log,
      );
      const model = s.model ?? provider?.defaultModel ?? null;
      if (!provider || !baseUrl || !model || (provider.needsKey && !apiKey)) {
        return c.json(
          {
            error: 'The assistant needs a provider, its address, a model or a key first',
            code: 'ai_not_configured' as const,
          },
          409,
        );
      }

      // The instance's own limits.
      const quota = services.limiter.consume(`ai:${userId}`, services.config.runsPerHour, HOUR_MS);
      if (quota.limited) {
        return c.json(
          {
            error: 'Too many assistant requests, try again later',
            code: 'ai_quota' as const,
            retryAfter: Math.ceil(quota.resetMs / 1000),
          },
          429,
        );
      }
      const inFlight = services.running.get(userId) ?? 0;
      if (inFlight >= services.config.maxConcurrent) {
        services.limiter.release(`ai:${userId}`);
        return c.json(
          {
            error: 'Another assistant request is still running',
            code: 'ai_quota' as const,
            retryAfter: null,
          },
          429,
        );
      }

      // Counted before the first await, so two requests at once cannot both pass the check.
      services.running.set(userId, inFlight + 1);
      let handedToStream = false;
      // Aborted when the client goes, or by the shutdown (`AiRuns.abortAll`) before the server closes.
      const abort = new AbortController();
      const untrack = services.runs.track(abort);
      const done = () => {
        untrack();
        const n = (services.running.get(userId) ?? 1) - 1;
        if (n <= 0) services.running.delete(userId);
        else services.running.set(userId, n);
      };
      const clientGone = c.req.raw.signal;
      const signal = clientGone ? AbortSignal.any([abort.signal, clientGone]) : abort.signal;
      const started = Date.now();
      const logFailure = (f: AiFailure) =>
        deps.log.warn(
          {
            provider: provider.id,
            action: body.action,
            status: f.status,
            code: f.code,
            ms: Date.now() - started,
          },
          'ai run failed',
        );
      try {
        // The mail, read here, from the user's own rows.
        let mail: string | undefined;
        if (isRead) {
          mail = await threadText(
            deps.db,
            new MailOps(deps.engine, deps.log),
            deps.log,
            userId,
            body.messageId ?? '',
          );
          if (mail === undefined) {
            services.limiter.release(`ai:${userId}`);
            return c.json({ error: 'Message not found' }, 404);
          }
        }
        const chat = buildChat({
          action: body.action,
          mail,
          text,
          prompt,
          language,
          tone: options.tone,
          timeZone,
          now: services.now(),
        });
        const target: Target = { provider, baseUrl, apiKey, model };
        const structured = body.action === 'tasks' || body.action === 'event';
        if (structured || !wantsStream(c)) {
          const answer = await complete(services.http, target, chat, signal);
          const result: AiResult = { action: body.action, text: structured ? '' : answer.trim() };
          if (body.action === 'tasks') result.tasks = parseTasks(answer);
          if (body.action === 'event') result.event = parseEvent(answer);
          return c.json(result, 200);
        }
        // Errors up to here (refused, unreachable, quota) are JSON: the stream starts only on a 2xx.
        const res = await open(services.http, target, chat, true, signal);
        handedToStream = true;
        return streamSSE(c, async (stream) => {
          stream.onAbort(() => abort.abort());
          let full = '';
          try {
            for await (const piece of deltas(target, res)) {
              full += piece;
              await stream.writeSSE({ event: 'delta', data: JSON.stringify({ text: piece }) });
            }
            const result: AiResult = { action: body.action, text: full.trim() };
            await stream.writeSSE({ event: 'result', data: JSON.stringify(result) });
          } catch (err) {
            const f =
              err instanceof AiFailure
                ? err
                : new AiFailure(
                    502,
                    'ai_unreachable',
                    'The AI provider stopped before the end of its answer',
                  );
            logFailure(f);
            if (!stream.aborted) {
              await stream.writeSSE({
                event: 'error',
                data: JSON.stringify({ error: f.message, code: f.code }),
              });
            }
          } finally {
            done();
          }
        });
      } catch (err) {
        if (!(err instanceof AiFailure)) throw err;
        logFailure(err);
        return failure(c, err);
      } finally {
        if (!handedToStream) done();
      }
    },
    { onInvalid: (c) => bad(c, 'invalid_request', 'Invalid request') },
  );
}
