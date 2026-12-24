// The instance's speech-to-text service for chat voice notes (specs/api/chat-voice.md#the-transcription-service).
// Settings in the `system_settings` row `ai_transcription` (JSON, no secret), the key in the `instance_keys` row
// `ai_transcription_key` (encrypted, and bound like every AI key to the address it was given for). Resolved on
// every use, in this order: the admin's own address, the environment's (`AI_TRANSCRIPTION_URL`), the instance's AI
// account when it speaks the OpenAI protocol; none of them when the admin turned it off. Nothing is required: without any, voice notes go without text.
import type { Database, Logger } from '@plimail/core';
import type { Generated } from 'kysely';
import type { HostResolver } from '../accounts/hosts.ts';
import type { AiConfig, AiProviderConfig } from './config.ts';
import { effectiveInstance, type InstanceState, instanceKeyTarget, instanceProvider } from './instance.ts';
import { type AiKeyTarget, openAiKey } from './key.ts';
import type { TranscriptionFallback, TranscriptionTarget } from './transcribe.ts';
import { placeOfAddress, type Where, whereOf } from './where.ts';

export const TRANSCRIPTION_SETTING = 'ai_transcription';
export const TRANSCRIPTION_KEY_NAME = 'ai_transcription_key';
/** Who the key is bound to, in place of a user id (never a UUID). */
export const TRANSCRIPTION_KEY_OWNER = 'instance-transcription';
export const DEFAULT_TRANSCRIPTION_MODEL = 'whisper-1';
export const MISTRAL_TRANSCRIPTION_MODEL = 'voxtral-mini-latest';
/** OpenRouter's model ids are `vendor/model`; `whisper-1` is not one of them. */
export const OPENROUTER_TRANSCRIPTION_MODEL = 'mistralai/voxtral-mini-transcribe-3-1';
/**
 * On OpenRouter, for the notes the chosen model gives no text for: a cheap model whose hosts read MP4 and WebM when
 * it refuses the format, the default's predecessor when OpenRouter does not know the model.
 */
export const OPENROUTER_FALLBACK: TranscriptionFallback = {
  format: 'openai/whisper-large-v3-turbo',
  model: 'mistralai/voxtral-mini-transcribe-3-0',
};
const NO_FALLBACK: TranscriptionFallback = { format: null, model: null };

const hostOf = (baseUrl: string | null | undefined): string | null => {
  if (!baseUrl) return null;
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
};
export const isOpenRouter = (baseUrl: string | null | undefined): boolean => {
  const h = hostOf(baseUrl);
  return h === 'openrouter.ai' || (h?.endsWith('.openrouter.ai') ?? false);
};
/** The model to use when none was chosen, by the service's address (and provider for Mistral). */
const fallbackModel = (baseUrl: string | null | undefined, providerId?: string): string =>
  isOpenRouter(baseUrl)
    ? OPENROUTER_TRANSCRIPTION_MODEL
    : providerId === 'mistral'
      ? MISTRAL_TRANSCRIPTION_MODEL
      : DEFAULT_TRANSCRIPTION_MODEL;

export type StoredTranscription = {
  baseUrl: string | null;
  model: string | null;
  /** The admin wants no transcription, whatever could do it. */
  off?: boolean;
};
export type TranscriptionState = { stored: StoredTranscription; apiKey: string | null };
export type TranscriptionVia = 'own' | 'environment' | 'instance';

type InstanceKeysTable = { name: string; value: string; created_at: Generated<Date> };
type Tables = { instance_keys: InstanceKeysTable };

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

export async function loadTranscription(
  db: Database,
  log: Pick<Logger, 'error'>,
): Promise<TranscriptionState> {
  const [setting, key] = await Promise.all([
    db
      .selectFrom('system_settings')
      .select('value')
      .where('key', '=', TRANSCRIPTION_SETTING)
      .executeTakeFirst(),
    db
      .withTables<Tables>()
      .selectFrom('instance_keys')
      .select('value')
      .where('name', '=', TRANSCRIPTION_KEY_NAME)
      .executeTakeFirst(),
  ]);
  let stored: StoredTranscription = { baseUrl: null, model: null };
  if (setting) {
    try {
      const v = JSON.parse(setting.value) as Record<string, unknown>;
      stored = { baseUrl: str(v?.baseUrl), model: str(v?.model), off: v?.off === true };
    } catch {
      log.error({ key: TRANSCRIPTION_SETTING }, 'transcription settings unreadable; ignored');
    }
  }
  return { stored, apiKey: key?.value || null };
}

