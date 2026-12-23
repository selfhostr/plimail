// What the OAuth sign-in routes (routes/oauth.ts) need besides the session: the offered providers, the code
// exchange, writing the linked account, and revoking a Google grant when its account is deleted.
// Behaviour: specs/api/oauth.md.

import type { Database, Logger } from '@plimail/core';
import { decrypt, encrypt, scrubEmails } from '@plimail/core';
import { sql } from 'kysely';
import { BUILTIN_APPS, type BuiltinApps, isShipped, registerRelayState } from './builtin.ts';
import { DeviceFlows } from './device.ts';
import {
  exchangeCode,
  MICROSOFT_MAIL_RE,
  MS_CONSUMERS_TENANT,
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

/** Outlook.com names another server for sending than Microsoft 365 does. */
export const PERSONAL_MICROSOFT_SMTP = 'smtp-mail.outlook.com';

export type LinkResult =
  | { ok: true; accountId: string; email: string; created: boolean }
  | { ok: false; error: 'account_not_found' | 'exists' | 'limit' }
  | { ok: false; error: 'wrong_account'; signedInAs: string; expected: string };

export type OwnedAccount = {
  id: string;
  email_address: string;
  oauth_provider: string | null;
  /** A personal Microsoft account (Outlook.com, Hotmail...), not one of an organization. */
  personalMicrosoft: boolean;
};

export interface OAuthLinkStore {
  /** The account when it is the user's. */
  owned(userId: string, accountId: string): Promise<OwnedAccount | null>;
  /**
   * Stores the tokens of a sign-in, in one transaction serialized per user (so the account cap holds): the
   * account it repairs (`repairId`: same address, and same provider subject when one is recorded), else this
   * user's account with that address and provider (same subject when recorded), else a new account (refused
   * past `maxAccounts`). An address already set up otherwise is refused. The subject is recorded.
   */
  link(userId: string, s: SignedIn, repairId: string | null, maxAccounts: number): Promise<LinkResult>;
  /** Provider, address, recorded subject and refresh token (as stored) of an account. */
  grantOf(accountId: string): Promise<Grant | null>;
  /** The user's Google accounts (ids), for a revocation when the user is deleted. */
  googleAccountsOf(userId: string): Promise<string[]>;
  /**
   * Whether another Google account, any user, may still hold the same grant: one with this subject, or one
   * of this address with no subject recorded. Without a subject (an account the old backend linked), any
   * other Google account at all.
   */
  grantShared(g: Grant): Promise<boolean>;
}

export type Grant = {
  provider: string | null;
  email: string;
  subject: string | null;
  refresh: string | null;
};

type IdentitiesDb = {
  oauth_account_identities: { account_id: string; provider: string; subject: string; updated_at?: Date };
};

export class PgOAuthLinkStore implements OAuthLinkStore {
  private readonly db: Database;
  private readonly key: string;
  constructor(db: Database, encryptionKey: string) {
    this.db = db;
    this.key = encryptionKey;
  }

  async owned(userId: string, accountId: string): Promise<OwnedAccount | null> {
    const row = await this.db
      .withTables<IdentitiesDb>()
      .selectFrom('email_accounts as a')
      .leftJoin('oauth_account_identities as i', 'i.account_id', 'a.id')
      .select(['a.id', 'a.email_address', 'a.oauth_provider', 'a.oauth_tenant_id', 'i.subject'])
      .where('a.id', '=', accountId)
      .where('a.user_id', '=', userId)
      .executeTakeFirst();
    if (!row) return null;
    const { id, email_address, oauth_provider } = row;
    return {
      id,
      email_address,
      oauth_provider,
      personalMicrosoft:
        oauth_provider === 'microsoft' &&
        (row.oauth_tenant_id === 'consumers' ||
          (row.subject
            ? row.subject.startsWith(`${MS_CONSUMERS_TENANT}:`)
            : MICROSOFT_MAIL_RE.test(email_address))),
    };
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
      // One link at a time per user: the address checks and the account cap below see a settled list.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`oauth-account:${userId}`}))`.execute(trx);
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
      const ids = trx.withTables<IdentitiesDb>();
      const recorded = existing
        ? ((
            await ids
              .selectFrom('oauth_account_identities')
              .select('subject')
              .where('account_id', '=', existing.id)
              .executeTakeFirst()
          )?.subject ?? null)
        : null;
      if (repairId) {
        if (!existing || existing.oauth_provider !== s.provider)
          return { ok: false, error: 'account_not_found' };
        if (
          existing.email_address.trim().toLowerCase() !== lower ||
          (recorded !== null && recorded !== s.subject)
        ) {
          return { ok: false, error: 'wrong_account', signedInAs: email, expected: existing.email_address };
        }
      }
      const remember = (accountId: string) =>
        ids
          .insertInto('oauth_account_identities')
          .values({ account_id: accountId, provider: s.provider, subject: s.subject })
          .onConflict((oc) =>
            oc
              .column('account_id')
              .doUpdateSet({ provider: s.provider, subject: s.subject, updated_at: new Date() }),
          )
          .execute();
      if (existing) {
        // A password account (or the other provider) with this address: switching it to XOAUTH2 behind the
        // user's back could break it, and cannot be undone from the settings. Another person at the provider
        // claiming the same address (another subject) does not take the account over either.
        if (existing.oauth_provider !== s.provider) return { ok: false, error: 'exists' };
        if (recorded !== null && recorded !== s.subject) return { ok: false, error: 'exists' };
        await trx.updateTable('email_accounts').set(tokens).where('id', '=', existing.id).execute();
        await remember(existing.id);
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
          smtp_host: s.subject.startsWith(`${MS_CONSUMERS_TENANT}:`)
            ? PERSONAL_MICROSOFT_SMTP
            : servers.smtpHost,
          smtp_port: 587,
          smtp_tls: 'STARTTLS',
          auth_user: email,
          oauth_provider: s.provider,
          ...tokens,
          sort_order: sql<number>`(SELECT COALESCE(MAX(sort_order), -1) + 1 FROM email_accounts WHERE user_id = ${userId})`,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await remember(row.id);
      return { ok: true, accountId: row.id, email, created: true };
    });
  }

  async grantOf(accountId: string): Promise<Grant | null> {
    const row = await this.db
      .withTables<IdentitiesDb>()
      .selectFrom('email_accounts as a')
      .leftJoin('oauth_account_identities as i', 'i.account_id', 'a.id')
      .select(['a.oauth_provider', 'a.email_address', 'a.oauth_refresh_token', 'i.subject'])
      .where('a.id', '=', accountId)
      .executeTakeFirst();
    if (!row) return null;
    return {
      provider: row.oauth_provider,
      email: row.email_address,
      subject: row.subject ?? null,
      refresh: row.oauth_refresh_token,
    };
  }

  async googleAccountsOf(userId: string): Promise<string[]> {
    const rows = await this.db
      .selectFrom('email_accounts')
      .select('id')
      .where('user_id', '=', userId)
      .where('oauth_provider', '=', 'google')
      .execute();
    return rows.map((r) => r.id);
  }

  async grantShared(g: Grant): Promise<boolean> {
    let q = this.db
      .withTables<IdentitiesDb>()
      .selectFrom('email_accounts as a')
      .leftJoin('oauth_account_identities as i', 'i.account_id', 'a.id')
      .select('a.id')
      .where('a.oauth_provider', '=', 'google');
    if (g.subject !== null) {
      const subject = g.subject;
      const lower = g.email.trim().toLowerCase();
      q = q.where((eb) =>
        eb.or([
          eb('i.subject', '=', subject),
          eb.and([eb('i.subject', 'is', null), eb(sql<string>`lower(trim(a.email_address))`, '=', lower)]),
        ]),
      );
    }
    return (await q.limit(1).executeTakeFirst()) !== undefined;
  }
}

