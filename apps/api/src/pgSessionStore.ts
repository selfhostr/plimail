// Sessions in Postgres (table `sessions`, migrations.ts), behind the SessionStore of session.ts.
// `user_id` mirrors `data.userId` so that ending every session of a user is one DELETE, and deleting
// the user deletes their sessions (ON DELETE CASCADE). A session that ends takes the browser push subscriptions it
// made with it (PushStore, which also checks the sign-in at each send).
import type { Database, Logger } from '@plimail/core';
import { PushStore } from '@plimail/push';
import type { Generated, Kysely } from 'kysely';
import { sql } from 'kysely';
import type { SessionData, SessionStore, StoredSession, UpdateOptions, UserSession } from './session.ts';

export type SessionsTable = {
  id: string;
  user_id: string | null;
  data: SessionData;
  expires_at: Date;
  created_at: Generated<Date>;
};

type SessionDb = Kysely<{ sessions: SessionsTable; users: { id: string } }>;

/** A rolling expiry is only rewritten when it moves by more than this, to spare a write per request. */
export const TOUCH_SLACK_MS = 60 * 1000;

// A user deleted meanwhile gives NULL rather than a foreign key error: the guard then signs it out.
function userIdOf(data: SessionData) {
  return typeof data.userId === 'string' && /^[0-9a-f-]{36}$/i.test(data.userId)
    ? sql<string | null>`(SELECT id FROM users WHERE id = ${data.userId}::uuid)`
    : sql<string | null>`NULL`;
}

const jsonOf = (data: SessionData) => sql<SessionData>`${JSON.stringify(data)}::jsonb`;

/**
 * The new data, but never with a lower `sessionEpoch` than the stored row: a request that loaded the
 * session before its own password change moved it to the new epoch must not write the old one back.
 */
function keepEpoch(json: ReturnType<typeof jsonOf>) {
  const stored = sql<number>`(sessions.data->>'sessionEpoch')::int`;
  return sql<SessionData>`CASE WHEN ${stored} > COALESCE((${json}->>'sessionEpoch')::int, -1)
    THEN ${json} || jsonb_build_object('sessionEpoch', ${stored}) ELSE ${json} END`;
}

/**
 * The lock state of a save. A stored `locked: true` is kept: a request that loaded the session before
 * `auth.lock` must not write `locked: false` back. The unlock (`opts.unlock`) clears it and bumps `lockGen`.
 * A save whose `lockGen` is not the stored one loaded the session before an unlock: the stored `locked`
 * wins, so a request loaded while locked cannot re-lock the session after a successful unlock.
 */
function keepLock(json: ReturnType<typeof keepEpoch>, unlock: boolean) {
  const gen = sql<number>`COALESCE((sessions.data->>'lockGen')::int, 0)`;
  if (unlock) {
    return sql<SessionData>`${json} || jsonb_build_object('locked', false, 'lockGen', ${gen} + 1)`;
  }
  return sql<SessionData>`CASE
    WHEN COALESCE((${json}->>'lockGen')::int, 0) <> ${gen}
      THEN (${json} - 'locked' - 'lockGen')
        || CASE WHEN sessions.data ? 'locked' THEN jsonb_build_object('locked', sessions.data->'locked') ELSE '{}'::jsonb END
        || CASE WHEN sessions.data ? 'lockGen' THEN jsonb_build_object('lockGen', sessions.data->'lockGen') ELSE '{}'::jsonb END
    WHEN sessions.data->'locked' = 'true'::jsonb THEN ${json} || '{"locked":true}'::jsonb
    ELSE ${json} END`;
}

export class PgSessionStore implements SessionStore {
  private readonly db: SessionDb;
  private readonly database: Database;

  private readonly log: Pick<Logger, 'error'> | undefined;

  constructor(db: Database, log?: Pick<Logger, 'error'>) {
    this.database = db;
    this.log = log;
    this.db = db.withTables<{ sessions: SessionsTable }>() as unknown as SessionDb;
  }

