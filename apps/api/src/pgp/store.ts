// The user's own OpenPGP keys (`pgp_keys`) and their keyring of correspondents' public keys
// (`pgp_public_keys`). Every query is scoped to the user: another user's key is simply not found.
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { type ParsedKey, PgpFormatError, parseOwnKey, parsePublicKeys } from './keys.ts';

export const MAX_OWN_KEYS = 50;
export const MAX_KEYRING_ROWS = 5000;
export const KEYRING_SOURCES = ['manual', 'wkd', 'autocrypt', 'attachment'] as const;
export type KeyringSource = (typeof KEYRING_SOURCES)[number];
export type Protection = 'passphrase' | 'login';

/** A refusal the route turns into its status. */
export class PgpRequestError extends Error {
  readonly status: 400 | 404 | 409;
  readonly code: string | undefined;
  constructor(status: 400 | 404 | 409, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const iso = (d: Date | string | null): string | null => (d === null ? null : new Date(d).toISOString());

type OwnRow = {
  id: string;
  account_id: string | null;
  fingerprint: string;
  emails: unknown;
  user_ids: unknown;
  algorithm: number | null;
  armored_public: string;
  armored_private: string;
  key_created_at: Date | string | null;
  created_at: Date | string;
  protection: string;
  auto_email: string | null;
  stale_at: Date | string | null;
};

export type OwnKey = {
  id: string;
  accountId: string | null;
  fingerprint: string;
  emails: string[];
  userIds: string[];
  algorithm: number | null;
  keyCreatedAt: string | null;
  createdAt: string;
  armoredPublic: string;
  armoredPrivate: string;
  protection: Protection;
  auto: boolean;
  stale: boolean;
};

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

const ownKey = (r: OwnRow): OwnKey => ({
  id: r.id,
  accountId: r.account_id,
  fingerprint: r.fingerprint,
  emails: strings(r.emails),
  userIds: strings(r.user_ids),
  algorithm: r.algorithm,
  keyCreatedAt: iso(r.key_created_at),
  createdAt: iso(r.created_at) as string,
  armoredPublic: r.armored_public,
  armoredPrivate: r.armored_private,
  protection: r.protection === 'login' ? 'login' : 'passphrase',
  auto: r.auto_email !== null,
  stale: r.stale_at !== null,
});

const OWN_COLUMNS = [
  'id',
  'account_id',
  'fingerprint',
  'emails',
  'user_ids',
  'algorithm',
  'armored_public',
  'armored_private',
  'key_created_at',
  'created_at',
  'protection',
  'auto_email',
  'stale_at',
] as const;

export type KeyringEntry = {
  id: string;
  email: string;
  fingerprint: string;
  armored: string;
  source: KeyringSource;
  verified: boolean;
  firstSeen: string;
  lastSeen: string;
  auto: boolean;
};

type RingRow = {
  id: string;
  email: string;
  fingerprint: string;
  armored: string;
  source: string;
  verified: boolean;
  first_seen: Date | string;
  last_seen: Date | string;
  auto_collected: boolean;
};

const ringEntry = (r: RingRow): KeyringEntry => ({
  id: r.id,
  email: r.email,
  fingerprint: r.fingerprint,
  armored: r.armored,
  source: r.source as KeyringSource,
  verified: r.verified,
  firstSeen: iso(r.first_seen) as string,
  lastSeen: iso(r.last_seen) as string,
  auto: r.auto_collected === true,
});

const RING_COLUMNS = [
  'id',
  'email',
  'fingerprint',
  'armored',
  'source',
  'verified',
  'first_seen',
  'last_seen',
  'auto_collected',
] as const;

export const isFingerprint = (v: string): boolean => /^[0-9a-f]{32,64}$/.test(v);
export const isUuid = (v: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

async function parsed<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof PgpFormatError) throw new PgpRequestError(400, err.message, err.code);
    throw err;
  }
}

/** The key to encrypt to out of the rows a keyring holds for one address: verified first, then most recently seen. */
export function preferredKeyringRow<T extends { verified: boolean; last_seen: Date | string }>(
  rows: T[],
): T | null {
  return (
    [...rows].sort(
      (a, b) =>
        Number(b.verified) - Number(a.verified) ||
        new Date(b.last_seen).getTime() - new Date(a.last_seen).getTime(),
    )[0] ?? null
  );
}

export type LookupKey = { fingerprint: string; armored: string; source: string; verified: boolean };
export type LookupEntry = { source: 'own' | 'keyring' | 'wkd' | null; keys: LookupKey[]; error?: boolean };

