// Personal API tokens (specs/api/api-tokens.md): `plm_` and 32 random bytes in base64url, shown once when it is
// made; only its SHA-256 is stored, in the old backend's `api_tokens` table. A token is accepted while it is not
// expired, the instance switch `api_tokens_enabled` is on, and the server's sign-in policy still allows what
// confirmed it. Neither a token nor its hash goes into a log line or an error message.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { API_TOKEN_MAX, API_TOKEN_SCOPES, type ApiToken, type ApiTokenScope } from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { z } from 'zod';
import { background } from '../background.ts';
import { mfaRequiredOf } from './mfaPolicy.ts';
import { sessionEpochSql } from './sessionEpoch.ts';
import { readSettings } from './settings.ts';

export const API_TOKEN_PREFIX = 'plm_';
/** `plm_` + 43 base64url characters (32 bytes). Anything else is not looked up. */
const TOKEN_RE = /^plm_[A-Za-z0-9_-]{43}$/;

/** `last_used_at` and `last_used_ip` are written at most this often per token (and when the address changes). */
export const API_TOKEN_TOUCH_MS = 60 * 1000;

export type Scope = z.infer<typeof ApiTokenScope>;

/** What `confirmed_with` may hold (the table's CHECK); `oidc` is never written by this version. */
export type ConfirmedWith = 'password' | 'totp' | 'oidc';

