// Saving the out-of-office reply of an account (specs/api/autoreply.md#autoreplyupdate): checks the settings,
// picks where the reply runs (the mail server's Sieve, or Plimail), and makes sure the two never answer the
// same mail: a Sieve reply that is on is turned off on the server before Plimail takes over, and a failure to
// do so stops the save.
import { createHash } from 'node:crypto';
import { type Database, FairSlots, type Logger } from '@plimail/core';
import { sanitizeComposeBody } from '@plimail/mime';
import type { Vacation } from '@plimail/sieve';
import type { AccountRow } from '../accounts/store.ts';
import type { AccountSieve } from '../sieve/accountSieve.ts';
import { isTimeZone } from './rules.ts';
import { readSieveVacation, type SieveUnusable, toVacation, writeSieveVacation } from './sieveVacation.ts';
import {
  type AutoreplyEngine,
  type AutoreplyRow,
  type AutoreplySettings,
  getSettings,
  importSieveVacation,
  markSievePending,
  ownAddresses,
  saveSettings,
  sieveRetryLater,
  sieveWork,
  sieveWritten,
} from './store.ts';

export const MAX_SUBJECT = 200;
/** The Sieve model's limit, so a reply fits both engines. */
export const MAX_BODY_TEXT = 4000;
export const MAX_BODY_HTML = 50_000;
export const INTERVAL_DAYS = { min: 1, max: 30 } as const;

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function isDate(v: string): boolean {
  if (!DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
/** A control character other than tab and line feed (C0, DEL, C1, line and paragraph separators). */
function hasControl(s: string): boolean {
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    if (cp === 0x09 || cp === 0x0a) continue;
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029) return true;
  }
  return false;
}

/** The body of `autoreply.update`, checked and in canonical form. */
export function validateSettings(input: {
  enabled: boolean;
  startDate: string | null;
  endDate: string | null;
  timeZone: string;
  subjectMode: 'custom' | 'reply';
  subject: string;
  bodyText: string;
  bodyHtml?: string | null | undefined;
  intervalDays: number;
  mode?: 'auto' | 'sieve' | 'plimail' | undefined;
}): Checked<AutoreplySettings> {
  const subject = input.subject.trim();
  if (subject.length > MAX_SUBJECT || /[\r\n]/.test(subject) || hasControl(subject))
    return { ok: false, error: 'Invalid subject' };
  const bodyText = input.bodyText.replace(/\r\n?/g, '\n').trim();
  if (bodyText.length > MAX_BODY_TEXT || hasControl(bodyText.replace(/\n/g, '')))
    return { ok: false, error: 'Invalid message' };
  const rawHtml = input.bodyHtml?.trim() || null;
  if (rawHtml !== null && rawHtml.length > MAX_BODY_HTML) return { ok: false, error: 'Invalid HTML message' };
  const bodyHtml = rawHtml === null ? null : sanitizeComposeBody(rawHtml).trim() || null;
  if (input.enabled && !bodyText) return { ok: false, error: 'Write the message to send' };
  if (input.enabled && input.subjectMode === 'custom' && !subject)
    return { ok: false, error: 'Write the subject of the reply' };
  const startDate = input.startDate || null;
  const endDate = input.endDate || null;
  if ((startDate !== null && !isDate(startDate)) || (endDate !== null && !isDate(endDate)))
    return { ok: false, error: 'Invalid date' };
  if (startDate && endDate && endDate < startDate)
    return { ok: false, error: 'The end date is before the start date' };
  const timeZone = input.timeZone.trim() || 'UTC';
  if (!isTimeZone(timeZone)) return { ok: false, error: 'Unknown time zone' };
  const days = input.intervalDays;
  if (!Number.isInteger(days) || days < INTERVAL_DAYS.min || days > INTERVAL_DAYS.max)
    return { ok: false, error: `Days must be between ${INTERVAL_DAYS.min} and ${INTERVAL_DAYS.max}` };
  return {
    ok: true,
    value: {
      enabled: input.enabled,
      startDate,
      endDate,
      timeZone,
      subjectMode: input.subjectMode,
      subject,
      bodyText,
      bodyHtml,
      intervalDays: days,
      mode: input.mode ?? 'auto',
    },
  };
}

export type ApplyDeps = {
  db: Database;
  sieve: AccountSieve;
  log: Pick<Logger, 'info' | 'warn'>;
  trashFolder(account: AccountRow): Promise<string | null>;
};

/** A save refused because the Sieve side could not be written; nothing was stored. */
export class AutoreplySieveError extends Error {
  readonly cause: SieveUnusable;
  constructor(cause: SieveUnusable) {
    super(cause.message);
    this.name = 'AutoreplySieveError';
    this.cause = cause;
  }
}

/**
 * Stores `next` for the account and puts it where it runs. Throws AutoreplySieveError when the Sieve side
 * must be written (mode `sieve`, or a Sieve reply that is on must be changed or turned off) and cannot be.
 */
