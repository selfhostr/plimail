// The fresh confirmation of an administrator's identity (`admin.backupConfirm`: password or two-factor code), kept in
// their browser session for five minutes. Backups, restores and the accounts of another person ask for it.
import type { Context } from 'hono';
import type { AppEnv } from '../env.ts';

export const ADMIN_CONFIRMATION_MS = 5 * 60 * 1000;
export type AdminConfirmation = { userId: string; until: number };

/** Until when the confirmation of this session counts, or null when there is none for this user any more. */
export function adminConfirmedUntil(c: Context<AppEnv>, now: number): number | null {
  const conf = c.get('session').data.backupConfirmation as AdminConfirmation | undefined;
  return conf && conf.userId === c.get('userId') && conf.until > now ? conf.until : null;
}