export class PgpKeyStore {
  private readonly db: Database;
  constructor(db: Database) {
    this.db = db;
  }

  async listOwn(userId: string): Promise<OwnKey[]> {
    const rows = await this.db
      .selectFrom('pgp_keys')
      .select(OWN_COLUMNS)
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .execute();
    return rows.map((r) => ownKey(r as OwnRow));
  }

  async addOwn(
    userId: string,
    input: { armoredPrivate: string; accountId: string | null; protection: Protection; auto?: boolean },
  ): Promise<OwnKey> {
    const pair = await parsed(parseOwnKey(input.armoredPrivate));
    if (!pair.emails.length) {
      throw new PgpRequestError(400, 'The key has no email address in its user IDs', 'no_email');
    }
    // A key the web app generated at the first Sign or Send encrypted: one address, unlocked with the
    // Plimail password. Stored in `auto_email`, the column the old backend marks its own generated keys with.
    const autoEmail = input.auto === true ? (pair.emails[0] as string) : null;
    if (autoEmail !== null && (pair.emails.length !== 1 || input.protection !== 'login')) {
      throw new PgpRequestError(
        400,
        'An automatic key is for one address and unlocks with the Plimail password',
        'invalid_auto_key',
      );
    }
    if (input.accountId !== null) {
      const account = isUuid(input.accountId)
        ? await this.db
            .selectFrom('email_accounts')
            .select('id')
            .where('id', '=', input.accountId)
            .where('user_id', '=', userId)
            .executeTakeFirst()
        : undefined;
      if (!account) throw new PgpRequestError(404, 'Account not found');
    }
    const row = await this.db.transaction().execute(async (trx) => {
      const count = await trx
        .selectFrom('pgp_keys')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('user_id', '=', userId)
        .executeTakeFirstOrThrow();
      if (Number(count.n) >= MAX_OWN_KEYS) throw new PgpRequestError(400, 'Too many keys');
      if (autoEmail !== null) {
        // Never a generated key over a usable key the address already has. A stale generated key (the
        // password no longer opens it) gives the address up; the unique index on (user_id, auto_email)
        // settles two requests at once.
        await trx
          .updateTable('pgp_keys')
          .set({ auto_email: null })
          .where('user_id', '=', userId)
          .where('auto_email', '=', autoEmail)
          .where('stale_at', 'is not', null)
          .execute();
        const usable = await trx
          .selectFrom('pgp_keys')
          .select('id')
          .where('user_id', '=', userId)
          .where('stale_at', 'is', null)
          .where(sql<boolean>`emails @> ${JSON.stringify([autoEmail])}::jsonb`)
          .executeTakeFirst();
        if (usable) throw new PgpRequestError(409, 'This address already has a key', 'exists');
      }
      return trx
        .insertInto('pgp_keys')
        .values({
          user_id: userId,
          account_id: input.accountId,
          fingerprint: pair.fingerprint,
          emails: JSON.stringify(pair.emails),
          user_ids: JSON.stringify(pair.userIds),
          algorithm: pair.algorithm,
          armored_public: pair.armoredPublic,
          armored_private: pair.armoredPrivate,
          key_created_at: pair.created,
          protection: input.protection,
          auto_email: autoEmail,
        })
        .onConflict((oc) => oc.doNothing())
        .returning(OWN_COLUMNS)
        .executeTakeFirst();
    });
    if (!row && autoEmail !== null)
      throw new PgpRequestError(409, 'This address already has a key', 'exists');
    if (!row) throw new PgpRequestError(409, 'This key is already in your keys', 'duplicate');
    return ownKey(row as OwnRow);
  }