export async function applyAutoreply(
  deps: ApplyDeps,
  account: AccountRow,
  userId: string,
  next: AutoreplySettings,
): Promise<AutoreplyRow> {
  const prev = (await findServerVacation(deps, account, userId)) ?? (await getSettings(deps.db, account.id));
  // a Sieve reply that is on, or may still be (its turning off is pending): the server answers with it
  const sieveLive = prev?.engine === 'sieve' && (prev.enabled || prev.sievePending);
  const addresses = await ownAddresses(deps.db, account.id);
  const write = async (settings: AutoreplySettings) =>
    writeSieveVacation(deps.sieve, account, toVacation(settings, addresses), await deps.trashFolder(account));

  let engine: AutoreplyEngine | null = prev?.engine ?? null;
  let engineReason: string | null = prev?.engineReason ?? null;
  let sievePending = false;

  if (!next.enabled) {
    if (prev?.engine === 'sieve') {
      try {
        await write(next);
        engineReason = null;
      } catch (err) {
        // Off here at once; the server keeps answering until Plimail can write it (retried, and said so).
        const why = err as SieveUnusable;
        deps.log.warn(
          { accountId: account.id, reason: why.reason },
          'autoreply: turned off here, the server vacation is still on (retried later)',
        );
        sievePending = true;
        engineReason = why.reason;
      }
    }
  } else {
    const trySieve = next.mode === 'sieve' || (next.mode === 'auto' && next.bodyHtml === null);
    let onSieve = false;
    if (trySieve) {
      try {
        await write(next);
        onSieve = true;
        engineReason = null;
      } catch (err) {
        const why = err as SieveUnusable;
        if (next.mode === 'sieve' || sieveLive) throw new AutoreplySieveError(why);
        deps.log.info(
          { accountId: account.id, reason: why.reason },
          'autoreply: Sieve not used, Plimail replies',
        );
        engineReason = why.reason;
      }
    } else {
      // Plimail replies: a Sieve reply still on must go first, or both would answer
      if (sieveLive) {
        try {
          await write({ ...next, enabled: false });
        } catch (err) {
          throw new AutoreplySieveError(err as SieveUnusable);
        }
      }
      engineReason = next.mode === 'plimail' ? null : 'html';
    }
    engine = onSieve ? 'sieve' : 'plimail';
  }
  const sieveFailedPass = engineReason === 'auth_failed' ? passFingerprint(account) : null;
  return saveSettings(
    deps.db,
    { accountId: account.id, userId, engine, engineReason, sievePending, sieveFailedPass },
    next,
  );
}

/** Sieve failures that may pass: auto mode tries Sieve again for them. */
export const TRANSIENT_REASONS = ['unavailable', 'failed', 'read_only'] as const;

/**
 * A fingerprint of the stored (encrypted) password, to tell whether it changed since the server refused it.
 * Never the password itself, and not reversible.
 */
export function passFingerprint(account: Pick<AccountRow, 'auth_pass'>): string | null {
  return account.auth_pass ? createHash('sha256').update(account.auth_pass).digest('hex').slice(0, 32) : null;
}

/** Whether the account could have a Sieve vacation at all (nothing is sent to find out). */
const sieveCapable = (account: AccountRow) => account.protocol === 'imap' && !account.oauth_provider;

/**
 * The vacation of Plimail's script on the server, when the account has no settings row yet (one written by the
 * old backend or by the server filters screen): recorded as a reply that runs on Sieve, so the page shows it and
 * a save turns it off before Plimail answers. Returns the row then, null otherwise. Never throws: a server that
 * cannot be read is logged and treated as having none.
 */
export async function findServerVacation(
  deps: Pick<ApplyDeps, 'db' | 'sieve' | 'log'>,
  account: AccountRow,
  userId: string,
): Promise<AutoreplyRow | null> {
  if (!sieveCapable(account) || (await getSettings(deps.db, account.id))) return null;
  let found: Vacation | null;
  try {
    found = await readSieveVacation(deps.sieve, account);
  } catch (err) {
    deps.log.info(
      { accountId: account.id, reason: (err as SieveUnusable).reason },
      'autoreply: server vacation not read',
    );
    return null;
  }
  if (!found) return null;
  await importSieveVacation(deps.db, { accountId: account.id, userId }, found);
  return getSettings(deps.db, account.id);
}

/**
 * The upkeep the responder runs every 15 minutes: writes the Sieve side of the rows marked pending (a turn-off
 * the server did not take), and in auto mode tries Sieve again after a failure that may have passed. A row
 * saved meanwhile is never overwritten: the write is checked against it and marked pending again.
 */
export async function maintainSieve(
  deps: ApplyDeps & { account(userId: string, accountId: string): Promise<AccountRow | null> },
  retryMs: number,
): Promise<void> {
  // Users side by side, so a slow server delays the accounts of its own user only. One session fewer than there are
  // (SIEVE_SESSIONS): a user who saves his filters meanwhile finds a place.
  const slots = new FairSlots({ total: 2, perOwner: 1 });
  const rows = await sieveWork(deps.db, TRANSIENT_REASONS);
  await Promise.all(rows.map((row) => slots.run(row.userId, () => maintainRow(deps, row, retryMs))));
}

async function maintainRow(
  deps: Parameters<typeof maintainSieve>[0],
  row: Awaited<ReturnType<typeof sieveWork>>[number],
  retryMs: number,
): Promise<void> {
  const account = await deps.account(row.userId, row.accountId);
  if (!account) return;
  // a refused login is never tried again with the same password (fail2ban); a new one is tried at once
  if (row.sieveFailedPass && row.sieveFailedPass === passFingerprint(account)) return;
  const addresses = await ownAddresses(deps.db, account.id);
  const pending = row.sievePending;
  const settings = pending ? { ...row, enabled: row.engine === 'sieve' && row.enabled } : row;
  try {
    await writeSieveVacation(
      deps.sieve,
      account,
      toVacation(settings, addresses),
      await deps.trashFolder(account),
    );
  } catch (err) {
    deps.log.info(
      { accountId: row.accountId, reason: (err as SieveUnusable).reason },
      'autoreply: Sieve still not written',
    );
    const why = (err as SieveUnusable).reason;
    await sieveRetryLater(
      deps.db,
      row.accountId,
      retryMs,
      why === 'auth_failed' ? passFingerprint(account) : null,
    );
    return;
  }
  if (!(await sieveWritten(deps.db, row, !pending))) await markSievePending(deps.db, row.accountId);
  else deps.log.info({ accountId: row.accountId, pending }, 'autoreply: Sieve side written');
}
