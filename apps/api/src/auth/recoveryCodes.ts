// TOTP recovery codes (specs/api/auth.md#totprecoverycodes): an opt-in fallback for the authenticator at
// the second step of a sign-in. New in this backend (the old one has none). Each code is shown once, then
// only its HMAC is stored in `totp_recovery_codes` (migrations.ts), one row per code, used at most once.
//
// Why HMAC and not bcrypt: a code carries about 49.5 bits (10 characters out of 31), and the HMAC key is a
// random instance key stored only encrypted under ENCRYPTION_KEY (`instance_keys`, row
// `totp_recovery_codes`). A database dump alone gives nothing to brute force; an attacker who also holds
// ENCRYPTION_KEY can decrypt `users.totp_secret` anyway, which is worth more than the codes. A keyed hash
// also lets a sign-in find the code with one indexed lookup, where bcrypt would cost up to ten comparisons
// per attempt.
//
// Why a stored random key and not one derived from ENCRYPTION_KEY: a key rotation re-encrypts the stored
// key like `users.totp_secret`, so the codes keep working after it. A derived key would change with the
// rotation and void every code without telling anyone, while TOTP itself kept working. The rotation tool
// must therefore re-encrypt this row (`instance_keys.value` where `name = 'totp_recovery_codes'`).
//
// Each row also keeps `secret_hash`, a keyed hash of the TOTP secret the codes were made for. A code only
// counts while that secret is still the user's: codes of an earlier secret (left behind by the old backend
// after a rollback, which neither knows nor deletes this table) never work with a new one.
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { type Database, decrypt, encrypt, type KeyInput } from '@plimail/core';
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

type InstanceKeysTable = {
  name: string;
  value: string;
  created_at: Generated<Date>;
};

type Tables = { totp_recovery_codes: TotpRecoveryCodesTable; instance_keys: InstanceKeysTable };

const tables = (db: Database) => db.withTables<Tables>();

type DecryptLog = { error(obj: object, msg: string): void };

/** The `instance_keys` row of the HMAC key. A key rotation re-encrypts its `value`. */
export const RECOVERY_KEY_NAME = 'totp_recovery_codes';

/**
 * Prefix of the clear text inside the encrypted value: `totp-recovery-key:v1:<64 hex>`. `enc:v1` uses
 * one key for every column, so without it a ciphertext of another column (an IMAP password chosen by
 * whoever can write to the database) would be taken as the HMAC key. A value without it is refused.
 */
export const RECOVERY_KEY_PREFIX = 'totp-recovery-key:v1:';

/**
 * Thrown when the stored HMAC key cannot be decrypted (wrong ENCRYPTION_KEY, or a damaged row) or does not
 * hold RECOVERY_KEY_PREFIX followed by 64 hexadecimal characters.
 */
export class RecoveryKeyUnreadableError extends Error {
  constructor() {
    super('The TOTP recovery code key cannot be decrypted with ENCRYPTION_KEY');
    this.name = 'RecoveryKeyUnreadableError';
  }
}

/**
 * The HMAC key of this feature: 32 random bytes, stored encrypted under ENCRYPTION_KEY. Null when no code
 * was ever generated on this instance (nothing to check against). With `create`, the first call makes the
 * key; two first calls at once keep the one that was written first. Throws RecoveryKeyUnreadableError when
 * the row exists but does not decrypt: a new key would silently void every code, so it is never replaced.
 */
