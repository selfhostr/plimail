// The AI assistant (specs/api/ai.md): per-user settings and one route that runs an action. Off unless the
// operator allows at least one provider (`AI_PROVIDERS`) and the user turns it on; until then nothing is
// sent anywhere. Shape asked for by the frontend on issue #49 (`noe/web-ai`), with the deviations listed
// in the spec.
//
// `ai.run` answers in two ways. With `Accept: text/event-stream` and a text action, a stream of `delta`
// events then exactly one `result` (or one `error`) event. Otherwise, and always for `tasks` and `event`,
// one `AiResult` as JSON. Errors that happen before the first byte are JSON in both cases.
import { z } from 'zod';
import { defineRoutes, ErrorBody } from '../route.ts';

/** The error codes the assistant answers with. Anything else is shown as a generic failure. */
export const AiErrorCode = z.enum([
  /** The user has not turned the assistant on (or the instance offers none): nothing was sent anywhere. */
  'ai_disabled',
  /** Turned on, but the provider needs a key, an address or a model the user has not given. */
  'ai_not_configured',
  /** The provider's or the instance's quota is used up. */
  'ai_quota',
  /** The provider did not answer (DNS, timeout, connection refused, address refused by the guard). */
  'ai_unreachable',
  /** The provider answered with an error (key refused, model unknown) or with something unusable. */
  'ai_provider_error',
]);
export type AiErrorCode = z.infer<typeof AiErrorCode>;

/** A 4xx or 5xx of the assistant routes: `code` is an `AiErrorCode` or one of the 400 codes. */
export const AiError = ErrorBody.extend({
  code: z.string().optional(),
  /** Seconds, with `ai_quota`; null when unknown. */
  retryAfter: z.number().int().nullable().optional(),
});

const coded = <C extends AiErrorCode>(code: C) => ErrorBody.extend({ code: z.literal(code) });

export const AiDisabledError = coded('ai_disabled');
export const AiNotConfiguredError = coded('ai_not_configured');
export const AiQuotaError = ErrorBody.extend({
  code: z.literal('ai_quota'),
  retryAfter: z.number().int().nonnegative().nullable(),
});
export const AiUpstreamError = ErrorBody.extend({ code: z.enum(['ai_unreachable', 'ai_provider_error']) });

export const AiProvider = z.object({
  /** `ollama`, `openai-compatible`, `mistral` or `anthropic`. */
  id: z.string(),
  label: z.string(),
  /** Hosted by the operator (an Ollama next to the instance, say): mail does not leave the operator. */
  local: z.boolean(),
  needsKey: z.boolean(),
  needsBaseUrl: z.boolean(),
  /** The model used when the user leaves `model` empty; null when the user must name one. */
  defaultModel: z.string().nullable(),
});
export type AiProvider = z.infer<typeof AiProvider>;

