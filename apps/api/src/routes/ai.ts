// The AI assistant (specs/api/ai.md): per-user settings, the instance's account (admins), `ai.run` and
// `ai.chat`. Off unless the instance offers an account (its own, or providers for a user's own) and the user
// turns it on; until then nothing leaves the server. No key and no mail text is logged or sent back.
import {
  AI_ASSISTANT_MAX_READS,
  AI_ASSISTANT_MAX_ROUNDS,
  AI_ASSISTANT_READ_MAX_CHARS,
  AI_ATTACHMENT_MAX_CHARS,
  AI_CALENDAR_MAX_CALLS,
  AI_FILE_MAX_BYTES,
  AI_SEARCH_MAX_SEARCHES,
  type AiInstanceSettingsData,
  type AiProvider,
  type AiResult,
  type AiSettingsData,
  ai,
  CHAT_VOICE_SUMMARY_MIN_WORDS,
  type ChatTranscriptionSettings,
  chatVoiceRoutes,
  type ProposedEvent,
  ReadAction,
} from '@plimail/contract';
import { UUID_RE } from '@plimail/smtp';
import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { validateHostLiteral } from '../accounts/hosts.ts';
import { MAX_QUESTION_CHARS } from '../ai/budget.ts';
import { AI_OFF, type AiConfig, type AiProviderConfig } from '../ai/config.ts';
import {
  createConversation,
  deleteConversation,
  deleteConversations,
  getConversation,
  listConversations,
  updateConversation,
} from '../ai/conversations.ts';
import { AiFailure } from '../ai/errors.ts';
import { CALENDAR_TOOLS, CalendarSession, eventText, overlapsOf } from '../ai/events.ts';
import { AiFiles, filesForModel, fileView, type OpenFile } from '../ai/files.ts';
import { fileText } from '../ai/fileText.ts';
import {
  type EffectiveInstance,
  effectiveInstance,
  type InstanceState,
  instanceKeyTarget,
  instanceProvider,
  instanceTarget,
  loadInstance,
  personalOffer,
  type StoredInstance,
  saveInstance,
} from '../ai/instance.ts';
import { type AiKeyTarget, openAiKey, sealAiKey } from '../ai/key.ts';
import { messageText, threadText } from '../ai/mailText.ts';
import { seesImages } from '../ai/modelTraits.ts';
import {
  buildChat,
  buildChatConversation,
  buildVoiceSummary,
  isTimeZone,
  LANGUAGE_TAG,
  parseEvent,
  parseTasks,
} from '../ai/prompts.ts';
import {
  type Chat,
  complete,
  completeRound,
  deltas,
  open,
  type Seen,
  type Target,
  type ToolDef,
  type ToolRound,
  toolResults,
} from '../ai/providers.ts';
import { loadResources } from '../ai/resources.ts';
import { ASSISTANT_TOOLS, type MailAttachments, SEARCH_TOOLS, SearchSession } from '../ai/search.ts';
import type { AiServices } from '../ai/services.ts';
import { loadAiState, type StoredAiSettings, saveAiSettings, type UserAiState } from '../ai/store.ts';
import {
  defaultModelFor,
  loadTranscription,
  resolveTranscription,
  saveTranscription,
  transcriberOf,
  transcriptionKeyTarget,
} from '../ai/transcription.ts';
import { type Where, whereOf } from '../ai/where.ts';
import { logAuthEvent } from '../auth/events.ts';
import { clientIp } from '../auth/http.ts';
import { DEFAULT_WORKING_HOURS, sanitizeWorkingHours } from '../auth/preferences.ts';
import { calendarRuntime } from '../calendar/runtime.ts';
import { shownOccurrence } from '../calendar/shown.ts';
import { conversationMemberIds, conversationOf, placeOf } from '../chat/store.ts';
import { messageIdOfVoice, saveSummary, voiceForSummary } from '../chat/voice.ts';
import { transcriptionNow } from '../chat/voiceJobs.ts';
import type { AppEnv } from '../env.ts';
import { attachmentsOf, BODY_FETCH_TIMEOUT_MS, bodyRow, withTimeout } from '../mail/body.ts';
import { MailOps } from '../mail/engine.ts';
import { refOf } from '../mail/store.ts';
import type { Api } from '../route.ts';
import {
  deleteUpload,
  storeUpload,
  UPLOADS_FULL,
  UPLOADS_PER_MINUTE,
  uploadName,
  uploadType,
} from '../send/uploads.ts';

const HOUR_MS = 60 * 60 * 1000;

const wire = (p: AiProviderConfig): AiProvider => ({
  id: p.id,
  label: p.label,
  local: p.local,
  needsKey: p.needsKey,
  needsBaseUrl: p.baseUrl === null,
  defaultModel: p.defaultModel,
});

/**
 * What a user may use: the providers of an account of their own, and the instance's account when it is ready
 * (`target` holds its key in clear: it never leaves the server). Nothing when an admin turned AI off for them.
 */
type Policy = {
  offer: AiProviderConfig[];
  instance: Target | null;
  /** Questions a day on the instance's account; null: no limit. */
  dailyLimit: number | null;
};

/** A few short sentences are asked for; a provider that writes more is cut there. */
const VOICE_SUMMARY_MAX_CHARS = 2000;

/** `personal` when the user picked a provider of their own and may use one; else the instance's account. */
function sourceOf(policy: Policy, s: StoredAiSettings): 'instance' | 'personal' {
  return s.provider !== null && policy.offer.length > 0 ? 'personal' : 'instance';
}

const available = (policy: Policy) => policy.offer.length > 0 || policy.instance !== null;

function translateTo(state: UserAiState): string {
  const fallback = state.language && LANGUAGE_TAG.test(state.language) ? state.language : 'en';
  return state.settings.translateTo ?? fallback;
}

