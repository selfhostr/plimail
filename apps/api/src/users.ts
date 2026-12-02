import type { Database, Logger } from '@plimail/core';
import { sessionEpochSql } from './auth/sessionEpoch.ts';
import type { UserDirectory, UserRecord } from './env.ts';

const LAST_SEEN_EVERY_MS = 5 * 60 * 1000;

/** Remembers when each user's activity was last written, so it is written at most every 5 minutes. */
export function lastSeenThrottle(write: (userId: string) => Promise<void>, now: () => number = Date.now) {
  const written = new Map<string, number>();
  return (userId: string): void => {
    const t = now();
    const last = written.get(userId);
    if (last !== undefined && t - last < LAST_SEEN_EVERY_MS) return;
    written.set(userId, t);
    write(userId).catch(() => written.delete(userId));
  };
}

export class PgUserDirectory implements UserDirectory {
  private readonly db: Database;
  readonly touchLastSeen: (userId: string) => void;

  constructor(db: Database, log: Logger) {
    this.db = db;
    this.touchLastSeen = lastSeenThrottle(async (userId) => {
      try {
        await db.updateTable('users').set({ last_seen_at: new Date() }).where('id', '=', userId).execute();
      } catch (err) {
        log.warn({ err }, 'last_seen_at update failed');
        throw err;
      }
    });
  }

  async find(userId: string): Promise<UserRecord | null> {
    const row = await this.db
      .selectFrom('users')
      .select(['id', 'is_admin', sessionEpochSql.as('session_epoch')])
      .where('id', '=', userId)
      .executeTakeFirst();
    return row ? { id: row.id, isAdmin: row.is_admin, sessionEpoch: row.session_epoch } : null;
  }
}