export async function recoveryKey(
  db: Database,
  encryptionKey: KeyInput,
  log: DecryptLog,
  opts: { create?: boolean } = {},
): Promise<Buffer | null> {
  const read = () =>
    tables(db)
      .selectFrom('instance_keys')
      .select('value')
      .where('name', '=', RECOVERY_KEY_NAME)
      .executeTakeFirst();
  let row = await read();
  if (!row && opts.create) {
    const value = encrypt(`${RECOVERY_KEY_PREFIX}${randomBytes(32).toString('hex')}`, encryptionKey);
    await tables(db)
      .insertInto('instance_keys')
      .values({ name: RECOVERY_KEY_NAME, value })
      .onConflict((oc) => oc.column('name').doNothing())
      .execute();
    row = await read();
  }
  if (!row) return null;
  const clear = decrypt(row.value, encryptionKey, log);
  // A value without the `enc:v1:` prefix comes back as is: only an encrypted, prefixed 32-byte key is taken.
  const hex = clear?.startsWith(RECOVERY_KEY_PREFIX) ? clear.slice(RECOVERY_KEY_PREFIX.length) : null;
  if (!row.value.startsWith('enc:v1:') || !hex || !/^[0-9a-f]{64}$/.test(hex)) {
    log.error({ name: RECOVERY_KEY_NAME }, 'TOTP recovery code key unreadable');
    throw new RecoveryKeyUnreadableError();
  }
  return Buffer.from(hex, 'hex');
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
export function recoveryCodeHash(key: Buffer, userId: string, code: string): string {
  return createHmac('sha256', key).update(`code:${userId}:${code}`).digest('hex');
}

/** Keyed hash of the (decrypted) TOTP secret the codes belong to. */
export function totpSecretHash(key: Buffer, secret: string): string {
  return createHmac('sha256', key).update(`secret:${secret}`).digest('hex');
}

/**
 * Replaces every code of the user with RECOVERY_CODE_COUNT new ones, in the caller's transaction, and
 * returns them formatted. The only time the codes exist in clear. `key` comes from recoveryKey (create).
 */
export async function replaceRecoveryCodes(
  trx: Database,
  key: Buffer,
  userId: string,
  secret: string,
): Promise<string[]> {
  const codes = new Set<string>();
  while (codes.size < RECOVERY_CODE_COUNT) codes.add(newRecoveryCode());
  const secretHash = totpSecretHash(key, secret);
  await tables(trx).deleteFrom('totp_recovery_codes').where('user_id', '=', userId).execute();
  await tables(trx)
    .insertInto('totp_recovery_codes')
    .values(
      [...codes].map((code) => ({
        user_id: userId,
        code_hash: recoveryCodeHash(key, userId, code),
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
  encryptionKey: KeyInput,
  log: DecryptLog,
  userId: string,
  secret: string,
  code: string,
): Promise<boolean> {
  const key = await recoveryKey(db, encryptionKey, log);
  if (!key) return false;
  const row = await tables(db)
    .updateTable('totp_recovery_codes')
    .set({ used_at: sql<Date>`NOW()` })
    .where('user_id', '=', userId)
    .where('code_hash', '=', recoveryCodeHash(key, userId, code))
    .where('secret_hash', '=', totpSecretHash(key, secret))
    .where('used_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

export type RecoveryCodesStatus = { remaining: number; used: number; generatedAt: Date | null };

/** Counts the user's codes made for `secret` (none when it is null: TOTP off or unreadable). */
export async function recoveryCodesStatus(
  db: Database,
  encryptionKey: KeyInput,
  log: DecryptLog,
  userId: string,
  secret: string | null,
): Promise<RecoveryCodesStatus> {
  const none = { remaining: 0, used: 0, generatedAt: null };
  if (!secret) return none;
  const key = await recoveryKey(db, encryptionKey, log);
  if (!key) return none;
  const row = await tables(db)
    .selectFrom('totp_recovery_codes')
    .select([
      sql<string>`count(*) FILTER (WHERE used_at IS NULL)`.as('remaining'),
      sql<string>`count(*) FILTER (WHERE used_at IS NOT NULL)`.as('used'),
      sql<Date | null>`min(created_at)`.as('generated_at'),
    ])
    .where('user_id', '=', userId)
    .where('secret_hash', '=', totpSecretHash(key, secret))
    .executeTakeFirst();
  return {
    remaining: Number(row?.remaining ?? 0),
    used: Number(row?.used ?? 0),
    generatedAt: row?.generated_at ?? null,
  };
}