  /** The same keys encrypted another way: all of `updates` or none, each checked to be the stored key, still protected. */
  async setProtection(
    userId: string,
    updates: Array<{ id: string; armoredPrivate: string; protection: Protection }>,
  ): Promise<number> {
    if (new Set(updates.map((u) => u.id)).size !== updates.length) {
      throw new PgpRequestError(400, 'A key is listed twice');
    }
    if (updates.some((u) => !isUuid(u.id))) throw new PgpRequestError(404, 'Key not found');
    const checked = await parsed(
      Promise.all(updates.map(async (u) => ({ ...u, pair: await parseOwnKey(u.armoredPrivate) }))),
    );
    return this.db.transaction().execute(async (trx) => {
      const rows = await trx
        .selectFrom('pgp_keys')
        .select(['id', 'fingerprint'])
        .where('user_id', '=', userId)
        .where(
          'id',
          'in',
          updates.map((u) => u.id),
        )
        .forUpdate()
        .execute();
      const byId = new Map(rows.map((r) => [r.id, r.fingerprint]));
      for (const u of checked) {
        const fingerprint = byId.get(u.id);
        if (!fingerprint) throw new PgpRequestError(404, 'Key not found');
        if (fingerprint !== u.pair.fingerprint) {
          throw new PgpRequestError(400, 'The private key does not belong to this key', 'invalid_key');
        }
      }
      for (const u of checked) {
        await trx
          .updateTable('pgp_keys')
          .set({ armored_private: u.pair.armoredPrivate, protection: u.protection, stale_at: null })
          .where('id', '=', u.id)
          .where('user_id', '=', userId)
          .execute();
      }
      return checked.length;
    });
  }

  async setStale(userId: string, id: string, stale: boolean): Promise<boolean> {
    if (!isUuid(id)) return false;
    const res = await this.db
      .updateTable('pgp_keys')
      .set({ stale_at: stale ? sql<Date>`coalesce(stale_at, now())` : null })
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .where('protection', '=', 'login')
      .executeTakeFirst();
    return Number(res.numUpdatedRows) > 0;
  }

  /** `false`: the key is not the user's. An account that is not the user's is refused with 404. */
  async setAccount(userId: string, id: string, accountId: string | null): Promise<boolean> {
    if (!isUuid(id)) return false;
    const key = await this.db
      .selectFrom('pgp_keys')
      .select('id')
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    if (!key) return false;
    if (accountId !== null) {
      const account = isUuid(accountId)
        ? await this.db
            .selectFrom('email_accounts')
            .select('id')
            .where('id', '=', accountId)
            .where('user_id', '=', userId)
            .executeTakeFirst()
        : undefined;
      if (!account) throw new PgpRequestError(404, 'Account not found');
    }
    await this.db
      .updateTable('pgp_keys')
      .set({ account_id: accountId })
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .execute();
    return true;
  }

  async removeOwn(userId: string, id: string): Promise<boolean> {
    if (!isUuid(id)) return false;
    const res = await this.db
      .deleteFrom('pgp_keys')
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  }

  async listKeyring(userId: string): Promise<KeyringEntry[]> {
    const rows = await this.db
      .selectFrom('pgp_public_keys')
      .select(RING_COLUMNS)
      .where('user_id', '=', userId)
      .orderBy('email')
      .orderBy('first_seen')
      .execute();
    return rows.map((r) => ringEntry(r as RingRow));
  }

  /**
   * Adds the public keys in `armored`, one row per address in their user IDs (or only `email`, which must be one
   * of them). A newer copy of a key replaces the stored one; where it came first from and whether the user
   * verified it stay.
   */
  async addToKeyring(
    userId: string,
    input: { armored: string; source: KeyringSource; email: string | null },
  ): Promise<KeyringEntry[]> {
    const keys = await parsed(parsePublicKeys(input.armored));
    const only = input.email ? input.email.trim().toLowerCase() : null;
    const wanted: Array<{ email: string; key: ParsedKey }> = [];
    for (const key of keys) {
      for (const email of only ? key.emails.filter((e) => e === only) : key.emails)
        wanted.push({ email, key });
    }
    if (!wanted.length) {
      throw new PgpRequestError(
        400,
        only ? 'The key has no user ID for this address' : 'The key has no email address in its user IDs',
        'no_email',
      );
    }
    return this.db.transaction().execute(async (trx) => {
      const count = await trx
        .selectFrom('pgp_public_keys')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('user_id', '=', userId)
        .executeTakeFirstOrThrow();
      if (Number(count.n) + wanted.length > MAX_KEYRING_ROWS) {
        throw new PgpRequestError(400, 'The keyring is full');
      }
      const added: KeyringEntry[] = [];
      for (const { email, key } of wanted) {
        const row = await trx
          .insertInto('pgp_public_keys')
          .values({
            user_id: userId,
            email,
            fingerprint: key.fingerprint,
            armored: key.armored,
            source: input.source,
          })
          .onConflict((oc) =>
            oc.columns(['user_id', 'email', 'fingerprint']).doUpdateSet({
              armored: key.armored,
              last_seen: sql<Date>`now()`,
              auto_collected: false,
            }),
          )
          .returning(RING_COLUMNS)
          .executeTakeFirstOrThrow();
        added.push(ringEntry(row as RingRow));
      }
      return added;
    });
  }

