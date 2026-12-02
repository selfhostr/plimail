// TOTP recovery codes (specs/api/auth.md#totprecoverycodes): an opt-in fallback for the authenticator at
// the second step of a sign-in. New in this backend (the old one has none). Each code is shown once, then
// only its HMAC is stored in `totp_recovery_codes` (migrations.ts), one row per code, used at most once.
//
// Why HMAC and not bcrypt: a code carries about 49.5 bits (10 characters out of 31), and the HMAC key is
// derived from ENCRYPTION_KEY, which never sits in the database. A database dump alone gives nothing to
// brute force; an attacker who also holds ENCRYPTION_KEY can decrypt `users.totp_secret` anyway, which is
// worth more than the codes. A keyed hash also lets a sign-in find the code with one indexed lookup, where
// bcrypt would cost up to ten comparisons per attempt.
//
// Each row also keeps `secret_hash`, a keyed hash of the TOTP secret the codes were made for. A code only
// counts while that secret is still the user's: codes of an earlier secret (left behind by the old backend
// after a rollback, which neither knows nor deletes this table) never work with a new one.
import { createHmac, randomInt } from 'node:crypto';
import type { Database } from '@plimail/core';
import { type Generated, sql } from 'kysely';

export const RECOVERY_CODE_COUNT = 10;
export const RECOVERY_CODE_LENGTH = 10;
/** Lower case letters and digits without 0, 1, i, l and o, which read alike: 31 symbols. */
export const RECOVERY_CODE_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

const CODE_RE = new RegExp(`^[${RECOVERY_CODE_ALPHABET}]{${RECOVERY_CODE_LENGTH}}$`);

type TotpRecoveryCodesTable = {
  id: Generated<string>;
  user_id: string;
  code_hash: string;
  secret_hash: string;
  used_at: Date | null;
  created_at: Generated<Date>;
};

type Tables = { totp_recovery_codes: TotpRecoveryCodesTable };

const tables = (db: Database) => db.withTables<Tables>();

/** The HMAC key of this feature, derived from ENCRYPTION_KEY so it is never the key itself. */
function subKey(encryptionKey: string): Buffer {
  return createHmac('sha256', encryptionKey).update('plimail/totp-recovery-codes/v1').digest();
}

/** `abcde-fghjk`: how a code is shown. The hyphen is only for reading; input may leave it out. */
export function formatRecoveryCode(code: string): string {
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

/**
 * The code as typed, without spaces or hyphens, in lower case; null when it cannot be a recovery code
 * (wrong length or a character outside the alphabet), so it never reaches the database.
 */
export function normalizeRecoveryCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 64) return null;
  const code = input.replace(/[\s-]/g, '').toLowerCase();
  return CODE_RE.test(code) ? code : null;
}

/** A fresh, uniformly random code (unformatted). */
export function newRecoveryCode(): string {
  let code = '';
  for (let i = 0; i < RECOVERY_CODE_LENGTH; i++) {
    code += RECOVERY_CODE_ALPHABET[randomInt(RECOVERY_CODE_ALPHABET.length)];
  }
  return code;
}

/** Keyed hash of one normalized code, bound to its user: the same code of two users hashes apart. */
export function recoveryCodeHash(encryptionKey: string, userId: string, code: string): string {
  return createHmac('sha256', subKey(encryptionKey)).update(`code:${userId}:${code}`).digest('hex');
}

/** Keyed hash of the (decrypted) TOTP secret the codes belong to. */
export function totpSecretHash(encryptionKey: string, secret: string): string {
  return createHmac('sha256', subKey(encryptionKey)).update(`secret:${secret}`).digest('hex');
}

/**
 * Replaces every code of the user with RECOVERY_CODE_COUNT new ones, in the caller's transaction, and
 * returns them formatted. The only time the codes exist in clear.
 */
export async function replaceRecoveryCodes(
  trx: Database,
  encryptionKey: string,
  userId: string,
  secret: string,
): Promise<string[]> {
  const codes = new Set<string>();
  while (codes.size < RECOVERY_CODE_COUNT) codes.add(newRecoveryCode());
  const secretHash = totpSecretHash(encryptionKey, secret);
  await tables(trx).deleteFrom('totp_recovery_codes').where('user_id', '=', userId).execute();
  await tables(trx)
    .insertInto('totp_recovery_codes')
    .values(
      [...codes].map((code) => ({
        user_id: userId,
        code_hash: recoveryCodeHash(encryptionKey, userId, code),
        secret_hash: secretHash,
      })),
    )
    .execute();
  return [...codes].map(formatRecoveryCode);
}

/** Deletes every code of the user (TOTP turned off, or a new secret). */
export async function deleteRecoveryCodes(db: Database, userId: string): Promise<void> {
  await tables(db).deleteFrom('totp_recovery_codes').where('user_id', '=', userId).execute();
}

/**
 * Uses one code: marks it used if it is the user's, unused and made for `secret`. A single conditional
 * UPDATE, so two requests racing with the same code cannot both succeed. True when the code was taken.
 */
export async function useRecoveryCode(
  db: Database,
  encryptionKey: string,
  userId: string,
  secret: string,
  code: string,
): Promise<boolean> {
  const row = await tables(db)
    .updateTable('totp_recovery_codes')
    .set({ used_at: sql<Date>`NOW()` })
    .where('user_id', '=', userId)
    .where('code_hash', '=', recoveryCodeHash(encryptionKey, userId, code))
    .where('secret_hash', '=', totpSecretHash(encryptionKey, secret))
    .where('used_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

export type RecoveryCodesStatus = { remaining: number; used: number; generatedAt: Date | null };

/** Counts the user's codes made for `secret` (none when it is null: TOTP off or unreadable). */
export async function recoveryCodesStatus(
  db: Database,
  encryptionKey: string,
  userId: string,
  secret: string | null,
): Promise<RecoveryCodesStatus> {
  if (!secret) return { remaining: 0, used: 0, generatedAt: null };
  const row = await tables(db)
    .selectFrom('totp_recovery_codes')
    .select([
      sql<string>`count(*) FILTER (WHERE used_at IS NULL)`.as('remaining'),
      sql<string>`count(*) FILTER (WHERE used_at IS NOT NULL)`.as('used'),
      sql<Date | null>`min(created_at)`.as('generated_at'),
    ])
    .where('user_id', '=', userId)
    .where('secret_hash', '=', totpSecretHash(encryptionKey, secret))
    .executeTakeFirst();
  return {
    remaining: Number(row?.remaining ?? 0),
    used: Number(row?.used ?? 0),
    generatedAt: row?.generated_at ?? null,
  };
}
