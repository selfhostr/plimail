// `auth_events`: the security log the admin page shows (specs/api/auth.md#auth-events). Written fire
// and forget: a failed insert is logged and never fails the request.
import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';
import { background } from '../background.ts';

export type AuthEventInput = {
  username?: string | null;
  userId?: string | null;
  actorUsername?: string | null;
  ip?: string | null;
  success: boolean;
};

export const AUTH_EVENTS_KEPT_DAYS = 90;

export function logAuthEvent(db: Database, log: Logger, type: string, e: AuthEventInput): Promise<void> {
  return background(
    db
      .insertInto('auth_events')
      .values({
        event_type: type,
        username: e.username || null,
        user_id: e.userId || null,
        actor_username: e.actorUsername || null,
        ip: e.ip ? e.ip.slice(0, 45) : null,
        success: e.success,
      })
      .execute()
      .then(
        () => {},
        (err) => log.error({ err, type }, 'auth event insert failed'),
      ),
  );
}

/** Deletes rows older than 90 days; main.ts runs it every hour. */
export async function pruneAuthEvents(db: Database): Promise<void> {
  await db
    .deleteFrom('auth_events')
    .where('created_at', '<', sql<Date>`NOW() - make_interval(days => ${AUTH_EVENTS_KEPT_DAYS})`)
    .execute();
}
