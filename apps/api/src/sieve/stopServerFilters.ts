// What Plimail left on a mail server when it goes: its filters and its out-of-office reply run there without it, and
// once the account is gone no screen of Plimail can stop them.
import type { Database, Logger } from '@plimail/core';
import { SieveError, stopFilters, UNAVAILABLE_CODES } from '@plimail/sieve';
import type { AccountRow } from '../accounts/store.ts';
import { getSettings } from '../autoreply/store.ts';
import { type AccountSieve, SieveAccountError } from './accountSieve.ts';

/**
 * - `off`: they ran, and no longer do;
 * - `none`: nothing of Plimail's ran there;
 * - `failed`: they may still run, the server could not be made to stop them;
 * - `unknown`: the server has no filters Plimail can reach, or did not answer, and nothing says Plimail put any.
 */
export type StoppedFilters = 'off' | 'none' | 'failed' | 'unknown';

/** How long whoever removes an account waits for its mail server. */
export const STOP_FILTERS_WAIT_MS = 10_000;

type Deps = { sieve: AccountSieve; log: Pick<Logger, 'info' | 'warn'> };

/** Whether the out-of-office reply Plimail knows of runs on the server. Read before the account's rows go. */
export async function repliesOnServer(db: Database, accountId: string): Promise<boolean> {
  const s = await getSettings(db, accountId);
  return s?.engine === 'sieve' && (s.enabled || s.sievePending);
}

/** The accounts Plimail can have put filters for. */
export const mayHaveServerFilters = (a: AccountRow): boolean =>
  a.protocol === 'imap' && !a.oauth_provider && !!a.auth_pass;

/**
 * Stops them, with the account as it was read: its row may be gone already, and should be, so that the upkeep of
 * the reply does not put it back. Never throws. Past `waitMs` it goes on in the background.
 */
export async function stopServerFilters(
  { sieve, log }: Deps,
  account: AccountRow,
  known: boolean,
  waitMs?: number,
): Promise<StoppedFilters> {
  if (!mayHaveServerFilters(account)) return 'none';
  const missed = known ? 'failed' : 'unknown';
  const run = sieve
    .run(account, stopFilters)
    .then((r): StoppedFilters => (r === 'kept' ? 'failed' : r))
    .catch((err: unknown): StoppedFilters => {
      const reached = !(
        err instanceof SieveAccountError ||
        (err instanceof SieveError && UNAVAILABLE_CODES.has(err.code))
      );
      const code = (err as { code?: unknown }).code;
      log.warn({ accountId: account.id, code }, 'server filters not stopped with their account');
      return reached ? 'failed' : missed;
    })
    .then((result) => {
      log.info({ accountId: account.id, result }, 'server filters of a removed account');
      return result;
    });
  if (waitMs === undefined) return run;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<StoppedFilters>((resolve) => {
    timer = setTimeout(() => resolve(missed), waitMs);
  });
  return Promise.race([run, late]).finally(() => clearTimeout(timer));
}
