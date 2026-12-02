// The per-user `syncInterval` preference (seconds, kept between 15 and 120 by the engine, else 60) sets how
// often the engine polls each of the user's accounts. The engine reads it when it connects an account, so a
// change reaches running accounts by connecting them again: stop, then start, which re-reads the row. This
// needs nothing new on `MailEngine`.

import type { MailEngine } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { parseSyncIntervalSeconds } from '@plimail/imap';

/** The interval the engine will use for a stored preference value, in seconds. */
export const effectiveSyncSeconds = (stored: unknown): number => parseSyncIntervalSeconds(stored) / 1000;

/** True when two stored values give the engine a different interval. */
export const syncIntervalChanged = (before: unknown, after: unknown): boolean =>
  effectiveSyncSeconds(before) !== effectiveSyncSeconds(after);

/** Restarts the user's enabled accounts so their polling uses the new interval. Never throws. */
export async function retimeUserAccounts(
  db: Database,
  engine: Pick<MailEngine, 'start' | 'stop'>,
  log: Logger,
  userId: string,
): Promise<void> {
  try {
    const rows = await db
      .selectFrom('email_accounts')
      .select('id')
      .where('user_id', '=', userId)
      .where('enabled', 'is not', false)
      .execute();
    for (const { id } of rows) {
      await engine.stop(id);
      await engine.start(id);
    }
  } catch (err) {
    log.error({ err, userId }, 'retiming the user accounts failed');
  }
}