/** Saves the settings and the key in one transaction. `apiKey` undefined keeps the stored key. */
export async function saveTranscription(
  db: Database,
  settings: StoredTranscription,
  apiKey: string | null | undefined,
): Promise<void> {
  const value = JSON.stringify(settings);
  const now = new Date();
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('system_settings')
      .values({ key: TRANSCRIPTION_SETTING, value, updated_at: now })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: now }))
      .execute();
    if (apiKey === undefined) return;
    const keys = trx.withTables<Tables>();
    if (apiKey === null) {
      await keys.deleteFrom('instance_keys').where('name', '=', TRANSCRIPTION_KEY_NAME).execute();
    } else {
      await keys
        .insertInto('instance_keys')
        .values({ name: TRANSCRIPTION_KEY_NAME, value: apiKey })
        .onConflict((oc) => oc.column('name').doUpdateSet({ value: apiKey }))
        .execute();
    }
  });
}

/** Where the admin's key may be sent: the address it was saved for. */
export const transcriptionKeyTarget = (baseUrl: string | null): AiKeyTarget => ({
  userId: TRANSCRIPTION_KEY_OWNER,
  provider: 'transcription',
  baseUrl,
});

export type Resolved = {
  target: TranscriptionTarget;
  via: TranscriptionVia;
  fallback: TranscriptionFallback;
};

const fallbackFor = (baseUrl: string) => (isOpenRouter(baseUrl) ? OPENROUTER_FALLBACK : NO_FALLBACK);

/** The service to use, or null: voice notes then go without a transcription. */
export function resolveTranscription(
  cfg: AiConfig,
  own: TranscriptionState,
  inst: InstanceState,
  encryptionKey: string,
  log: Pick<Logger, 'error'>,
): Resolved | null {
  if (own.stored.off) return null;
  const model = own.stored.model ?? cfg.transcription.model;
  const bindingUrl = own.stored.baseUrl ?? cfg.transcription.baseUrl;
  if (bindingUrl) {
    const apiKey = openAiKey(transcriptionKeyTarget(bindingUrl), own.apiKey, encryptionKey, log);
    // An address the admin typed goes through the outbound guard; the environment's does not.
    const fromAdmin = own.stored.baseUrl !== null;
    return {
      via: fromAdmin ? 'own' : 'environment',
      fallback: fallbackFor(bindingUrl),
      target: {
        baseUrl: bindingUrl,
        apiKey,
        model: model ?? fallbackModel(bindingUrl),
        trusted: !fromAdmin,
      },
    };
  }
  const eff = effectiveInstance(cfg, inst);
  const provider = instanceProvider(cfg, eff);
  if (!provider || provider.protocol !== 'openai') return null;
  const baseUrl = provider.baseUrl ?? eff.baseUrl;
  const apiKey = openAiKey(instanceKeyTarget(provider, eff), inst.apiKey, encryptionKey, log);
  if (!baseUrl || (provider.needsKey && !apiKey)) return null;
  const fallback = fallbackModel(baseUrl, provider.id);
  return {
    via: 'instance',
    fallback: fallbackFor(baseUrl),
    target: { baseUrl, apiKey, model: own.stored.model ?? fallback, trusted: provider.trusted },
  };
}

/**
 * The service as the people whose notes go to it are told. One of the operator's own network has no name here, and one
 * whose place is not known is told by what it speaks.
 */
export async function transcriberOf(
  r: Resolved,
  account: AiProviderConfig | undefined,
  resolve: HostResolver,
): Promise<Where> {
  if (r.via === 'instance' && account) return whereOf(account, r.target.baseUrl, resolve);
  const place = await placeOfAddress(r.target.baseUrl, resolve);
  if (place === 'inside') return { label: '', local: true };
  return { label: place === 'unknown' ? 'OpenAI-compatible' : place.host, local: false };
}

/** Where a transcription would be sent, whether or not its key is there; null when nothing could take it. */
const baseOf = (cfg: AiConfig, inst: InstanceState, own?: StoredTranscription): string | null => {
  if (own?.baseUrl ?? cfg.transcription.baseUrl) return own?.baseUrl ?? cfg.transcription.baseUrl;
  const eff = effectiveInstance(cfg, inst);
  const provider = instanceProvider(cfg, eff);
  return provider?.protocol === 'openai' ? (provider.baseUrl ?? eff.baseUrl) : null;
};

export async function transcriptionBase(
  db: Database,
  cfg: AiConfig,
  inst: InstanceState,
  log: Pick<Logger, 'error'>,
): Promise<string | null> {
  return baseOf(cfg, inst, (await loadTranscription(db, log)).stored);
}

/** The model used when the admin names none: the environment's goes with the environment's or the admin's address. */
export const defaultModelFor = (cfg: AiConfig, inst: InstanceState, own?: StoredTranscription): string => {
  const shared = !own?.baseUrl && !cfg.transcription.baseUrl;
  const provider = shared ? instanceProvider(cfg, effectiveInstance(cfg, inst)) : undefined;
  return (shared ? null : cfg.transcription.model) ?? fallbackModel(baseOf(cfg, inst, own), provider?.id);
};
