// sync.changes (specs/api/sync.md#syncchanges): the change feed of the offline clients, one page per call.
// Only the session user's rows are read (INV-24).
import { syncRoutes } from '@plimail/contract';
import type { Api } from '../route.ts';
import { cursorKeys, DEFAULT_LIMIT, decodeCursor, MAX_LIMIT, readChanges } from '../sync/changes.ts';

const [, changesRoute] = syncRoutes;

export function registerSyncChangeRoutes(api: Api): void {
  const { db } = api.deps;
  const keys = cursorKeys(api.deps.config.encryptionKey);
  api.route(changesRoute, async (c, { query }) => {
    const limit = query.limit === undefined ? DEFAULT_LIMIT : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)
      return c.json({ error: `limit must be 1 to ${MAX_LIMIT}` }, 400);
    const cursor = query.cursor === undefined ? undefined : decodeCursor(query.cursor, keys);
    if (cursor === undefined && query.cursor !== undefined) return c.json({ error: 'Invalid cursor' }, 400);
    // null: a v2 cursor sealed under another key (ENCRYPTION_KEY rotated): a reset, like a foreign database.
    return c.json(await readChanges(db, c.get('userId'), cursor ?? undefined, limit, keys), 200);
  });
}
