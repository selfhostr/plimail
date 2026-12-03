// What the OAuth sign-in routes (routes/oauth.ts) need besides the session: the offered providers, the code
// exchange, writing the linked account, and revoking a Google grant when its account is deleted.
// Behaviour: specs/api/oauth.md.

import type { Database, Logger } from '@plimail/core';
import { decrypt, encrypt, scrubEmails } from '@plimail/core';
import { sql } from 'kysely';
import {
  exchangeCode,
  type Provider,
  revokeGoogleToken,
  type SignedIn,
  type SignInClient,
  type SignInConfig,
} from './signin.ts';
import { oauthRefreshDisabled } from './tokens.ts';

/** The servers an OAuth account connects to: the providers' own, fixed. */
export const PROVIDER_SERVERS: Record<
  Provider,
  { imapHost: string; smtpHost: string; colors: readonly string[] }
> = {
  google: {
    imapHost: 'imap.gmail.com',
    smtpHost: 'smtp.gmail.com',
    colors: ['#ea4335', '#fbbc04', '#34a853', '#4285f4'],
  },
  microsoft: {
    imapHost: 'outlook.office365.com',
    smtpHost: 'smtp.office365.com',
    colors: ['#0078d4', '#106ebe', '#005a9e', '#004578'],
  },
};

export type LinkResult =
  | { ok: true; accountId: string; email: string; created: boolean }
  | { ok: false; error: 'account_not_found' | 'exists' | 'limit' }
  | { ok: false; error: 'wrong_account'; signedInAs: string; expected: string };

export type OwnedAccount = { id: string; email_address: string; oauth_provider: string | null };

export interface OAuthLinkStore {
  /** The account when it is the user's. */
  owned(userId: string, accountId: string): Promise<OwnedAccount | null>;
  /**
   * Stores the tokens of a sign-in, in one transaction serialized per user and address: the account it
   * repairs (`repairId`, same address only), else this user's account with that address and provider,
   * else a new account (refused past `maxAccounts`). An address already set up otherwise is refused.
   */
  link(userId: string, s: SignedIn, repairId: string | null, maxAccounts: number): Promise<LinkResult>;
  /** Provider, address and refresh token (as stored) of an account. */
  grantOf(
    accountId: string,
  ): Promise<{ provider: string | null; email: string; refresh: string | null } | null>;
  /** Accounts, any user, still signed in with this provider and address. */
  countGrants(provider: Provider, email: string): Promise<number>;
}

export class PgOAuthLinkStore implements OAuthLinkStore {
  private readonly db: Database;
  private readonly key: string;
  constructor(db: Database, encryptionKey: string) {
    this.db = db;
    this.key = encryptionKey;
  }

