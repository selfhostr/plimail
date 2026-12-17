// The Giphy key of the chat's GIF search. An admin sets it in the administration; `GIPHY_API_KEY` stays as the
// fallback for an instance configured by its environment. It lives where the instance's other secrets do: a
// row of `instance_keys` (name `chat_giphy_key`), encrypted under ENCRYPTION_KEY like the assistant's key
// (ai/instance.ts). The clear text carries a binding prefix, so a value copied from another `instance_keys` row
// is not read as a Giphy key. The key is read per request: a change applies without a restart, and it is never
// returned to a client nor logged.
import { type Database, decrypt, encrypt, type Logger } from '@plimail/core';
import type { Generated } from 'kysely';

export const GIPHY_KEY_NAME = 'chat_giphy_key';
const BINDING = 'giphy-key:v1:';

type Tables = { instance_keys: { name: string; value: string; created_at: Generated<Date> } };

export type GifKeyState = { configured: boolean; source: 'database' | 'environment' | null };

/** The key saved in the database, clear; null when none, or when it cannot be read (logged, never thrown). */
export async function storedGiphyKey(
  db: Database,
  encryptionKey: string,
  log: Pick<Logger, 'error'>,
): Promise<string | null> {
  const row = await db
    .withTables<Tables>()
    .selectFrom('instance_keys')
    .select('value')
    .where('name', '=', GIPHY_KEY_NAME)
    .executeTakeFirst();
  if (!row?.value) return null;
  if (!row.value.startsWith('enc:v1:')) {
    log.error({ name: GIPHY_KEY_NAME }, 'Giphy key is not encrypted; ignored');
    return null;
  }
  const clear = decrypt(row.value, encryptionKey, log);
  if (typeof clear !== 'string' || !clear.startsWith(BINDING)) {
    if (typeof clear === 'string')
      log.error({ name: GIPHY_KEY_NAME }, 'Giphy key is not bound to Giphy; ignored');
    return null;
  }
  return clear.slice(BINDING.length) || null;
}

/** The key in force and where it comes from: the database first, then `GIPHY_API_KEY`. */
export async function effectiveGiphyKey(
  db: Database,
  config: { encryptionKey: string; giphyApiKey?: string | null },
  log: Pick<Logger, 'error'>,
): Promise<{ key: string | null; source: GifKeyState['source'] }> {
  const stored = await storedGiphyKey(db, config.encryptionKey, log);
  if (stored) return { key: stored, source: 'database' };
  const env = config.giphyApiKey?.trim();
  return env ? { key: env, source: 'environment' } : { key: null, source: null };
}

export async function giphyKeyState(
  db: Database,
  config: { encryptionKey: string; giphyApiKey?: string | null },
  log: Pick<Logger, 'error'>,
): Promise<GifKeyState> {
  const { key, source } = await effectiveGiphyKey(db, config, log);
  return { configured: key !== null, source };
}

export async function saveGiphyKey(db: Database, encryptionKey: string, key: string): Promise<void> {
  const value = encrypt(`${BINDING}${key}`, encryptionKey);
  await db
    .withTables<Tables>()
    .insertInto('instance_keys')
    .values({ name: GIPHY_KEY_NAME, value })
    .onConflict((oc) => oc.column('name').doUpdateSet({ value }))
    .execute();
}

export async function deleteGiphyKey(db: Database): Promise<void> {
  await db.withTables<Tables>().deleteFrom('instance_keys').where('name', '=', GIPHY_KEY_NAME).execute();
}
