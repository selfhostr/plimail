// What the two PGP routes that V1 really implements need (specs/api/v1-1-empty.md#pgpkdf): the stable
// per-user key-derivation salt, and a check of the user's current password.
import { randomBytes } from 'node:crypto';
import type { Database } from '@plimail/core';

export interface PgpDirectory {
  /** The user's salt (base64 of 16 random bytes): created on first call, never changed afterwards. */
  getOrCreateSalt(userId: string): Promise<string>;
}

export type PasswordCheck =
  | { status: 'ok'; hasPassword: boolean; ok: boolean }
  /** The login limiter refused the attempt. */
  | { status: 'limited'; retryAfterSeconds: number };

/**
 * Checks `password` against the signed-in user's account password. The implementation is the auth
 * domain's (bcrypt, and the budget of a password asked again, keyed by `session`: auth/http.ts sessionKey): a
 * wrong password counts, a right one resets the budget.
 */
export interface PasswordVerifier {
  verify(userId: string, password: string, address: string, session: string): Promise<PasswordCheck>;
}

export const newSalt = (): string => randomBytes(16).toString('base64');

export class PgPgpDirectory implements PgpDirectory {
  private readonly db: Database;
  constructor(db: Database) {
    this.db = db;
  }

  async getOrCreateSalt(userId: string): Promise<string> {
    // One statement: two concurrent first calls agree on the same salt.
    const row = await this.db
      .updateTable('users')
      .set((eb) => ({ pgp_kdf_salt: eb.fn.coalesce('pgp_kdf_salt', eb.val(newSalt())) }))
      .where('id', '=', userId)
      .returning('pgp_kdf_salt')
      .executeTakeFirstOrThrow();
    return row.pgp_kdf_salt as string;
  }
}

export class MemoryPgpDirectory implements PgpDirectory {
  readonly salts = new Map<string, string>();
  async getOrCreateSalt(userId: string): Promise<string> {
    let salt = this.salts.get(userId);
    if (!salt) {
      salt = newSalt();
      this.salts.set(userId, salt);
    }
    return salt;
  }
}

/** For tests: `passwords` maps a user id to the right password; `limit` makes the limiter refuse. */
export class MemoryPasswordVerifier implements PasswordVerifier {
  readonly passwords = new Map<string, string>();
  limit: number | null = null;
  readonly calls: Array<{ userId: string; address: string }> = [];
  async verify(userId: string, password: string, address: string): Promise<PasswordCheck> {
    this.calls.push({ userId, address });
    if (this.limit !== null) return { status: 'limited', retryAfterSeconds: this.limit };
    const right = this.passwords.get(userId);
    if (right === undefined) return { status: 'ok', hasPassword: false, ok: false };
    return { status: 'ok', hasPassword: true, ok: password === right };
  }
}