  async setVerified(userId: string, fingerprint: string, verified: boolean): Promise<boolean> {
    const res = await this.db
      .updateTable('pgp_public_keys')
      .set({ verified })
      .where('user_id', '=', userId)
      .where('fingerprint', '=', fingerprint)
      .executeTakeFirst();
    return Number(res.numUpdatedRows) > 0;
  }

  async removeFromKeyring(userId: string, fingerprint: string): Promise<boolean> {
    const res = await this.db
      .deleteFrom('pgp_public_keys')
      .where('user_id', '=', userId)
      .where('fingerprint', '=', fingerprint)
      .executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  }

  /**
   * The key to encrypt to for each address: the user's own, then the keyring's preferred one, then (unless
   * `local`) what `directory` finds, which is saved to the keyring. `chargeDirectory(n)` runs before the
   * first directory is asked and may throw to refuse (the route's limit).
   */
  async lookup(
    userId: string,
    emails: string[],
    opts: {
      local: boolean;
      directory: (email: string) => Promise<{ keys: ParsedKey[]; error?: boolean } | null>;
      chargeDirectory: (n: number) => void;
    },
  ): Promise<Record<string, LookupEntry>> {
    const wanted = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
    const results: Record<string, LookupEntry> = {};
    if (!wanted.length) return results;
    const own = await this.db
      .selectFrom('pgp_keys')
      .select(['fingerprint', 'emails', 'armored_public', 'key_created_at', 'stale_at'])
      .where('user_id', '=', userId)
      .execute();
    const ring = await this.db
      .selectFrom('pgp_public_keys')
      .select(['email', 'fingerprint', 'armored', 'source', 'verified', 'last_seen'])
      .where('user_id', '=', userId)
      .where('email', 'in', wanted)
      .execute();
    for (const email of wanted) {
      const mine = own
        .filter((r) => strings(r.emails).includes(email))
        .sort(
          (a, b) => new Date(b.key_created_at ?? 0).getTime() - new Date(a.key_created_at ?? 0).getTime(),
        );
      const first = mine[0];
      if (first) {
        results[email] = {
          source: 'own',
          keys: [
            { fingerprint: first.fingerprint, armored: first.armored_public, source: 'own', verified: true },
          ],
        };
        continue;
      }
      const best = preferredKeyringRow(ring.filter((r) => r.email === email));
      if (best) {
        results[email] = {
          source: 'keyring',
          keys: [
            {
              fingerprint: best.fingerprint,
              armored: best.armored,
              source: best.source,
              verified: best.verified,
            },
          ],
        };
      }
    }
    const unknown = wanted.filter((e) => !results[e]);
    const askable = opts.local ? [] : unknown;
    for (const email of unknown) if (!askable.includes(email)) results[email] = { source: null, keys: [] };
    if (!askable.length) return results;
    opts.chargeDirectory(askable.length);
    await Promise.all(
      askable.map(async (email) => {
        let found: Awaited<ReturnType<typeof opts.directory>>;
        try {
          found = await opts.directory(email);
        } catch {
          results[email] = { source: null, keys: [], error: true };
          return;
        }
        if (!found?.keys.length) {
          results[email] = { source: null, keys: [], ...(found?.error ? { error: true } : {}) };
          return;
        }
        const saved: Array<{
          fingerprint: string;
          armored: string;
          source: string;
          verified: boolean;
          last_seen: Date | string;
        }> = [];
        for (const key of found.keys) {
          const row = await this.db
            .insertInto('pgp_public_keys')
            .values({
              user_id: userId,
              email,
              fingerprint: key.fingerprint,
              armored: key.armored,
              source: 'wkd',
            })
            .onConflict((oc) =>
              oc.columns(['user_id', 'email', 'fingerprint']).doUpdateSet({
                armored: key.armored,
                last_seen: sql<Date>`now()`,
                auto_collected: false,
              }),
            )
            .returning(['fingerprint', 'armored', 'source', 'verified', 'last_seen'])
            .executeTakeFirst();
          if (row) saved.push(row);
        }
        const best = preferredKeyringRow(saved);
        results[email] = best
          ? {
              source: 'wkd',
              keys: [
                {
                  fingerprint: best.fingerprint,
                  armored: best.armored,
                  source: 'wkd',
                  verified: best.verified,
                },
              ],
            }
          : { source: null, keys: [] };
      }),
    );
    return results;
  }
}
