// The out-of-office reply written as the `vacation` of Plimail's Sieve script (specs/api/autoreply.md#on-the-mail-server):
// the mail server answers on delivery, even while Plimail is down. The rules already in the script are kept, the
// script is placed as the server filters routes place it (activated, or included in the user's active script),
// and anything that keeps it from running is a reason to fall back to Plimail's own reply.
import { PLIMAIL_SIEVE_SCRIPT } from '@plimail/contract';
import {
  fromFilterRules,
  readScript,
  SieveError,
  type SieveFilters,
  SieveScriptError,
  saveFilters,
  UNAVAILABLE_CODES,
  type Vacation,
  validateVacation,
} from '@plimail/sieve';
import type { AccountRow } from '../accounts/store.ts';
import { type AccountSieve, SieveAccountError } from '../sieve/accountSieve.ts';
import { SieveReadOnlyError, sieveReadOnly } from '../sieve/readOnly.ts';
import type { AutoreplySettings } from './store.ts';

/** Why the mail server cannot run the reply. `transient` ones may work on the next try. */
export type SieveReason =
  | 'oauth'
  | 'not_imap'
  | 'read_only'
  | 'unavailable'
  | 'auth_failed'
  | 'no_vacation'
  | 'no_dates'
  | 'plimail_edited'
  | 'other_active'
  | 'rejected'
  | 'failed';

export class SieveUnusable extends Error {
  readonly reason: SieveReason;
  constructor(reason: SieveReason, message: string) {
    super(message);
    this.name = 'SieveUnusable';
    this.reason = reason;
  }
}

/** The Sieve reply for these settings: Sieve days only, the server's time zone, plain text only. */
export function toVacation(s: AutoreplySettings, addresses: string[]): Vacation {
  const checked = validateVacation({
    enabled: s.enabled,
    subject: s.subjectMode === 'custom' ? s.subject : '',
    body: s.bodyText,
    start: s.startDate,
    end: s.endDate,
    days: s.intervalDays,
    addresses: addresses.slice(0, 20),
  });
  if (!checked.ok) throw new SieveUnusable('rejected', checked.error);
  return checked.value;
}

/** Maps a failure of a Sieve session to a reason; anything unknown is `failed`. */
export function sieveReason(err: unknown): SieveUnusable {
  if (err instanceof SieveUnusable) return err;
  if (err instanceof SieveReadOnlyError) return new SieveUnusable('read_only', err.message);
  if (err instanceof SieveAccountError) {
    return new SieveUnusable(err.code === 'oauth_unsupported' ? 'oauth' : 'unavailable', err.message);
  }
  if (err instanceof SieveScriptError) {
    if (err.code === 'managed_edited') return new SieveUnusable('plimail_edited', err.message);
    if (err.code === 'active_conflict') return new SieveUnusable('other_active', err.message);
    if (err.code === 'extension_missing') return new SieveUnusable('no_dates', err.message);
    return new SieveUnusable('failed', err.message);
  }
  if (err instanceof SieveError) {
    if (err.code === 'auth_failed') return new SieveUnusable('auth_failed', err.message);
    if (err.code === 'rejected') return new SieveUnusable('rejected', err.message);
    if (UNAVAILABLE_CODES.has(err.code)) return new SieveUnusable('unavailable', err.message);
  }
  return new SieveUnusable('failed', err instanceof Error ? err.message : String(err));
}

/**
 * Writes `vacation` into Plimail's script on the account's server and makes the script run. Throws
 * `SieveUnusable` with the reason when it cannot; nothing is changed on the server then, except when the
 * server itself refused the final write.
 */
export async function writeSieveVacation(
  sieve: AccountSieve,
  account: AccountRow,
  vacation: Vacation,
  trashFolder: string | null,
): Promise<void> {
  if (account.protocol !== 'imap') throw new SieveUnusable('not_imap', 'Not an IMAP account');
  if (sieveReadOnly()) throw new SieveUnusable('read_only', 'Sieve writes are off on this server');
  try {
    await sieve.run(account, async (session) => {
      const ext = new Set(session.capabilities.sieve);
      if (!ext.has('vacation')) throw new SieveUnusable('no_vacation', 'The server has no Sieve vacation');
      if ((vacation.start || vacation.end) && !(ext.has('date') && ext.has('relational'))) {
        throw new SieveUnusable('no_dates', 'The server cannot check dates in Sieve');
      }
      const scripts = await session.listScripts();
      const own = scripts.some((s) => s.name === PLIMAIL_SIEVE_SCRIPT)
        ? await session.getScript(PLIMAIL_SIEVE_SCRIPT)
        : null;
      const read = readScript(own);
      if (read.status === 'edited') {
        throw new SieveUnusable('plimail_edited', 'The Plimail script was edited by hand');
      }
      const rules =
        read.status === 'legacy'
          ? fromFilterRules(read.legacyRules ?? [], { trashFolder })
          : (read.filters?.rules ?? []);
      const filters: SieveFilters = { rules, vacation };
      await saveFilters(session, filters);
    });
  } catch (err) {
    throw sieveReason(err);
  }
}

/** The vacation of Plimail's script on the account's server, null when there is none. Read only. */
export async function readSieveVacation(sieve: AccountSieve, account: AccountRow): Promise<Vacation | null> {
  if (account.protocol !== 'imap') return null;
  try {
    return await sieve.run(account, async (session) => {
      const scripts = await session.listScripts();
      if (!scripts.some((s) => s.name === PLIMAIL_SIEVE_SCRIPT)) return null;
      return readScript(await session.getScript(PLIMAIL_SIEVE_SCRIPT)).filters?.vacation ?? null;
    });
  } catch (err) {
    throw sieveReason(err);
  }
}
