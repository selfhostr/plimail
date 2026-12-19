// What the operator allows for the AI assistant (specs/api/ai.md#operator-configuration, the configuration reference (https://selfhostr.io/plimail/docs/configuration/)).
// Nothing set means the assistant is off on the instance: no provider is offered and `ai.run` answers
// 403 without sending anything. The environment is read once at boot (bootConfig.ts).

export type AiProviderId = 'ollama' | 'openai-compatible' | 'mistral' | 'anthropic';

export const AI_PROVIDER_IDS: readonly AiProviderId[] = [
  'ollama',
  'openai-compatible',
  'mistral',
  'anthropic',
];

/** The wire protocol a provider speaks. */
export type AiProtocol = 'ollama' | 'openai' | 'anthropic';

export type AiProviderConfig = {
  id: AiProviderId;
  label: string;
  protocol: AiProtocol;
  /** The vendor's or the operator's address, without a trailing slash; null when each user gives one. */
  baseUrl: string | null;
  /**
   * The operator wrote `baseUrl` in the environment: requests to it skip the outbound guard (plain http
   * and private addresses allowed, as for any service the operator runs). Vendor addresses and addresses
   * a user typed always go through the guard.
   */
  trusted: boolean;
  /** Mail stays with the operator (shown to the user next to every action). */
  local: boolean;
  needsKey: boolean;
  /** Used when the user leaves the model empty; null: the user must name one. */
  defaultModel: string | null;
};

export type AiConfig = {
  /** In the order of `AI_PROVIDERS`. Empty: the environment offers nothing (ai/instance.ts says what an admin adds). */
  providers: AiProviderConfig[];
  /**
   * Every provider the server knows, with the operator's addresses and models from the environment: what an
   * admin picks the instance's account from (ai/instance.ts), listed or not in `AI_PROVIDERS`.
   */
  catalog: AiProviderConfig[];
  /**
   * The operator's speech-to-text service for chat voice notes (`AI_TRANSCRIPTION_URL`, `AI_TRANSCRIPTION_MODEL`),
   * a fallback to what an admin saves (specs/api/chat-voice.md#the-transcription-service). Both null: none.
   */
  transcription: { baseUrl: string | null; model: string | null };
  /** One provider call, from the request to the last byte of the answer. */
  timeoutMs: number;
  /** Runs per user per hour (the instance's own quota, `429 ai_quota` past it). */
  runsPerHour: number;
  /** Runs of one user at the same time. */
  maxConcurrent: number;
};

export const AI_DEFAULT_TIMEOUT_SECONDS = 120;
export const AI_DEFAULT_RUNS_PER_HOUR = 60;
export const AI_MAX_CONCURRENT = 2;

const trimmed = (v: string | undefined) => (v ?? '').trim();

/** An operator URL: http or https, no credentials, no query. Returned without a trailing slash. */
function operatorUrl(name: string, raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an http or https URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${name} must be an http or https URL`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`${name} must not carry credentials, a query or a fragment`);
  }
  return url.toString().replace(/\/+$/, '');
}

function wholeNumber(name: string, raw: string, min: number, max: number, fallback: number): number {
  if (raw === '') return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  const n = Number(raw);
  if (n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

const flag = (raw: string) => raw === '1' || raw.toLowerCase() === 'true';

/** The four providers, each with what the environment sets for it (address, model). Throws on a bad URL. */
function catalogFromEnv(env: Record<string, string | undefined>): AiProviderConfig[] {
  const ollamaUrl = trimmed(env.AI_OLLAMA_URL);
  const compatibleUrl = trimmed(env.AI_OPENAI_COMPATIBLE_URL);
  const model = (value: string | undefined) => trimmed(value).slice(0, 200) || null;
  return [
    {
      id: 'ollama',
      label: 'Ollama',
      protocol: 'ollama',
      baseUrl: ollamaUrl ? operatorUrl('AI_OLLAMA_URL', ollamaUrl) : null,
      trusted: Boolean(ollamaUrl),
      local: Boolean(ollamaUrl),
      needsKey: false,
      defaultModel: model(env.AI_OLLAMA_MODEL),
    },
    {
      id: 'openai-compatible',
      label: 'OpenAI-compatible',
      protocol: 'openai',
      baseUrl: compatibleUrl ? operatorUrl('AI_OPENAI_COMPATIBLE_URL', compatibleUrl) : null,
      trusted: Boolean(compatibleUrl),
      local: Boolean(compatibleUrl) && flag(trimmed(env.AI_OPENAI_COMPATIBLE_LOCAL)),
      needsKey: true,
      defaultModel: model(env.AI_OPENAI_COMPATIBLE_MODEL),
    },
    {
      id: 'mistral',
      label: 'Mistral AI',
      protocol: 'openai',
      baseUrl: 'https://api.mistral.ai/v1',
      trusted: false,
      local: false,
      needsKey: true,
      defaultModel: model(env.AI_MISTRAL_MODEL) ?? 'mistral-small-latest',
    },
    {
      id: 'anthropic',
      label: 'Anthropic',
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      trusted: false,
      local: false,
      needsKey: true,
      defaultModel: model(env.AI_ANTHROPIC_MODEL) ?? 'claude-opus-5-5',
    },
  ];
}

/**
 * Reads `AI_*`. Throws one Error naming the first bad variable (never its value): the boot refuses a
 * configuration it would otherwise half apply.
 */
export function aiConfigFromEnv(env: Record<string, string | undefined>): AiConfig {
  const ids: AiProviderId[] = [];
  for (const part of trimmed(env.AI_PROVIDERS).split(',')) {
    const id = part.trim().toLowerCase();
    if (!id) continue;
    if (!(AI_PROVIDER_IDS as readonly string[]).includes(id)) {
      throw new Error(`AI_PROVIDERS lists an unknown provider (known: ${AI_PROVIDER_IDS.join(', ')})`);
    }
    if (!ids.includes(id as AiProviderId)) ids.push(id as AiProviderId);
  }
  // A URL for a provider that is not listed is still checked: a typo should not wait for the day it is listed.
  const catalog = catalogFromEnv(env);

  const transcriptionUrl = trimmed(env.AI_TRANSCRIPTION_URL);
  return {
    transcription: {
      baseUrl: transcriptionUrl ? operatorUrl('AI_TRANSCRIPTION_URL', transcriptionUrl) : null,
      model: trimmed(env.AI_TRANSCRIPTION_MODEL).slice(0, 200) || null,
    },
    providers: ids.map((id) => catalog.find((p) => p.id === id) as AiProviderConfig),
    catalog,
    timeoutMs:
      wholeNumber('AI_TIMEOUT_SECONDS', trimmed(env.AI_TIMEOUT_SECONDS), 5, 600, AI_DEFAULT_TIMEOUT_SECONDS) *
      1000,
    runsPerHour: wholeNumber(
      'AI_RUNS_PER_HOUR',
      trimmed(env.AI_RUNS_PER_HOUR),
      1,
      100_000,
      AI_DEFAULT_RUNS_PER_HOUR,
    ),
    maxConcurrent: AI_MAX_CONCURRENT,
  };
}

/** The assistant off: what tests and an empty environment get. */
export const AI_OFF: AiConfig = {
  transcription: { baseUrl: null, model: null },
  providers: [],
  catalog: catalogFromEnv({}),
  timeoutMs: AI_DEFAULT_TIMEOUT_SECONDS * 1000,
  runsPerHour: AI_DEFAULT_RUNS_PER_HOUR,
  maxConcurrent: AI_MAX_CONCURRENT,
};
