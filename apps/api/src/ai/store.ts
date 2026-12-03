// Per-user settings of the assistant, in `user_ai_settings` (migrations.ts, 0014_user_ai_settings). The key
// is stored encrypted and bound to its user (ai/key.ts, `enc:v1` of @plimail/core) and leaves this module only to
// build a provider request. `users.ai_enabled` (the old backend's per-user admin switch, still written by
// the admin user toggle) is honoured: false hides the assistant from that user.
import type { Database } from '@plimail/core';
import { type Generated, sql } from 'kysely';

type UserAiSettingsTable = {
  user_id: string;
  enabled: Generated<boolean>;
  provider: string | null;
  model: string | null;
  base_url: string | null;
  /** `enc:v1:...` of `ai-key:v2:<user_id>:<provider>:<sha256(base URL)>:<key>` (ai/key.ts), or null. */
  api_key: string | null;
  translate_to: string | null;
  updated_at: Generated<Date>;
};

type Tables = { user_ai_settings: UserAiSettingsTable };

export type StoredAiSettings = {
  enabled: boolean;
  provider: string | null;
  model: string | null;
  baseUrl: string | null;
  /** Encrypted. */
  apiKey: string | null;
  translateTo: string | null;
};

export type UserAiState = {
  settings: StoredAiSettings;
  /** `users.ai_enabled`: the admin allows the assistant to this user. */
  allowed: boolean;
  /** `preferences.language`, the default of `translateTo`. */
  language: string | null;
};

export const EMPTY_SETTINGS: StoredAiSettings = {
  enabled: false,
  provider: null,
  model: null,
  baseUrl: null,
  apiKey: null,
  translateTo: null,
};

export async function loadAiState(db: Database, userId: string): Promise<UserAiState> {
  const row = await db
    .withTables<Tables>()
    .selectFrom('users as u')
    .leftJoin('user_ai_settings as s', 's.user_id', 'u.id')
    .select([
      'u.ai_enabled',
      sql<string | null>`u.preferences->>'language'`.as('language'),
      's.enabled',
      's.provider',
      's.model',
      's.base_url',
      's.api_key',
      's.translate_to',
    ])
    .where('u.id', '=', userId)
    .executeTakeFirst();
  if (!row) return { settings: EMPTY_SETTINGS, allowed: true, language: null };
  return {
    allowed: row.ai_enabled !== false,
    language: typeof row.language === 'string' ? row.language : null,
    settings: {
      enabled: row.enabled === true,
      provider: row.provider ?? null,
      model: row.model ?? null,
      baseUrl: row.base_url ?? null,
      apiKey: row.api_key ?? null,
      translateTo: row.translate_to ?? null,
    },
  };
}

export async function saveAiSettings(db: Database, userId: string, s: StoredAiSettings): Promise<void> {
  const values = {
    enabled: s.enabled,
    provider: s.provider,
    model: s.model,
    base_url: s.baseUrl,
    api_key: s.apiKey,
    translate_to: s.translateTo,
  };
  await db
    .withTables<Tables>()
    .insertInto('user_ai_settings')
    .values({ user_id: userId, ...values })
    .onConflict((oc) => oc.column('user_id').doUpdateSet({ ...values, updated_at: sql`NOW()` }))
    .execute();
}