/** `hasKey` is whether a key this user can use is stored (see ai/key.ts), not whether the column is set. */
function view(
  policy: Policy,
  state: UserAiState,
  hasKey: boolean,
  /** Who gets the text on the instance's account, and the voice notes. */
  to: { instance: Where | null; voiceNotes: AiSettingsData['voiceNotes'] },
): AiSettingsData {
  const s = state.settings;
  const i = policy.instance;
  return {
    enabled: s.enabled && available(policy),
    source: sourceOf(policy, s),
    instance: i && to.instance ? { provider: i.provider.id, model: i.model, ...to.instance } : null,
    provider: s.provider,
    model: s.model,
    baseUrl: s.baseUrl,
    hasKey,
    translateTo: translateTo(state),
    providers: policy.offer.map(wire),
    ...(to.voiceNotes ? { voiceNotes: to.voiceNotes } : {}),
  };
}

const bad = (c: Context<AppEnv>, code: string, error: string) => c.json({ error, code }, 400);

/** A base URL a user typed: https, no credentials, no query, not a local or private literal. */
export function userBaseUrl(raw: string): string | null {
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
  const files = new AiFiles(deps.db);
  const config = () => deps.ai?.config ?? AI_OFF;
  const invalidRequest = (c: Context<AppEnv>) => bad(c, 'invalid_request', 'Invalid request');
  const forbidden = (c: Context<AppEnv>, code: string, error: string) => c.json({ error, code }, 403);
  // The key is bound to the address a request would go to: the operator's or vendor's for the provider,
  // else the user's own. A row whose provider or address changed (or an operator URL set later) no
  // longer opens the key.
  const targetOf = (userId: string, s: StoredAiSettings): AiKeyTarget => ({
    userId,
    provider: s.provider,
    baseUrl: config().catalog.find((p) => p.id === s.provider)?.baseUrl ?? s.baseUrl,
  });
  const keyOf = (userId: string, s: StoredAiSettings) =>
    openAiKey(targetOf(userId, s), s.apiKey, deps.config.encryptionKey, deps.log);

  const instanceTargetOf = (cfg: AiConfig, eff: EffectiveInstance, inst: InstanceState) =>
    instanceTarget(cfg, eff, inst, deps.config.encryptionKey, deps.log);

  async function policyOf(cfg: AiConfig, state: UserAiState): Promise<Policy> {
    if (!state.allowed || !deps.ai) return { offer: [], instance: null, dailyLimit: null };
    const inst = await loadInstance(deps.db, deps.log);
    const eff = effectiveInstance(cfg, inst);
    return {
      offer: personalOffer(cfg, eff),
      instance: instanceTargetOf(cfg, eff, inst),
      dailyLimit: eff.dailyLimit,
    };
  }

  /** Who transcribes the notes this person sends: nobody when they are in no chat, or when AI is off for them. */
  async function voiceNotesOf(userId: string, state: UserAiState): Promise<AiSettingsData['voiceNotes']> {
    if (!state.allowed || !deps.ai || !(await placeOf(deps.db, userId))) return undefined;
    const resolved = await transcriptionNow(deps);
    if (!resolved) return undefined;
    const eff = effectiveInstance(config(), await loadInstance(deps.db, deps.log));
    return transcriberOf(resolved, instanceProvider(config(), eff), deps.mailAccounts.resolveHost);
  }

  async function goesTo(userId: string, state: UserAiState, policy: Policy) {
    const i = policy.instance;
    const [instance, voiceNotes] = await Promise.all([
      i ? whereOf(i.provider, i.baseUrl, deps.mailAccounts.resolveHost) : null,
      voiceNotesOf(userId, state),
    ]);
    return { instance, voiceNotes };
  }

  api.route(ai.getSettings, async (c) => {
    c.header('Cache-Control', 'no-store');
    const userId = c.get('userId');
    const state = await loadAiState(deps.db, userId);
    const policy = await policyOf(config(), state);
    const to = await goesTo(userId, state, policy);
    return c.json(view(policy, state, keyOf(userId, state.settings) !== null, to), 200);
  });

  api.route(
    ai.updateSettings,
    async (c, { body }) => {
      const userId = c.get('userId');
      const state = await loadAiState(deps.db, userId);
      const policy = await policyOf(config(), state);
      const providers = policy.offer;
      const before = state.settings;
      const next: StoredAiSettings = { ...before };

      if (body.provider !== undefined) {
        if (body.provider === null) next.provider = null;
        else if (providers.length === 0 && policy.instance) {
          return forbidden(
            c,
            'ai_personal_disabled',
            "An administrator does not allow personal accounts: the instance's account is used",
          );
        } else if (!providers.some((p) => p.id === body.provider)) {
          return bad(c, 'invalid_provider', 'This provider is not offered on this server');
        } else next.provider = body.provider;
      }
      // The instance's account is the admin's: its provider, address, model and key are not the user's to set.
      if (
        sourceOf(policy, next) === 'instance' &&
        [body.model, body.baseUrl, body.apiKey].some((v) => typeof v === 'string' && v.trim() !== '')
      ) {
        return forbidden(
          c,
          'ai_instance_managed',
          "The instance's account is set by an administrator: choose a provider of your own to change it",
        );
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
        if (body.enabled && !available(policy)) {
          return bad(c, 'ai_unavailable', 'The assistant is not available on this server');
        }
        next.enabled = body.enabled;
      }
      await saveAiSettings(deps.db, userId, next);
      const to = await goesTo(userId, state, policy);
      return c.json(view(policy, { ...state, settings: next }, keyOf(userId, next) !== null, to), 200);
    },
    { onInvalid: invalidRequest },
  );

  // ── The instance's account (admins; the guard re-reads `users.is_admin`) ──

  function instanceView(cfg: AiConfig, inst: InstanceState): AiInstanceSettingsData {
    const eff = effectiveInstance(cfg, inst);
    const provider = instanceProvider(cfg, eff);
    const hasKey =
      provider !== undefined &&
      openAiKey(instanceKeyTarget(provider, eff), inst.apiKey, deps.config.encryptionKey, deps.log) !== null;
    return {
      provider: eff.provider,
      baseUrl: eff.baseUrl,
      model: eff.model,
      hasKey,
      allowPersonal: eff.allowPersonal,
      dailyLimit: eff.dailyLimit,
      fromEnvironment: eff.fromEnvironment,
      ready: instanceTargetOf(cfg, eff, inst) !== null,
      providers: cfg.catalog.map(wire),
      personalProviders: personalOffer(cfg, { ...eff, allowPersonal: true, fromEnvironment: false }).map(
        (p) => p.id,
      ),
    };
  }

  api.route(
    ai.getInstance,
    async (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(instanceView(config(), await loadInstance(deps.db, deps.log)), 200);
    },
    { guard: 'admin' },
  );

  api.route(
    ai.updateInstance,
    async (c, { body }) => {
      const cfg = config();
      const inst = await loadInstance(deps.db, deps.log);
      const before = effectiveInstance(cfg, inst);
      const next: StoredInstance = {
        provider: before.provider,
        baseUrl: before.baseUrl,
        model: before.model,
        allowPersonal: before.allowPersonal,
        dailyLimit: before.dailyLimit,
      };
      if (body.provider !== undefined) {
        if (body.provider !== null && !cfg.catalog.some((p) => p.id === body.provider)) {
          return bad(c, 'invalid_provider', 'This provider is not known to this server');
        }
        next.provider = body.provider;
      }
      const provider = cfg.catalog.find((p) => p.id === next.provider);
      if (next.provider !== before.provider && (!provider || provider.baseUrl)) next.baseUrl = null;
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
      if (body.allowPersonal !== undefined) next.allowPersonal = body.allowPersonal;
      if (body.dailyLimit !== undefined) next.dailyLimit = body.dailyLimit;
      const target = instanceKeyTarget(provider, { ...next, fromEnvironment: false });
      // As for a user's key: a key is never sent to another provider or address than the one it was given for.
      let apiKey: string | null | undefined;
      if (next.provider !== before.provider || next.baseUrl !== before.baseUrl) apiKey = null;
      if (body.apiKey !== undefined) {
        const key = body.apiKey?.trim();
        apiKey = key && provider ? sealAiKey(target, key, deps.config.encryptionKey) : null;
      }
      await saveInstance(deps.db, next, apiKey);
      const actor = await deps.db
        .selectFrom('users')
        .select('username')
        .where('id', '=', c.get('userId'))
        .executeTakeFirst();
      await logAuthEvent(deps.db, deps.log, 'admin_ai_update', {
        userId: c.get('userId'),
        username: actor?.username ?? null,
        actorUsername: actor?.username ?? null,
        ip: clientIp(c),
        success: true,
      });
      const saved: InstanceState = { stored: next, apiKey: apiKey === undefined ? inst.apiKey : apiKey };
      return c.json(instanceView(cfg, saved), 200);
    },
    { guard: 'admin', onInvalid: invalidRequest },
  );

  // ── The speech-to-text service of the chat's voice notes (specs/api/chat-voice.md; admins) ──

  async function transcriptionView(): Promise<ChatTranscriptionSettings> {
    const cfg = config();
    const [own, inst] = await Promise.all([
      loadTranscription(deps.db, deps.log),
      loadInstance(deps.db, deps.log),
    ]);
    const inForce = (state: typeof own) =>
      resolveTranscription(cfg, state, inst, deps.config.encryptionKey, deps.log);
    const resolved = inForce(own);
    // What would serve without an address of the admin's.
    const shared = inForce({ stored: { baseUrl: null, model: null }, apiKey: null });
    const ownKey =
      own.stored.baseUrl !== null &&
      openAiKey(
        transcriptionKeyTarget(own.stored.baseUrl),
        own.apiKey,
        deps.config.encryptionKey,
        deps.log,
      ) !== null;
    const envKey =
      own.stored.baseUrl === null &&
      cfg.transcription.baseUrl !== null &&
      openAiKey(
        transcriptionKeyTarget(cfg.transcription.baseUrl),
        own.apiKey,
        deps.config.encryptionKey,
        deps.log,
      ) !== null;
    return {
      baseUrl: own.stored.baseUrl,
      model: own.stored.model,
      hasKey: ownKey || envKey,
      defaultModel: defaultModelFor(cfg, inst, own.stored),
      via: resolved?.via ?? null,
      shared: shared?.via === 'own' ? null : (shared?.via ?? null),
      off: own.stored.off === true,
      ready: resolved !== null && deps.ai !== undefined,
    };
  }

  const [summarizeVoice, getTranscription, updateTranscription] = chatVoiceRoutes;

  api.route(
    getTranscription,
    async (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(await transcriptionView(), 200);
    },
    { guard: 'admin' },
  );

  api.route(
    updateTranscription,
    async (c, { body }) => {
      const own = await loadTranscription(deps.db, deps.log);
      const next = { ...own.stored };
      if (body.off !== undefined) next.off = body.off;
      if (body.model !== undefined) next.model = body.model?.trim() || null;
      if (body.baseUrl !== undefined) {
        if (!body.baseUrl?.trim()) next.baseUrl = null;
        else {
          const url = userBaseUrl(body.baseUrl);
          if (!url) {
            return bad(c, 'invalid_base_url', 'The address must be an https URL on a public host');
          }
          next.baseUrl = url;
        }
      }
      // As for every AI key: a key is never sent to another address than the one it was given for.
      let apiKey: string | null | undefined;
      if (next.baseUrl !== own.stored.baseUrl) apiKey = null;
      if (body.apiKey !== undefined) {
        const key = body.apiKey?.trim();
        const bindTo = next.baseUrl ?? config().transcription.baseUrl;
        apiKey =
          key && bindTo ? sealAiKey(transcriptionKeyTarget(bindTo), key, deps.config.encryptionKey) : null;
      }
      await saveTranscription(deps.db, next, apiKey);
      const actor = await deps.db
        .selectFrom('users')
        .select('username')
        .where('id', '=', c.get('userId'))
        .executeTakeFirst();
      await logAuthEvent(deps.db, deps.log, 'admin_ai_update', {
        userId: c.get('userId'),
        username: actor?.username ?? null,
        actorUsername: actor?.username ?? null,
        ip: clientIp(c),
        success: true,
      });
      return c.json(await transcriptionView(), 200);
    },
    { guard: 'admin', onInvalid: invalidRequest },
  );

  type Ready = { services: AiServices; state: UserAiState; policy: Policy };

  /** First check of a request that would reach a provider: 403 when the assistant is off for this user. */
  async function ready(c: Context<AppEnv>, userId: string): Promise<Ready | Response> {
    const services = deps.ai;
    const state = await loadAiState(deps.db, userId);
    const policy = await policyOf(config(), state);
    if (!services || !available(policy) || !state.settings.enabled) {
      return c.json(
        { error: 'The assistant is turned off: nothing was sent', code: 'ai_disabled' as const },
        403,
      );
    }
    return { services, state, policy };
  }

  /** The account the user's runs go to, with its address, model and key: 409 when one is missing. */
  function targetFor(c: Context<AppEnv>, userId: string, r: Ready): Target | Response {
    const s = r.state.settings;
    const notConfigured = () =>
      c.json(
        {
          error: 'The assistant needs a provider, its address, a model or a key first',
          code: 'ai_not_configured' as const,
        },
        409,
      );
    if (sourceOf(r.policy, s) === 'instance') return r.policy.instance ?? notConfigured();
    const provider = r.policy.offer.find((p) => p.id === s.provider);
    const baseUrl = provider?.baseUrl ?? s.baseUrl;
    const apiKey = openAiKey(
      { userId, provider: provider?.id ?? null, baseUrl },
      s.apiKey,
      deps.config.encryptionKey,
      deps.log,
    );
    const model = s.model ?? provider?.defaultModel ?? null;
    if (!provider || !baseUrl || !model || (provider.needsKey && !apiKey)) return notConfigured();
    return { provider, baseUrl, apiKey, model };
  }

  type Admitted = {
    /** Aborted when the client goes or the server stops. */
    signal: AbortSignal;
    abort: AbortController;
    /** Ends the run: frees its concurrency slot and its shutdown handle. Call once. */
    done(): void;
    /** Gives back the hourly unit (nothing was sent). */
    refund(): void;
    /** Characters this run sent to the provider and got back so far, as they count. */
    spent(): number;
  };

  /**
   * The instance's own limits: what the person used of its account today, the hourly quota, then the runs in flight.
   * 429 when one is reached. What goes through `target` is counted from here on.
   */
  function admit(c: Context<AppEnv>, r: Ready, userId: string, target: Target): Admitted | Response {
    const { services, policy } = r;
    // An account of one's own is one's own to spend.
    const shared = sourceOf(policy, r.state.settings) === 'instance';
    const wait = shared ? services.budget.wait(userId, policy.dailyLimit) : 0;
    if (wait > 0) {
      return c.json(
        {
          error: 'The daily limit of the assistant is reached, try again later',
          code: 'ai_quota' as const,
          // Clients count `retryAfter` down in minutes: hours go in a field of their own, and those that do not know
          // it say that the quota is reached, without a time.
          retryAfter: wait <= HOUR_MS ? Math.ceil(wait / 1000) : null,
          resetAfter: Math.ceil(wait / 1000),
        },
        429,
      );
    }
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
        { error: 'Another assistant request is still running', code: 'ai_quota' as const, retryAfter: null },
        429,
      );
    }
    // Counted before the first await, so two requests at once cannot both pass the check.
    services.running.set(userId, inFlight + 1);
    // Aborted when the client goes, or by the shutdown (`AiRuns.abortAll`) before the server closes.
    const abort = new AbortController();
    const untrack = services.runs.track(abort);
    const clientGone = c.req.raw.signal;
    const day = shared ? services.budget.meter(userId) : null;
    let spent = 0;
    target.meter = {
      add: (chars) => {
        spent += chars;
        day?.add(chars);
      },
    };
    return {
      abort,
      spent: () => spent,
      signal: clientGone ? AbortSignal.any([abort.signal, clientGone]) : abort.signal,
      done: () => {
        untrack();
        const n = (services.running.get(userId) ?? 1) - 1;
        if (n <= 0) services.running.delete(userId);
        else services.running.set(userId, n);
      },
      refund: () => services.limiter.release(`ai:${userId}`),
    };
  }

  const logFailureOf =
    (target: Target, action: string, started: number) =>
    (f: AiFailure): void =>
      deps.log.warn(
        { provider: target.provider.id, action, status: f.status, code: f.code, ms: Date.now() - started },
        'ai run failed',
      );

  /** A failure after the first byte: the frontend gets one `error` event, our words, never the provider's. */
  const streamFailure = (err: unknown): AiFailure =>
    err instanceof AiFailure
      ? err
      : new AiFailure(502, 'ai_unreachable', 'The AI provider stopped before the end of its answer');

  const readThread = (userId: string, messageId: string) =>
    threadText(deps.db, new MailOps(deps.engine, deps.log), deps.log, userId, messageId);

  // ── chat.summarizeVoice (specs/api/chat-voice.md#chatsummarizevoice) ──

  api.route(summarizeVoice, async (c, { params }) => {
    const userId = c.get('userId');
    const notFound = () => c.json({ error: 'Not found', code: 'chat_not_found' }, 404);
    const seat = await placeOf(deps.db, userId);
    if (!seat || !(await conversationOf(deps.db, seat.orgId, userId, params.id))) return notFound();
    const note = await voiceForSummary(deps.db, seat.orgId, params.id, params.attachmentId);
    if (!note) return notFound();
    const t = note.transcript;
    // Cached: the same text for every member, no provider call and no quota.
    if (t.summary) return c.json({ summary: t.summary, transcript: t }, 200);
    if (t.status !== 'done' || t.text === null) {
      return c.json({ error: 'The transcription is not ready', code: 'chat_voice_no_transcript' }, 409);
    }
    if (t.words < CHAT_VOICE_SUMMARY_MIN_WORDS) {
      return c.json(
        { error: 'The transcription is short enough to read', code: 'chat_voice_too_short' },
        409,
      );
    }
    const r = await ready(c, userId);
    if (r instanceof Response) return r;
    const target = targetFor(c, userId, r);
    if (target instanceof Response) return target;
    const run = admit(c, r, userId, target);
    if (run instanceof Response) return run;
    const logFailure = logFailureOf(target, 'voice_summary', Date.now());
    try {
      const answer = (await complete(r.services.http, target, buildVoiceSummary(t.text), run.signal))
        .trim()
        .slice(0, VOICE_SUMMARY_MAX_CHARS);
      if (!answer) throw new AiFailure(502, 'ai_provider_error', 'The assistant answered with nothing');
      // The account is this member's own, and so may be the model or the server behind it: what it answers is theirs
      // to read, not a summary that the others see under someone's voice.
      if (sourceOf(r.policy, r.state.settings) === 'personal') {
        return c.json({ summary: answer, transcript: { ...t, summary: answer } }, 200);
      }
      await saveSummary(deps.db, seat.orgId, params.attachmentId, answer);
      // What was saved is what everyone reads (a concurrent summary may have won: the cache is the truth).
      const saved = (await voiceForSummary(deps.db, seat.orgId, params.id, params.attachmentId))?.transcript;
      const summary = saved?.summary ?? answer;
      const transcript = { ...(saved ?? t), summary };
      const messageId = await messageIdOfVoice(deps.db, seat.orgId, params.attachmentId);
      if (messageId) {
        for (const id of new Set(await conversationMemberIds(deps.db, seat.orgId, params.id))) {
          try {
            deps.hub.send(id, {
              type: 'chat',
              kind: 'voice',
              conversationId: params.id,
              messageId,
              attachmentId: params.attachmentId,
              transcript,
            });
          } catch (err) {
            deps.log.warn({ err }, 'voice summary event not sent');
          }
        }
      }
      return c.json({ summary, transcript }, 200);
    } catch (err) {
      if (!(err instanceof AiFailure)) throw err;
      logFailure(err);
      return failure(c, err);
    } finally {
      run.done();
    }
  });

  api.route(
    ai.run,
    async (c, { body }) => {
      const userId = c.get('userId');
      const r = await ready(c, userId);
      if (r instanceof Response) return r;
      const { services, state } = r;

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
      const language = options.language ?? translateTo(state);
      if (!LANGUAGE_TAG.test(language)) return bad(c, 'invalid_request', 'language is not a language tag');
      const timeZone = options.timeZone ?? 'UTC';
      if (!isTimeZone(timeZone)) return bad(c, 'invalid_request', 'timeZone is not a known time zone');

      const target = targetFor(c, userId, r);
      if (target instanceof Response) return target;
      const run = admit(c, r, userId, target);
      if (run instanceof Response) return run;
      let handedToStream = false;
      const logFailure = logFailureOf(target, body.action, Date.now());
      try {
        // The mail, read here, from the user's own rows.
        let mail: string | undefined;
        if (isRead) {
          mail = await readThread(userId, body.messageId ?? '');
          if (mail === undefined) {
            run.refund();
            return c.json({ error: 'Message not found' }, 404);
          }
        }
        const chat = buildChat({
          action: body.action,
          mail,
          text,
          prompt,
          language,
          timeZone,
          now: services.now(),
        });
        const structured = body.action === 'tasks' || body.action === 'event';
        if (structured || !wantsStream(c)) {
          const seen: Seen = {};
          const answer = await complete(services.http, target, chat, run.signal, seen);
          const result: AiResult = { action: body.action, text: structured ? '' : answer.trim(), ...seen };
          if (body.action === 'tasks') result.tasks = parseTasks(answer);
          if (body.action === 'event') {
            result.event = parseEvent(answer);
            const there = result.event ? await overlapsWith(userId, result.event, timeZone) : [];
            if (there.length) result.overlaps = there;
          }
          return c.json(result, 200);
        }
        // Errors up to here (refused, unreachable, quota) are JSON: the stream starts only on a 2xx.
        const res = await open(services.http, target, chat, true, run.signal);
        handedToStream = true;
        return streamSSE(c, async (stream) => {
          stream.onAbort(() => run.abort.abort());
          let full = '';
          const seen: Seen = {};
          try {
            for await (const piece of deltas(target, res, seen)) {
              full += piece;
              await stream.writeSSE({ event: 'delta', data: JSON.stringify({ text: piece }) });
            }
            const result: AiResult = { action: body.action, text: full.trim(), ...seen };
            await stream.writeSSE({ event: 'result', data: JSON.stringify(result) });
          } catch (err) {
            const f = streamFailure(err);
            logFailure(f);
            if (!stream.aborted) {
              await stream.writeSSE({
                event: 'error',
                data: JSON.stringify({ error: f.message, code: f.code }),
              });
            }
          } finally {
            run.done();
          }
        });
      } catch (err) {
        if (!(err instanceof AiFailure)) throw err;
        logFailure(err);
        return failure(c, err);
      } finally {
        if (!handedToStream) run.done();
      }
    },
    { onInvalid: invalidRequest },
  );

  /** What the user's calendar has at the time of a proposed event. A calendar that cannot be read says nothing. */
  async function overlapsWith(userId: string, event: ProposedEvent, timeZone: string) {
    try {
      const mine = new Set(
        (await calendarRuntime(deps).invites.knownAddresses(userId)).map((a) => a.toLowerCase()),
      );
      return await overlapsOf(deps.db, userId, event, timeZone, mine, (eventId, err) =>
        deps.log.warn({ err, eventId }, 'ai overlap: could not expand an event'),
      );
    } catch (err) {
      deps.log.error({ err }, 'ai overlap failed');
      return [];
    }
  }

  /** The hours the user works, as the agenda shades them. */
  async function workingHours(userId: string): Promise<{ start: number; end: number }> {
    const row = await deps.db
      .selectFrom('users')
      .select('preferences')
      .where('id', '=', userId)
      .executeTakeFirst();
    const stored = (row?.preferences as { workingHours?: unknown } | null)?.workingHours;
    return (
      (sanitizeWorkingHours(stored) as { start: number; end: number } | undefined) ?? DEFAULT_WORKING_HOURS
    );
  }

  /** Model calls of one search message at most: the searches, the reads, `show_results`, then the answer. */
  const SEARCH_ROUNDS = AI_SEARCH_MAX_SEARCHES + AI_ASSISTANT_MAX_READS + 2;

  /**
   * A provider (or a model) that does not take tools refuses the request itself: the Assistant of Courrier then
   * chats without them (specs/api/ai.md#mail-tools). 400 and 422 are what Ollama and the compatible servers
   * answer to `tools` they do not know; 501, a server without function calling.
   */
  const toolsRefused = (err: AiFailure) =>
    err.code === 'ai_provider_error' &&
    (err.upstream === 400 || err.upstream === 422 || err.upstream === 501);

  // Rounds with tools (specs/api/ai.md#search-mode, #mail-tools), not streamed by the provider. The first one
  // is played before the stream opens, so that its failures are JSON like those of a plain chat; a refusal
  // of the tools there goes to `fallback` when there is one.
  async function toolChat(
    c: Context<AppEnv>,
    o: {
      target: Target;
      services: AiServices;
      run: Admitted;
      chat: Chat;
      tools: ToolDef[];
      session: SearchSession;
      calendar?: CalendarSession;
      rounds: number;
      action: 'search' | 'chat';
      /** Search mode: the `found` event (the list) before `done`; the Assistant: the messages its text cites. */
      found: 'list' | 'cited';
      fallback?: () => Promise<Response>;
    },
  ): Promise<Response> {
    const { target, services, run, chat, session } = o;
    let handedToStream = false;
    const logFailure = logFailureOf(target, o.action, Date.now());
    try {
      const exchange: unknown[] = [];
      const round = (last: boolean) =>
        completeRound(
          services.http,
          target,
          chat,
          { tools: o.tools, choice: last ? 'none' : 'auto', exchange },
          run.signal,
        );
      let first: ToolRound;
      try {
        first = await round(false);
      } catch (err) {
        if (!(o.fallback && err instanceof AiFailure && toolsRefused(err))) throw err;
        deps.log.info(
          { provider: target.provider.id, status: err.upstream },
          'ai tools refused, chat without them',
        );
        handedToStream = true;
        return o.fallback();
      }
      handedToStream = true;
      return streamSSE(c, async (stream) => {
        stream.onAbort(() => run.abort.abort());
        try {
          let res = first;
          let played = 1;
          let last = false;
          while (res.calls.length > 0 && !last) {
            exchange.push(res.assistant);
            session.nextRound();
            const results: string[] = [];
            for (const call of res.calls) {
              results.push(
                await session.call(
                  call,
                  (query) => stream.writeSSE({ event: 'search', data: JSON.stringify({ query }) }),
                  (read) => stream.writeSSE({ event: 'read', data: JSON.stringify(read) }),
                ),
              );
            }
            exchange.push(...toolResults(target, res.calls, results));
            played += 1;
            // Out of rounds, or of what one question may send: the model answers with what it has.
            last = played >= o.rounds || run.spent() >= MAX_QUESTION_CHARS;
            res = await round(last);
          }
          const text = res.text.trim();
          if (text) await stream.writeSSE({ event: 'delta', data: JSON.stringify({ text }) });
          if (o.found === 'list') {
            await stream.writeSSE({ event: 'found', data: JSON.stringify({ messages: session.found() }) });
          } else {
            const cited = session.citedBy(text);
            const events = session.eventsCitedBy(text);
            if (cited.length || events.length) {
              const data = { messages: cited, ...(events.length ? { events } : {}) };
              await stream.writeSSE({ event: 'found', data: JSON.stringify(data) });
            }
          }
          const asked = session.asked();
          if (asked) await stream.writeSSE({ event: 'ask', data: JSON.stringify(asked) });
          const proposal = o.calendar?.proposal;
          if (proposal) await stream.writeSSE({ event: 'proposal', data: JSON.stringify(proposal) });
          await stream.writeSSE({
            event: 'done',
            data: JSON.stringify(res.model ? { model: res.model } : {}),
          });
        } catch (err) {
          const f = streamFailure(err);
          logFailure(f);
          if (!stream.aborted) {
            await stream.writeSSE({ event: 'error', data: JSON.stringify(f.body()) });
          }
        } finally {
          run.done();
        }
      });
    } catch (err) {
      if (!(err instanceof AiFailure)) throw err;
      logFailure(err);
      return failure(c, err);
    } finally {
      if (!handedToStream) run.done();
    }
  }

  /** A chat streamed by the provider, piece by piece (no tools). */
  async function streamedChat(
    c: Context<AppEnv>,
    target: Target,
    services: AiServices,
    run: Admitted,
    chat: Chat,
  ): Promise<Response> {
    let handedToStream = false;
    const logFailure = logFailureOf(target, 'chat', Date.now());
    try {
      // Errors up to here (refused, unreachable, quota) are JSON: the stream starts only on a 2xx.
      const res = await open(services.http, target, chat, true, run.signal);
      handedToStream = true;
      return streamSSE(c, async (stream) => {
        stream.onAbort(() => run.abort.abort());
        try {
          const seen: Seen = {};
          for await (const piece of deltas(target, res, seen)) {
            await stream.writeSSE({ event: 'delta', data: JSON.stringify({ text: piece }) });
          }
          await stream.writeSSE({ event: 'done', data: JSON.stringify(seen) });
        } catch (err) {
          const f = streamFailure(err);
          logFailure(f);
          if (!stream.aborted) {
            await stream.writeSSE({ event: 'error', data: JSON.stringify(f.body()) });
          }
        } finally {
          run.done();
        }
      });
    } catch (err) {
      if (!(err instanceof AiFailure)) throw err;
      logFailure(err);
      return failure(c, err);
    } finally {
      if (!handedToStream) run.done();
    }
  }

  const readMessage = (userId: string, messageId: string) =>
    messageText(
      deps.db,
      new MailOps(deps.engine, deps.log),
      deps.log,
      userId,
      messageId,
      // Room for the cut marker within the cap.
      AI_ASSISTANT_READ_MAX_CHARS - 8,
    );

  // A conversation about the mail being written or read (specs/api/ai.md#aichat): always a stream. The context
  // (the draft, the message answered or open) comes with every request and the server reads that message itself.
  // Without a draft the model has the mail tools (search, read) over the user's own mail.
  /** The attachments of the user's own mails, for `read_attachment`. */
  const attachmentsFor = (userId: string, open?: string): MailAttachments => ({
    ...(open ? { open } : {}),
    list: async (id) => {
      const row = await bodyRow(deps.db, userId, id);
      return row && attachmentsOf(row.attachments).filter((a) => a.filename.trim());
    },
    read: async (id, part) => {
      const row = await bodyRow(deps.db, userId, id);
      if (!row) return { ok: false, reason: 'broken' };
      const listed = attachmentsOf(row.attachments).find((a) => a.part === part);
      if (!listed) return { ok: false, reason: 'broken' };
      if (listed.size > AI_FILE_MAX_BYTES * 1.4) return { ok: false, reason: 'too_large' };
      const ops = new MailOps(deps.engine, deps.log);
      const got = await withTimeout(ops.fetchPart(refOf(row), part), BODY_FETCH_TIMEOUT_MS);
      if (!got) return { ok: false, reason: 'broken' };
      if (got.content.byteLength > AI_FILE_MAX_BYTES) return { ok: false, reason: 'too_large' };
      return fileText(userId, got.content, AI_ATTACHMENT_MAX_CHARS);
    },
  });

  // Files given to the assistant (specs/api/ai.md#files). Nothing leaves the server here: a file goes to the
  // provider with the question it is joined to.
  api.route(
    ai.uploadFile,
    async (c) => {
      const userId = c.get('userId');
      const r = await ready(c, userId);
      if (r instanceof Response) return r;
      const target = targetFor(c, userId, r);
      if (target instanceof Response) return target;
      const rate = deps.mailAccounts.rateLimiter.consume(`attach:${userId}`, UPLOADS_PER_MINUTE, 60_000);
      if (rate.limited) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
        return c.json({ error: 'Too many files. Try again in a minute.', code: 'rate_limited' }, 429);
      }
      const name = uploadName(c.req.header('x-filename'));
      if (!name) return c.json({ error: 'Invalid file name' }, 400);
      const data = Buffer.from(await c.req.arrayBuffer());
      if (!data.length) return c.json({ error: 'The file is empty' }, 415);
      if (data.length > AI_FILE_MAX_BYTES) {
        return c.json({ error: 'File too large', maxBytes: AI_FILE_MAX_BYTES }, 413);
      }
      const contentType = uploadType(c.req.header('content-type'));
      const stored = await storeUpload(deps.db, userId, { filename: name, contentType, data }, new Date());
      if (stored === 'full') {
        return c.json(
          { error: UPLOADS_FULL, code: 'attachment_storage_full', maxBytes: AI_FILE_MAX_BYTES },
          413,
        );
      }
      const result = await files.readNew(userId, stored.id, data);
      return c.json(
        fileView({ id: stored.id, name, size: stored.size }, result, seesImages(target.model)),
        201,
      );
    },
    { rawBody: true },
  );

  api.route(ai.deleteFile, async (c, { params }) => {
    files.forget([params.id]);
    const gone = UUID_RE.test(params.id) && (await deleteUpload(deps.db, c.get('userId'), params.id));
    return gone ? c.json({ ok: true as const }, 200) : c.json({ error: 'File not found' }, 404);
  });

  api.route(
    ai.chat,
    async (c, { body }) => {
      const userId = c.get('userId');
      const r = await ready(c, userId);
      if (r instanceof Response) return r;
      const last = body.messages.at(-1);
      if (last?.role !== 'user' || !last.content.trim()) {
        return bad(c, 'invalid_request', 'The last message must be a non-empty message of the user');
      }
      // One mail in context: the one answered while writing, or the one open while reading.
      const { draft, replyTo, message, event, calendar, search, otherMails } = body.context;
      if (draft ? message : replyTo) {
        return bad(
          c,
          'invalid_request',
          draft ? 'message goes without a draft, replyTo with one' : 'replyTo needs a draft',
        );
      }
      if (search && (draft || message)) {
        return bad(c, 'invalid_request', 'search goes without a draft and without a message');
      }
      if ((event && (draft || message || search)) || (calendar && (draft || search))) {
        return bad(c, 'invalid_request', 'event and calendar go without a draft and without search');
      }
      const fileIds = [...new Set(body.context.files ?? [])];
      if (search && fileIds.length) return bad(c, 'invalid_request', 'files go without search');
      const timeZone = body.context.timeZone ?? 'UTC';
      if (!isTimeZone(timeZone)) return bad(c, 'invalid_request', 'Unknown time zone');
      const mailRef = draft ? replyTo : (message ?? null);
      const target = targetFor(c, userId, r);
      if (target instanceof Response) return target;
      const { services } = r;

      const run = admit(c, r, userId, target);
      if (run instanceof Response) return run;
      if (search) {
        return toolChat(c, {
          target,
          services,
          run,
          chat: buildChatConversation({ messages: body.messages, draft: null, search: services.now() }),
          tools: SEARCH_TOOLS,
          session: new SearchSession({
            db: deps.db,
            log: deps.log,
            userId,
            semantic: deps.semantic,
            read: (id) => readMessage(userId, id),
          }),
          rounds: SEARCH_ROUNDS,
          action: 'search',
          found: 'list',
        });
      }
      // Read again on every message, from the user's own rows: a message of someone else is a 404.
      // The same for the event, through what the user's own calendar shows.
      let mail: string | undefined;
      let open: string | undefined;
      const opened: OpenFile[] = [];
      try {
        for (const id of fileIds) {
          const file = await files.open(userId, id, new Date());
          if (!file) {
            run.refund();
            run.done();
            return c.json({ error: 'File not found' }, 404);
          }
          opened.push(file);
        }
        if (event) {
          const occurrence = await shownOccurrence(deps.db, userId, event, timeZone);
          if (!occurrence) {
            run.refund();
            run.done();
            return c.json({ error: 'Event not found' }, 404);
          }
          open = eventText(occurrence, timeZone);
        }
        if (mailRef) {
          mail = await readThread(userId, mailRef.messageId);
          if (mail === undefined) {
            run.refund();
            run.done();
            return c.json({ error: 'Message not found' }, 404);
          }
        }
      } catch (err) {
        run.done();
        throw err;
      }
      const given = opened.length ? filesForModel(opened, seesImages(target.model)) : undefined;
      const model = target.model;
      const plain = buildChatConversation({
        messages: body.messages,
        draft,
        mail,
        event: open,
        files: given,
        model,
      });
      // « Chercher dans mes mails » turned off means no tool at all. The iPhone app says so by leaving `search` out:
      // its request has nothing open and no zone either, which every client with the tools of the Assistant sends.
      const lookedUp =
        search !== false && (mailRef || event || calendar || body.context.timeZone !== undefined);
      if (draft || !lookedUp) return streamedChat(c, target, services, run, plain);
      const addresses = () => calendarRuntime(deps).invites.knownAddresses(userId);
      let about: Awaited<ReturnType<typeof loadResources>>;
      let calendarSession: CalendarSession | undefined;
      try {
        about = await loadResources(deps.db, userId, calendar === true);
        if (calendar) {
          calendarSession = new CalendarSession({
            db: deps.db,
            log: deps.log,
            userId,
            timeZone,
            now: services.now(),
            addresses,
            hours: await workingHours(userId),
          });
        }
      } catch (err) {
        run.done();
        throw err;
      }
      return toolChat(c, {
        ...(calendarSession ? { calendar: calendarSession } : {}),
        target,
        services,
        run,
        chat: buildChatConversation({
          messages: body.messages,
          draft: null,
          mail,
          event: open,
          files: given,
          tools: services.now(),
          about,
          model,
          ...(calendar ? { calendar: { timeZone } } : {}),
        }),
        tools: calendar ? [...ASSISTANT_TOOLS, ...CALENDAR_TOOLS] : ASSISTANT_TOOLS,
        session: new SearchSession({
          db: deps.db,
          log: deps.log,
          userId,
          semantic: deps.semantic,
          read: (id) => readMessage(userId, id),
          attachments: attachmentsFor(userId, message?.messageId),
          lookup: { addresses, now: services.now(), language: r.state.language ?? null },
          ...(calendarSession ? { calendar: calendarSession } : {}),
          ...(otherMails
            ? {}
            : { guard: { open: mail !== undefined || open !== undefined || opened.length > 0 } }),
        }),
        rounds: AI_ASSISTANT_MAX_ROUNDS + (calendar ? AI_CALENDAR_MAX_CALLS : 0),
        action: 'chat',
        found: 'cited',
        fallback: () => streamedChat(c, target, services, run, plain),
      });
    },
    { onInvalid: invalidRequest },
  );

  // The chat history (specs/api/ai.md#conversations): the user's own, never another's (a conversation of someone
  // else is a 404). Nothing here reaches a provider, so reading and deleting work with the assistant off; saving
  // is refused to a user whose administrator turned the assistant off.
  const conversationGone = (c: Context<AppEnv>) => c.json({ error: 'Conversation not found' }, 404);
  const saveAllowed = async (c: Context<AppEnv>, userId: string): Promise<Response | null> =>
    (await loadAiState(deps.db, userId)).allowed
      ? null
      : forbidden(c, 'ai_disabled', 'The assistant is turned off for this account');

  api.route(ai.listConversations, async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ conversations: await listConversations(deps.db, c.get('userId')) }, 200);
  });

  api.route(ai.getConversation, async (c, { params }) => {
    c.header('Cache-Control', 'no-store');
    const conversation = await getConversation(deps.db, c.get('userId'), params.id);
    return conversation ? c.json(conversation, 200) : conversationGone(c);
  });

  api.route(
    ai.createConversation,
    async (c, { body }) => {
      const userId = c.get('userId');
      const refused = await saveAllowed(c, userId);
      if (refused) return refused;
      return c.json(await createConversation(deps.db, userId, body.messages), 200);
    },
    { onInvalid: invalidRequest },
  );

  api.route(
    ai.updateConversation,
    async (c, { params, body }) => {
      const userId = c.get('userId');
      const refused = await saveAllowed(c, userId);
      if (refused) return refused;
      const conversation = await updateConversation(deps.db, userId, params.id, body.messages);
      return conversation ? c.json(conversation, 200) : conversationGone(c);
    },
    { onInvalid: invalidRequest },
  );

  api.route(ai.deleteConversation, async (c, { params }) => {
    const gone = await deleteConversation(deps.db, c.get('userId'), params.id);
    if (!gone) return conversationGone(c);
    files.forget(gone);
    return c.json({ ok: true as const }, 200);
  });

  api.route(ai.deleteConversations, async (c) => {
    const gone = await deleteConversations(deps.db, c.get('userId'));
    files.forget(gone.files);
    return c.json({ deleted: gone.deleted }, 200);
  });
}