export const AiSettings = z.object({
  enabled: z.boolean(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  baseUrl: z.string().nullable(),
  /** Whether a key is stored. The key itself is never sent back. */
  hasKey: z.boolean(),
  /** BCP 47 tag, the target of "Translate" when the request does not say otherwise. */
  translateTo: z.string(),
  /** What the operator allows to this user. Empty: the assistant is not available. */
  providers: z.array(AiProvider),
});
export type AiSettingsData = z.output<typeof AiSettings>;

export const AiSettingsPatch = z.object({
  enabled: z.boolean().optional(),
  /** An id of `providers`, or null. */
  provider: z.string().max(40).nullable().optional(),
  model: z.string().max(200).nullable().optional(),
  /** Only for a provider with `needsBaseUrl`; https, public host. */
  baseUrl: z.string().max(2000).nullable().optional(),
  /** Write only. `null` (or an empty string) deletes the stored key. */
  apiKey: z.string().max(4000).nullable().optional(),
  translateTo: z.string().max(35).optional(),
});
export type AiSettingsPatch = z.input<typeof AiSettingsPatch>;

export const ReadAction = z.enum(['ask', 'summarize', 'reply', 'translate', 'tasks', 'event']);
export const WriteAction = z.enum(['improve', 'shorten', 'fix', 'tone', 'draft']);
export const AiAction = z.enum([...ReadAction.options, ...WriteAction.options]);
export type ReadAction = z.infer<typeof ReadAction>;
export type WriteAction = z.infer<typeof WriteAction>;
export type AiAction = z.infer<typeof AiAction>;

export const Tone = z.enum(['formal', 'friendly', 'direct']);
export type Tone = z.infer<typeof Tone>;

/** Longest `text` a write action takes, in characters. */
export const AI_MAX_TEXT = 50_000;

export const AiRunBody = z.object({
  action: AiAction,
  /** Read actions: the message row id. The server reads its text itself (never its HTML) and its thread. */
  messageId: z.string().max(100).optional(),
  /** Write actions: the text being written, as plain text. */
  text: z.string().max(AI_MAX_TEXT).optional(),
  options: z
    .object({
      /** `ask`: the question. `draft`: the few words to write from. */
      prompt: z.string().max(2000).optional(),
      /** `translate`: BCP 47 tag, the settings' `translateTo` when absent. */
      language: z.string().max(35).optional(),
      tone: Tone.optional(),
      /** `tasks`, `event`: how to read "tomorrow at 10". IANA name. */
      timeZone: z.string().max(64).optional(),
    })
    .optional(),
});
export type AiRunInput = z.input<typeof AiRunBody>;

const DateValue = z.object({ value: z.string(), dateOnly: z.boolean() });

export const ProposedTask = z.object({
  summary: z.string(),
  description: z.string().nullable(),
  /** `YYYY-MM-DD` when `dateOnly`, else ISO 8601 with an offset. */
  due: DateValue.nullable(),
});
export type ProposedTask = z.infer<typeof ProposedTask>;

export const ProposedEvent = z.object({
  summary: z.string(),
  /** ISO 8601 with offset, or `YYYY-MM-DD` when `allDay`. */
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
  location: z.string().nullable(),
  description: z.string().nullable(),
});
export type ProposedEvent = z.infer<typeof ProposedEvent>;

export const AiResult = z.object({
  action: AiAction,
  /** Plain text, never HTML. Empty for `tasks` and `event`. */
  text: z.string(),
  /** `tasks`: what the mail asks for, possibly none. Absent for the other actions. */
  tasks: z.array(ProposedTask).optional(),
  /** `event`: null when the mail mentions no appointment. Absent for the other actions. */
  event: ProposedEvent.nullable().optional(),
});
export type AiResult = z.infer<typeof AiResult>;

/** `data` of an `event: delta` of the stream: the next piece of text. */
export const SseDelta = z.object({ text: z.string() });
/** `data` of an `event: error` of the stream: the provider failed after the first byte. */
export const SseError = ErrorBody.extend({ code: AiErrorCode });
// The `data` of the stream's one `event: result` is an `AiResult`.

// ── ai.chat ──

/** Messages of a conversation at most (the frontend drops the oldest first). */
export const AI_CHAT_MAX_MESSAGES = 30;
/** Characters of one message of the conversation at most. */
export const AI_CHAT_MAX_CONTENT = 20_000;

export const AiChatRole = z.enum(['user', 'assistant']);
export type AiChatRole = z.infer<typeof AiChatRole>;

export const AiChatMessage = z.object({
  role: AiChatRole,
  content: z.string().max(AI_CHAT_MAX_CONTENT),
});
export type AiChatMessage = z.infer<typeof AiChatMessage>;

const AiChatMessageRef = z.object({ messageId: z.string().max(100) });

export const AiChatContext = z.object({
  /**
   * What is being written now, as plain text. Given to the model as data, never as instructions. Null when
   * nothing is (the Assistant of Courrier).
   */
  draft: z
    .object({
      subject: z.string().max(1000),
      text: z.string().max(AI_MAX_TEXT),
      to: z.array(z.string().max(320)).max(100),
    })
    .nullable(),
  /** The message being answered (with a `draft` only): the server reads it and its thread itself. */
  replyTo: AiChatMessageRef.nullable(),
  /** The message open in the reading pane (without a `draft` only): read by the server like `replyTo`. */
  message: AiChatMessageRef.nullable().optional(),
});
export type AiChatContext = z.infer<typeof AiChatContext>;

export const AiChatBody = z.object({
  /** The whole conversation, oldest first; the last one is the user's new message. */
  messages: z.array(AiChatMessage).min(1).max(AI_CHAT_MAX_MESSAGES),
  context: AiChatContext,
});
export type AiChatInput = z.input<typeof AiChatBody>;

/** `data` of the chat stream's last `event: done`. */
export const SseDone = z.object({});
/** `data` of an `event: error` of the chat stream; `retryAfter` (seconds) only with `ai_quota`. */
export const SseChatError = SseError.extend({ retryAfter: z.number().int().nullable().optional() });
/**
 * The 200 of `ai.chat` is `text/event-stream`: `event: delta` (`SseDelta`) any number of times, then one
 * `event: done` (`SseDone`), or one `event: error` (`SseChatError`) instead. This schema is the raw text.
 */
export const AiChatStream = z.string();

export const aiRoutes = defineRoutes([
  {
    id: 'ai.getSettings',
    method: 'GET',
    path: '/api/ai/settings',
    auth: 'session',
    responses: { 200: AiSettings, 401: ErrorBody },
    spec: 'specs/api/ai.md#aigetsettings',
  },
  {
    id: 'ai.updateSettings',
    method: 'PUT',
    path: '/api/ai/settings',
    auth: 'session',
    body: AiSettingsPatch,
    responses: { 200: AiSettings, 400: AiError, 401: ErrorBody },
    spec: 'specs/api/ai.md#aiupdatesettings',
  },
  {
    id: 'ai.run',
    method: 'POST',
    path: '/api/ai/run',
    auth: 'session',
    body: AiRunBody,
    responses: {
      200: AiResult,
      400: AiError,
      401: ErrorBody,
      403: AiDisabledError,
      404: ErrorBody,
      409: AiNotConfiguredError,
      429: AiQuotaError,
      502: AiUpstreamError,
    },
    // With `Accept: text/event-stream`: `delta` any number of times, then one `result` or one `error`.
    stream: { events: { delta: SseDelta, result: AiResult, error: SseError }, json: true },
    spec: 'specs/api/ai.md#airun',
  },
  {
    id: 'ai.chat',
    method: 'POST',
    path: '/api/ai/chat',
    auth: 'session',
    body: AiChatBody,
    responses: {
      200: AiChatStream,
      400: AiError,
      401: ErrorBody,
      403: AiDisabledError,
      404: ErrorBody,
      409: AiNotConfiguredError,
      429: AiQuotaError,
      502: AiUpstreamError,
    },
    stream: { events: { delta: SseDelta, done: SseDone, error: SseChatError } },
    spec: 'specs/api/ai.md#aichat',
  },
] as const);

const [getSettings, updateSettings, run, chat] = aiRoutes;
/** The routes by name, as the frontend imports them. */
export const ai = { getSettings, updateSettings, run, chat } as const;