export const hashApiToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export function newApiToken(): string {
  return `${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

/** True when the header is `Bearer plm_...`, well formed or not: an API token attempt. */
export function isApiTokenHeader(header: string | null | undefined): boolean {
  return !!header && /^\s*Bearer[ ]+plm_/i.test(header);
}

/** Known scopes in canonical order; a scope this version does not know (an old backend's row) is dropped. */
export function knownScopes(value: unknown): Scope[] {
  const list = Array.isArray(value) ? value : [];
  return API_TOKEN_SCOPES.filter((s) => list.includes(s));
}

const POLICY_KEYS = ['api_tokens_enabled', 'mfa_enforcement', 'internal_auth_disabled'] as const;
type Policy = Partial<Record<(typeof POLICY_KEYS)[number], string>>;

export const readTokenPolicy = (db: Database): Promise<Policy> => readSettings(db, POLICY_KEYS);

/** The instance switch: off unless an admin turned it on (`system_settings.api_tokens_enabled`). */
export const tokensEnabled = (policy: Policy): boolean => policy.api_tokens_enabled === 'true';

/**
 * Whether a token confirmed this way may be used under the server's sign-in policy: with password sign-in off
 * only single sign-on vouches for anyone, and with two-factor required a password alone no longer does. Checked
 * at each use, so a stricter policy stops the tokens it no longer allows at once.
 */
export async function confirmationAllowed(
  db: Database,
  userId: string,
  policy: Policy,
  confirmedWith: string,
): Promise<boolean> {
  if (policy.internal_auth_disabled === 'true' && confirmedWith !== 'oidc') return false;
  if (confirmedWith === 'password' && (await mfaRequiredOf(db, userId, policy))) return false;
  return true;
}

/** The token of an authenticated request, as the routes see it on `session.apiToken`. */
export type ApiTokenAuth = {
  id: string;
  userId: string;
  username: string;
  name: string;
  scopes: Scope[];
  createdAt: Date;
  expiresAt: Date;
  /** The user's session epoch now: the synthetic session passes `requireAuth` with it. */
  epoch: number;
};

/**
 * The token a request carries, or null: malformed, unknown, expired, tokens turned off, or confirmed in a way
 * the sign-in policy no longer allows. Records the use (time and address) at most once a minute, after the
 * answer.
 */
export async function verifyApiToken(
  db: Database,
  token: string,
  opts: { now: number; ip?: string | null },
): Promise<ApiTokenAuth | null> {
  if (!TOKEN_RE.test(token)) return null;
  const hash = hashApiToken(token);
  const row = await db
    .selectFrom('api_tokens')
    .innerJoin('users', 'users.id', 'api_tokens.user_id')
    .select([
      'api_tokens.id',
      'api_tokens.user_id',
      'api_tokens.name',
      'api_tokens.token_hash',
      'api_tokens.scopes',
      'api_tokens.created_at',
      'api_tokens.expires_at',
      'api_tokens.last_used_at',
      'api_tokens.last_used_ip',
      'api_tokens.confirmed_with',
      'users.username',
      sessionEpochSql.as('epoch'),
    ])
    .where('api_tokens.token_hash', '=', hash)
    .executeTakeFirst();
  // The index found the row by its hash; the comparison of the two hashes is still made in constant time.
  if (!row || !sameHash(row.token_hash, hash)) return null;
  if (new Date(row.expires_at).getTime() <= opts.now) return null;
  const policy = await readTokenPolicy(db);
  if (!tokensEnabled(policy)) return null;
  if (!(await confirmationAllowed(db, row.user_id, policy, row.confirmed_with))) return null;

  const ip = opts.ip ? opts.ip.slice(0, 45) : null;
  const stale = !row.last_used_at || opts.now - new Date(row.last_used_at).getTime() >= API_TOKEN_TOUCH_MS;
  if (stale || (ip && ip !== row.last_used_ip)) {
    void background(
      db
        .updateTable('api_tokens')
        .set({ last_used_at: new Date(opts.now), ...(ip ? { last_used_ip: ip } : {}) })
        .where('id', '=', row.id)
        .execute()
        .catch(() => {}),
    );
  }
  return {
    id: row.id,
    userId: row.user_id,
    username: row.username,
    name: row.name,
    scopes: knownScopes(row.scopes),
    createdAt: new Date(row.created_at),
    expiresAt: new Date(row.expires_at),
    epoch: Number(row.epoch),
  };
}

function sameHash(stored: string, computed: string): boolean {
  const a = Buffer.from(stored, 'utf8');
  const b = Buffer.from(computed, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

type Row = {
  id: string;
  name: string;
  scopes: unknown;
  created_at: Date | string;
  expires_at: Date | string;
  last_used_at: Date | string | null;
  last_used_ip: string | null;
};

const iso = (d: Date | string) => new Date(d).toISOString();

export function publicToken(row: Row, now: number): z.infer<typeof ApiToken> {
  return {
    id: row.id,
    name: row.name,
    scopes: knownScopes(row.scopes),
    createdAt: iso(row.created_at),
    expiresAt: iso(row.expires_at),
    lastUsedAt: row.last_used_at ? iso(row.last_used_at) : null,
    lastUsedIp: row.last_used_ip,
    expired: new Date(row.expires_at).getTime() <= now,
  };
}

const COLUMNS = ['id', 'name', 'scopes', 'created_at', 'expires_at', 'last_used_at', 'last_used_ip'] as const;

/** Newest first. Expired tokens stay listed until they are revoked, and count towards the limit. */
export async function listApiTokens(db: Database, userId: string, now: number) {
  const rows = await db
    .selectFrom('api_tokens')
    .select([...COLUMNS])
    .where('user_id', '=', userId)
    .orderBy('created_at', 'desc')
    .orderBy('id')
    .execute();
  return rows.map((r) => publicToken(r, now));
}

export async function countApiTokens(db: Database, userId: string): Promise<number> {
  const row = await db
    .selectFrom('api_tokens')
    .select(sql<number>`COUNT(*)::int`.as('n'))
    .where('user_id', '=', userId)
    .executeTakeFirst();
  return Number(row?.n ?? 0);
}

/** The sign-in fields a confirmation was checked against: a change to any of them voids it. */
export type SignInState = {
  password_hash: string | null;
  totp_enabled: boolean;
  totp_secret: string | null;
};

export type CreateResult =
  | { created: { token: string; apiToken: z.infer<typeof ApiToken> } }
  | { refused: 'limit' | 'sign_in_changed' };

/**
 * Stores a new token and returns it, shown once. Under the user row's lock (which a password reset, a change of
 * two-factor and an admin's revocation take first): the row must still hold what the confirmation was checked
 * against, the user must have fewer than API_TOKEN_MAX tokens, and the sign-in policy must still allow the
 * confirmation. Two creations at once cannot both pass the limit.
 */
export async function createApiToken(
  db: Database,
  input: {
    userId: string;
    confirmed: SignInState;
    /** The session epoch of the request: moved meanwhile, its sign-in was ended and its token with it. */
    epoch: number;
    confirmedWith: ConfirmedWith;
    name: string;
    scopes: Scope[];
    expiresAt: Date;
    now: number;
  },
): Promise<CreateResult> {
  const token = newApiToken();
  return db.transaction().execute(async (trx): Promise<CreateResult> => {
    const current = await trx
      .selectFrom('users')
      .select(['password_hash', 'totp_enabled', 'totp_secret'])
      .where('id', '=', input.userId)
      .forUpdate()
      .executeTakeFirst();
    const same =
      current &&
      current.password_hash === input.confirmed.password_hash &&
      current.totp_enabled === input.confirmed.totp_enabled &&
      current.totp_secret === input.confirmed.totp_secret;
    if (!same) return { refused: 'sign_in_changed' };
    // A statement of its own, after the wait for the lock: it sees a revocation committed meanwhile.
    const { epoch } = await trx
      .selectFrom('users')
      .select(sessionEpochSql.as('epoch'))
      .where('id', '=', input.userId)
      .executeTakeFirstOrThrow();
    if (Number(epoch) !== input.epoch) return { refused: 'sign_in_changed' };
    if ((await countApiTokens(trx, input.userId)) >= API_TOKEN_MAX) return { refused: 'limit' };
    const policy = await readTokenPolicy(trx);
    if (
      !tokensEnabled(policy) ||
      !(await confirmationAllowed(trx, input.userId, policy, input.confirmedWith))
    ) {
      return { refused: 'sign_in_changed' };
    }
    const row = await trx
      .insertInto('api_tokens')
      .values({
        user_id: input.userId,
        name: input.name,
        token_hash: hashApiToken(token),
        scopes: sql`${JSON.stringify(input.scopes)}::jsonb`,
        created_at: new Date(input.now),
        expires_at: input.expiresAt,
        confirmed_with: input.confirmedWith,
      })
      .returning([...COLUMNS])
      .executeTakeFirstOrThrow();
    return { created: { token, apiToken: publicToken(row, input.now) } };
  });
}

/** The revoked token's name, or null when the user has no such token. */
export async function revokeApiToken(db: Database, userId: string, id: string): Promise<string | null> {
  const row = await db
    .deleteFrom('api_tokens')
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .returning('name')
    .executeTakeFirst();
  return row ? row.name : null;
}
