// The AI assistant routes, as requested from Theroxat on issue #49: they are not in `packages/contract` yet.
// When they land there, delete this file and take the routes from `route()`: only the imports of `run.ts`,
// `queries.ts` and the mocks change.
//
// `ai.run` answers in two ways. With `Accept: text/event-stream` and a text action, a stream of `delta`
// events then one `result` (or one `error`) event. With `Accept: application/json`, one `AiResult`. Errors
// that happen before the first byte (disabled, quota, provider down) are JSON in both cases.
import { defineRoutes } from '@plimail/contract';
import { z } from 'zod';

const ErrorBody = z.object({ error: z.string() });

/** The error codes the assistant answers with. Anything else is shown as a generic failure. */
export const AiErrorCode = z.enum([
  /** The user has not turned the assistant on: nothing was sent anywhere. */
  'ai_disabled',
  /** Turned on, but the provider needs a key or an address the user has not given. */
  'ai_not_configured',
  /** The provider's or the instance's quota is used up. */
  'ai_quota',
  /** The provider did not answer (DNS, timeout, connection refused). */
  'ai_unreachable',
  /** The provider answered with an error (key refused, model unknown). */
  'ai_provider_error',
]);
export type AiErrorCode = z.infer<typeof AiErrorCode>;

const AiError = ErrorBody.extend({
  code: z.string().optional(),
  /** Seconds, with `ai_quota`. */
  retryAfter: z.number().int().nullable().optional(),
});

export const AiProvider = z.object({
  id: z.string(),
  label: z.string(),
  /** Hosted by the instance (an Ollama next to it, say): no key, mail does not leave the operator. */
  local: z.boolean(),
  needsKey: z.boolean(),
  needsBaseUrl: z.boolean(),
});

export const AiSettings = z.object({
  enabled: z.boolean(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  baseUrl: z.string().nullable(),
  /** Whether a key is stored. The key itself is never sent back. */
  hasKey: z.boolean(),
  /** BCP 47 tag, the target of "Traduire" when the menu does not say otherwise. */
  translateTo: z.string(),
  /** What the operator allows. Empty: the assistant is not available on this instance. */
  providers: z.array(AiProvider),
});

export const AiSettingsPatch = z.object({
  enabled: z.boolean().optional(),
  provider: z.string().nullable().optional(),
  model: z.string().max(200).nullable().optional(),
  baseUrl: z.string().max(2000).nullable().optional(),
  /** Write only. `null` deletes the stored key. */
  apiKey: z.string().max(4000).nullable().optional(),
  translateTo: z.string().max(35).optional(),
});

export const ReadAction = z.enum(['ask', 'summarize', 'reply', 'translate', 'tasks', 'event']);
export const WriteAction = z.enum(['improve', 'shorten', 'fix', 'tone', 'draft']);
export const AiAction = z.enum([...ReadAction.options, ...WriteAction.options]);
export type ReadAction = z.infer<typeof ReadAction>;
export type WriteAction = z.infer<typeof WriteAction>;
export type AiAction = z.infer<typeof AiAction>;

export const Tone = z.enum(['formal', 'friendly', 'direct']);
export type Tone = z.infer<typeof Tone>;

export const AiRunBody = z.object({
  action: AiAction,
  /** Read actions: the server reads the message's text itself (never its HTML) and its thread. */
  messageId: z.string().optional(),
  /** Write actions: the text being written, as plain text. */
  text: z.string().max(50_000).optional(),
  options: z
    .object({
      /** `ask`: the question. `draft`: the few words to write from. */
      prompt: z.string().max(2000).optional(),
      /** `translate`: BCP 47 tag, the settings' `translateTo` when absent. */
      language: z.string().max(35).optional(),
      tone: Tone.optional(),
      /** `tasks`, `event`: how to read "demain à 10 h". */
      timeZone: z.string().optional(),
    })
    .optional(),
});
export type AiRunInput = z.input<typeof AiRunBody>;

const DateValue = z.object({ value: z.string(), dateOnly: z.boolean() });

export const ProposedTask = z.object({
  summary: z.string(),
  description: z.string().nullable(),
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
  /** `tasks`: what the mail asks for, possibly none. */
  tasks: z.array(ProposedTask).optional(),
  /** `event`: null when the mail mentions no appointment. */
  event: ProposedEvent.nullable().optional(),
});
export type AiResult = z.infer<typeof AiResult>;

export const SseDelta = z.object({ text: z.string() });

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
      403: AiError,
      404: ErrorBody,
      409: AiError,
      429: AiError,
      502: AiError,
    },
    spec: 'specs/api/ai.md#airun',
  },
] as const);

const [getSettings, updateSettings, run] = aiRoutes;
export const ai = { getSettings, updateSettings, run } as const;

export type AiSettingsData = z.output<typeof AiSettings>;