  async get(id: string): Promise<StoredSession | null> {
    const row = await this.db
      .selectFrom('sessions')
      .select(['data', 'expires_at'])
      .where('id', '=', id)
      .where('expires_at', '>', sql<Date>`NOW()`)
      .executeTakeFirst();
    return row ? { data: row.data, expiresAt: row.expires_at } : null;
  }

  async create(id: string, data: SessionData, expiresAt: Date): Promise<void> {
    await this.db
      .insertInto('sessions')
      .values({ id, user_id: userIdOf(data), data: jsonOf(data), expires_at: expiresAt })
      .execute();
  }

  async update(id: string, data: SessionData, expiresAt: Date, opts: UpdateOptions = {}): Promise<boolean> {
    // No upsert: a row deleted meanwhile (logout, password change, reset) must not come back.
    const merged = keepEpoch(jsonOf(data));
    const r = await this.db
      .updateTable('sessions')
      .set({ user_id: userIdOf(data), data: keepLock(merged, opts.unlock === true), expires_at: expiresAt })
      .where('id', '=', id)
      .executeTakeFirst();
    return Number(r.numUpdatedRows) > 0;
  }

  async touch(id: string, expiresAt: Date): Promise<void> {
    await this.db
      .updateTable('sessions')
      .set({ expires_at: expiresAt })
      .where('id', '=', id)
      .where('expires_at', '<', new Date(expiresAt.getTime() - TOUCH_SLACK_MS))
      .execute();
  }

  async destroy(id: string): Promise<boolean> {
    const row = await this.db
      .deleteFrom('sessions')
      .where('id', '=', id)
      .returning('user_id')
      .executeTakeFirst();
    if (row?.user_id) await this.dropPush([id], row.user_id);
    return row !== undefined;
  }

  async destroyUser(userId: string, exceptId?: string): Promise<string[]> {
    let q = this.db.deleteFrom('sessions').where('user_id', '=', userId);
    if (exceptId) q = q.where('id', '<>', exceptId);
    const ids = (await q.returning('id').execute()).map((r) => r.id);
    await this.dropPush(ids, userId);
    return ids;
  }

  /**
   * The browser push subscriptions of sessions that have just ended. Never throws: the sessions are gone, and the
   * caller must still hear it to close their sockets. What stays gets nothing, since each send checks the sign-in.
   */
  private async dropPush(ids: string[], legacyOf?: string): Promise<void> {
    try {
      const push = new PushStore(this.database);
      await push.removeForSessions(ids);
      if (legacyOf) await push.removeLegacy(legacyOf);
    } catch (err) {
      this.log?.error({ err }, 'push subscriptions of ended sessions not removed');
    }
  }

  async listUser(userId: string): Promise<UserSession[]> {
    const rows = await this.db
      .selectFrom('sessions')
      .select(['id', 'data', 'created_at', 'expires_at'])
      .where('user_id', '=', userId)
      .where('expires_at', '>', sql<Date>`NOW()`)
      .execute();
    // `user_id` mirrors `data.userId`; the filter on data is the second lock of INV-24.
    return rows
      .filter((r) => r.data?.userId === userId)
      .map((r) => ({ id: r.id, data: r.data, createdAt: r.created_at, expiresAt: r.expires_at }));
  }

  async unlockedIds(userIds: readonly string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (userIds.length === 0) return out;
    const rows = await this.db
      .selectFrom('sessions')
      .select(['id', 'user_id', 'data'])
      .where('user_id', 'in', userIds)
      .where('expires_at', '>', sql<Date>`NOW()`)
      .execute();
    for (const { id, user_id, data } of rows) {
      // The same second lock as listUser.
      if (user_id === null || data?.userId !== user_id || data.locked) continue;
      out.set(user_id, [...(out.get(user_id) ?? []), id]);
    }
    return out;
  }

  /** Deletes expired rows; main.ts runs it periodically. Returns how many. */
  async prune(): Promise<number> {
    const rows = await this.db
      .deleteFrom('sessions')
      .where('expires_at', '<=', sql<Date>`NOW()`)
      .returning('id')
      .execute();
    await this.dropPush(rows.map((r) => r.id));
    return rows.length;
  }
}