  async owned(userId: string, accountId: string): Promise<OwnedAccount | null> {
    const row = await this.db
      .selectFrom('email_accounts')
      .select(['id', 'email_address', 'oauth_provider'])
      .where('id', '=', accountId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return row ?? null;
  }

  async link(userId: string, s: SignedIn, repairId: string | null, maxAccounts: number): Promise<LinkResult> {
    const email = s.email.trim();
    const lower = email.toLowerCase();
    const seal = (v: string) => encrypt(v, this.key) as string;
    const expiry = new Date(Date.now() + s.expiresIn * 1000);
    const tokens = {
      oauth_access_token: seal(s.accessToken),
      oauth_refresh_token: seal(s.refreshToken),
      oauth_token_expiry: expiry,
      oauth_public_client: s.publicClient,
      oauth_client_id: s.clientId,
      oauth_tenant_id: s.tenantId,
      sync_error: null,
      sync_error_code: null,
    };
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`oauth-account:${userId}:${lower}`}))`.execute(trx);
      const existing = repairId
        ? await trx
            .selectFrom('email_accounts')
            .select(['id', 'email_address', 'oauth_provider'])
            .where('id', '=', repairId)
            .where('user_id', '=', userId)
            .executeTakeFirst()
        : await trx
            .selectFrom('email_accounts')
            .select(['id', 'email_address', 'oauth_provider'])
            .where('user_id', '=', userId)
            .where(sql<string>`lower(trim(email_address))`, '=', lower)
            .orderBy('created_at')
            .executeTakeFirst();
      if (repairId) {
        if (!existing || existing.oauth_provider !== s.provider)
          return { ok: false, error: 'account_not_found' };
        if (existing.email_address.trim().toLowerCase() !== lower) {
          return { ok: false, error: 'wrong_account', signedInAs: email, expected: existing.email_address };
        }
      }
      if (existing) {
        // A password account (or the other provider) with this address: switching it to XOAUTH2 behind the
        // user's back could break it, and cannot be undone from the settings.
        if (existing.oauth_provider !== s.provider) return { ok: false, error: 'exists' };
        await trx.updateTable('email_accounts').set(tokens).where('id', '=', existing.id).execute();
        return { ok: true, accountId: existing.id, email: existing.email_address, created: false };
      }
      const count = await trx
        .selectFrom('email_accounts')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('user_id', '=', userId)
        .executeTakeFirstOrThrow();
      if (Number(count.n) >= maxAccounts) return { ok: false, error: 'limit' };
      const servers = PROVIDER_SERVERS[s.provider];
      const color = servers.colors[Math.floor(Math.random() * servers.colors.length)] as string;
      const row = await trx
        .insertInto('email_accounts')
        .values({
          user_id: userId,
          name: s.name || email,
          email_address: email,
          color,
          protocol: 'imap',
          imap_host: servers.imapHost,
          imap_port: 993,
          imap_tls: true,
          smtp_host: servers.smtpHost,
          smtp_port: 587,
          smtp_tls: 'STARTTLS',
          auth_user: email,
          oauth_provider: s.provider,
          ...tokens,
          sort_order: sql<number>`(SELECT COALESCE(MAX(sort_order), -1) + 1 FROM email_accounts WHERE user_id = ${userId})`,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { ok: true, accountId: row.id, email, created: true };
    });
  }

  async grantOf(accountId: string) {
    const row = await this.db
      .selectFrom('email_accounts')
      .select(['oauth_provider', 'email_address', 'oauth_refresh_token'])
      .where('id', '=', accountId)
      .executeTakeFirst();
    if (!row) return null;
    return { provider: row.oauth_provider, email: row.email_address, refresh: row.oauth_refresh_token };
  }

  async countGrants(provider: Provider, email: string): Promise<number> {
    const r = await this.db
      .selectFrom('email_accounts')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('oauth_provider', '=', provider)
      .where(sql<string>`lower(trim(email_address))`, '=', email.trim().toLowerCase())
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }
}

export type OAuthSignIn = {
  config: SignInConfig;
  exchange(client: SignInClient, code: string, verifier: string, nonce: string): Promise<SignedIn>;
  store: OAuthLinkStore;
  /**
   * Called before an account row is deleted. For a Google account, returns what to run once the row is gone:
   * revoke the grant at Google, unless another account (any user) still signs in with the same Google
   * address (revoking one token of a grant ends them all). Microsoft has no revocation endpoint for a
   * refresh token: deleting the row drops it.
   */
  prepareRevoke(accountId: string): Promise<(() => Promise<void>) | null>;
};

export function createOAuthSignIn(opts: {
  config: SignInConfig;
  store: OAuthLinkStore;
  encryptionKey: string;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  fetch?: typeof fetch;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
}): OAuthSignIn {
  const { store, log } = opts;
  return {
    config: opts.config,
    store,
    exchange: (client, code, verifier, nonce) =>
      exchangeCode({
        client,
        code,
        verifier,
        nonce,
        log,
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
        ...(opts.now ? { now: opts.now } : {}),
      }),
    async prepareRevoke(accountId) {
      const grant = await store.grantOf(accountId);
      if (grant?.provider !== 'google') return null;
      const token = decrypt(grant.refresh, opts.encryptionKey, log);
      if (!token) return null;
      return async () => {
        // The shadow run never contacts Google, a revocation included.
        if (oauthRefreshDisabled(opts.env ?? process.env)) return;
        try {
          if ((await store.countGrants('google', grant.email)) > 0) {
            log.info({ accountId }, 'Google grant kept: another account still uses it');
            return;
          }
          const status = await revokeGoogleToken(token, opts.fetch ?? fetch);
          if (status >= 200 && status < 300) log.info({ accountId }, 'Google grant revoked');
          else log.warn({ accountId, status }, 'Google grant not revoked');
        } catch (err) {
          log.warn(
            { accountId, err: scrubEmails(String((err as Error)?.message ?? err)) },
            'Google revoke failed',
          );
        }
      };
    },
  };
}