export type OAuthSignIn = {
  /** The providers offered now: read at each request, so a change on the admin page applies at once. */
  readonly config: SignInConfig;
  exchange(client: SignInClient, code: string, verifier: string, nonce: string): Promise<SignedIn>;
  /** The sign-in with a code of personal Microsoft accounts; null when this release ships no app for it. */
  readonly device: DeviceFlows | null;
  /** A built-in app: tells the relay where this flow's browser goes back to. False: do not send the browser away. */
  registerState(client: SignInClient, state: string): Promise<boolean>;
  store: OAuthLinkStore;
  /**
   * Called before an account row is deleted. For a Google account, returns what to run once the row is gone:
   * revoke the grant at Google, unless another account (any user) may still hold it (`grantShared`:
   * revoking one token of a grant ends them all). Microsoft has no revocation endpoint for a refresh token:
   * deleting the row drops it.
   */
  prepareRevoke(accountId: string): Promise<(() => Promise<void>) | null>;
  /** The same for every Google account of a user about to be deleted. */
  prepareRevokeUser(userId: string): Promise<(() => Promise<void>) | null>;
};

export function createOAuthSignIn(opts: {
  /** A function: read again at each use (main.ts passes the admin settings' current config). */
  config: SignInConfig | (() => SignInConfig);
  store: OAuthLinkStore;
  encryptionKey: string;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  fetch?: typeof fetch;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  /** The apps of the release; tests pass their own. */
  builtin?: BuiltinApps;
}): OAuthSignIn {
  const { store, log } = opts;
  const config = opts.config;
  const app = (opts.builtin ?? BUILTIN_APPS).microsoft;
  const flows = isShipped(app, 'microsoft')
    ? new DeviceFlows({
        clientId: app.clientId,
        log,
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
        ...(opts.now ? { now: opts.now } : {}),
      })
    : null;
  return {
    get device() {
      // The shadow run never contacts Microsoft.
      return oauthRefreshDisabled(opts.env ?? process.env) ? null : flows;
    },
    get config() {
      return typeof config === 'function' ? config() : config;
    },
    store,
    registerState: (client, state) =>
      registerRelayState({ client, state, log, ...(opts.fetch ? { fetch: opts.fetch } : {}) }),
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
    async prepareRevokeUser(userId) {
      const runs: Array<() => Promise<void>> = [];
      for (const id of await store.googleAccountsOf(userId)) {
        const run = await this.prepareRevoke(id);
        if (run) runs.push(run);
      }
      if (runs.length === 0) return null;
      // One after the other: two accounts of the user on one grant must not both decide it is unshared.
      return async () => {
        for (const run of runs) await run();
      };
    },
    async prepareRevoke(accountId) {
      const grant = await store.grantOf(accountId);
      if (grant?.provider !== 'google') return null;
      const token = decrypt(grant.refresh, opts.encryptionKey, log);
      if (!token) return null;
      return async () => {
        // The shadow run never contacts Google, a revocation included.
        if (oauthRefreshDisabled(opts.env ?? process.env)) return;
        try {
          if (await store.grantShared(grant)) {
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
