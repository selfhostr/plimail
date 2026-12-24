// The instance's account of the assistant and the policy on personal accounts (specs/api/ai.md#instance-account).
// An admin sets one provider, address, model and key for everyone, and whether users may connect their own
// account instead. No table of its own: the settings are the `system_settings` row `ai_instance` (JSON, no
// secret), the key the `instance_keys` row `ai_instance_key` (encrypted and bound like a user's key, ai/key.ts,
// to the owner `instance`). Without the row, the environment gives the defaults (the first provider of
// `AI_PROVIDERS` with its operator address and model, personal accounts allowed), so an instance configured
// by its environment keeps working as it did.
import type { Database, Logger } from '@plimail/core';
import type { Generated } from 'kysely';
import type { AiConfig, AiProviderConfig } from './config.ts';
import { type AiKeyTarget, openAiKey } from './key.ts';
import type { Target } from './providers.ts';

export const INSTANCE_SETTING = 'ai_instance';
export const INSTANCE_KEY_NAME = 'ai_instance_key';
/** Who the instance's key is bound to, in place of a user id (never a UUID, so never a user's). */
export const INSTANCE_KEY_OWNER = 'instance';

export type StoredInstance = {
  /** A provider id of the catalogue, or null: no account of the instance. */
  provider: string | null;
  /** Only for a provider without an operator or vendor address. */
  baseUrl: string | null;
  /** Null: the provider's default model (`AI_<PROVIDER>_MODEL`). Imposed on everyone who uses this account. */
  model: string | null;
  /** Users may connect their own account in their settings and use it instead. */
  allowPersonal: boolean;
  /** Questions a day for each person who uses this account (ai/budget.ts); null: no limit. */
  dailyLimit: number | null;
};

/** Wide: a day of steady work stays well under it. It is there for the day that is not one. */
export const DEFAULT_DAILY_LIMIT = 300;

export type InstanceState = {
  /** The admin's settings; null when none were saved: the environment's defaults apply. */
  stored: StoredInstance | null;
  /** `instance_keys.value` of the key: encrypted, never sent back. */
  apiKey: string | null;
};

/** The settings in force, and where they come from. */
export type EffectiveInstance = StoredInstance & { fromEnvironment: boolean };

type InstanceKeysTable = { name: string; value: string; created_at: Generated<Date> };
type Tables = { instance_keys: InstanceKeysTable };

const OFF: StoredInstance = {
  provider: null,
  baseUrl: null,
  model: null,
  allowPersonal: false,
  dailyLimit: DEFAULT_DAILY_LIMIT,
};

/** Null only when it was saved as null: settings saved before there was a limit get the default one. */
const limitOf = (v: unknown): number | null =>
  v === null ? null : Number.isInteger(v) && (v as number) > 0 ? (v as number) : DEFAULT_DAILY_LIMIT;

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The stored JSON. A value that does not parse is logged and read as everything off, never as the defaults. */
export function parseStoredInstance(raw: string, log: Pick<Logger, 'error'>): StoredInstance {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    v = null;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    log.error({ key: INSTANCE_SETTING }, 'AI instance settings unreadable; the assistant is off');
    return OFF;
  }
  const o = v as Record<string, unknown>;
  return {
    provider: str(o.provider),
    baseUrl: str(o.baseUrl),
    model: str(o.model),
    allowPersonal: o.allowPersonal === true,
    dailyLimit: limitOf(o.dailyLimit),
  };
}

export async function loadInstance(db: Database, log: Pick<Logger, 'error'>): Promise<InstanceState> {
  const [setting, key] = await Promise.all([
    db.selectFrom('system_settings').select('value').where('key', '=', INSTANCE_SETTING).executeTakeFirst(),
    db
      .withTables<Tables>()
      .selectFrom('instance_keys')
      .select('value')
      .where('name', '=', INSTANCE_KEY_NAME)
      .executeTakeFirst(),
  ]);
  return {
    stored: setting ? parseStoredInstance(setting.value, log) : null,
    apiKey: key?.value || null,
  };
}

/** Saves the settings and the key in one transaction. `apiKey` undefined keeps the stored key. */
export async function saveInstance(
  db: Database,
  settings: StoredInstance,
  apiKey: string | null | undefined,
): Promise<void> {
  const value = JSON.stringify(settings);
  const now = new Date();
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('system_settings')
      .values({ key: INSTANCE_SETTING, value, updated_at: now })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: now }))
      .execute();
    if (apiKey === undefined) return;
    const keys = trx.withTables<Tables>();
    if (apiKey === null) {
      await keys.deleteFrom('instance_keys').where('name', '=', INSTANCE_KEY_NAME).execute();
    } else {
      await keys
        .insertInto('instance_keys')
        .values({ name: INSTANCE_KEY_NAME, value: apiKey })
        .onConflict((oc) => oc.column('name').doUpdateSet({ value: apiKey }))
        .execute();
    }
  });
}

/** The stored settings, else the environment's: its first provider, its model, personal accounts allowed. */
export function effectiveInstance(config: AiConfig, state: InstanceState): EffectiveInstance {
  if (state.stored) return { ...state.stored, fromEnvironment: false };
  return {
    provider: config.providers[0]?.id ?? null,
    baseUrl: null,
    model: null,
    allowPersonal: true,
    dailyLimit: DEFAULT_DAILY_LIMIT,
    fromEnvironment: true,
  };
}

/** The catalogue entry of the instance's provider; undefined when there is none or it is unknown. */
export function instanceProvider(config: AiConfig, eff: EffectiveInstance): AiProviderConfig | undefined {
  return eff.provider ? config.catalog.find((p) => p.id === eff.provider) : undefined;
}

/**
 * The address the instance's account sends to: the operator's or the vendor's when the provider has one,
 * else the one the admin typed. The key is bound to it.
 */
export function instanceKeyTarget(
  provider: AiProviderConfig | undefined,
  eff: EffectiveInstance,
): AiKeyTarget {
  return {
    userId: INSTANCE_KEY_OWNER,
    provider: provider?.id ?? null,
    baseUrl: provider?.baseUrl ?? eff.baseUrl,
  };
}

/** The instance's account as a request target, when provider, address, model and (needed) key are there. */
export function instanceTarget(
  config: AiConfig,
  eff: EffectiveInstance,
  state: InstanceState,
  encryptionKey: string,
  log: Pick<Logger, 'error'>,
): Target | null {
  const provider = instanceProvider(config, eff);
  if (!provider) return null;
  const baseUrl = provider.baseUrl ?? eff.baseUrl;
  const model = eff.model ?? provider.defaultModel;
  const apiKey = openAiKey(instanceKeyTarget(provider, eff), state.apiKey, encryptionKey, log);
  if (!baseUrl || !model || (provider.needsKey && !apiKey)) return null;
  // An address the admin typed is not the operator's (`trusted` is false without one): it goes through the
  // outbound guard, as a user's.
  return { provider, baseUrl, apiKey, model };
}

/**
 * The providers a user may pick for an account of their own: none when the admin does not allow it, else
 * those of `AI_PROVIDERS`, else (an instance set up from the administration alone) every provider.
 */
export function personalOffer(config: AiConfig, eff: EffectiveInstance): AiProviderConfig[] {
  if (!eff.allowPersonal) return [];
  if (config.providers.length > 0) return config.providers;
  return eff.fromEnvironment ? [] : config.catalog;
}
