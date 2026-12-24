// Access tokens of the OAuth mail accounts (Gmail, Microsoft 365) the old backend connected: the
// TokenProvider the IMAP engine (packages/imap, conn/oauth.ts) and the SMTP side ask before each login.
// Behaviour: specs/api/accounts.md, "OAuth access tokens". Linking a new account (the consent flow) is
// signin.ts and routes/oauth.ts (specs/api/oauth.md); this keeps every linked account's token fresh.
//
// - The stored access token is used while it has more than 5 minutes left; otherwise, or when the
//   caller says the server rejected it (`forceRefresh`), it is refreshed at the provider's token
//   endpoint with the stored refresh token and the instance's OAuth client.
// - The new tokens are written back encrypted (`enc:v1`, @plimail/core), only if the row still holds
//   the refresh token that was used (a sign-in meanwhile wins).
// - One refresh at a time per account: concurrent callers share it. Microsoft rotates the refresh token
//   on every refresh, and two racing refreshes could strand the account.
// - A refresh that cannot succeed by retrying (revoked or expired grant, rejected app) marks the account
//   (`sync_error`, `sync_error_code` = `oauth_reauth` or `oauth_app_config`, the old backend's codes)
//   and is remembered: the token endpoint is not called again for this refresh token. No retry loop.
// - A transient failure (network, 5xx, throttling) returns the stored token while it is still valid,
//   else throws; the endpoint is not called again for this account within 30 seconds.
// The token endpoints are fixed hosts (no URL comes from a user), so the outbound guard of mail/outbound.ts
// is not used; the Microsoft tenant, the only variable part, is checked to be a plain name.

import { createHash } from 'node:crypto';
import type { Database, Logger } from '@plimail/core';
import { decrypt, encrypt, scrubEmails } from '@plimail/core';
import { readBounded } from '../boundedBody.ts';
import { envFlag } from '../config.ts';

/** Same shape as packages/imap's TokenProvider (#130) and packages/smtp's OAuthTokenSource. */
export type TokenProvider = {
  getAccessToken(accountId: string, opts: { forceRefresh: boolean }): Promise<string>;
};

export type OAuthErrorCode = 'oauth_reauth' | 'oauth_app_config';

/** `builtin`: the Google app of the release (oauth/builtin.ts), signed in through the relay. */
export type GoogleClient = { clientId?: string; clientSecret?: string; builtin?: true };
export type MicrosoftClient = { clientId?: string; clientSecret?: string; tenantId: string };
export type OAuthClients = { google: GoogleClient; microsoft: MicrosoftClient };

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const microsoftTokenUrl = (tenant: string) =>
  `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`;
export const MICROSOFT_SCOPE =
  'https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access';

/** Refresh when the token has less than this left. */
export const REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** No second call to the token endpoint for an account within this time after a transient failure. */
export const TRANSIENT_COOLDOWN_MS = 30 * 1000;
export const TOKEN_TIMEOUT_MS = 10 * 1000;
/** The most a token server's answer may hold; a real one is well under 10 KB. */
export const MAX_TOKEN_ANSWER_BYTES = 64 * 1024;
const DEFAULT_LIFETIME_S = 3600;
/** A Microsoft tenant as it may stand in a URL path: a GUID, a domain, `common`, `organizations`... */
export const TENANT_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/;

// ── Shadow run switch ─────────────────────────────────────────────────────────────────────────────

/** The line `apps/api` logs at boot while refreshing is off (bootGuards.ts). */
export const OAUTH_REFRESH_DISABLED_BOOT_LINE =
  'OAUTH_REFRESH_DISABLED: no OAuth token is refreshed and Google or Microsoft is never contacted';

/**
 * Whether token refreshes are switched off (shadow run). Read at every call; same rule as
 * SMTP_DISABLED: any value but empty, `0` or `false` turns it on.
 */
export function oauthRefreshDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return envFlag(env.OAUTH_REFRESH_DISABLED, 'failClosed');
}

// ── OAuth clients (the Settings page, else the environment) ───────────────────────────────────────

/**
 * A value counts as set when it is not blank and not the placeholder the old `.env.example` shipped
 * (a URL on the host `your-domain`): compose files pass unset variables through as empty strings.
 */
export function isOAuthSetting(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '') return false;
  try {
    return new URL(value.trim()).hostname !== 'your-domain';
  } catch {
    return true;
  }
}

const setting = (v: unknown) => (isOAuthSetting(v) ? v.trim() : undefined);

/** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MS_TENANT_ID` (default `common`). */
export function oauthClientsFromEnv(env: Record<string, string | undefined>): OAuthClients {
  return {
    google: { clientId: setting(env.GOOGLE_CLIENT_ID), clientSecret: setting(env.GOOGLE_CLIENT_SECRET) },
    microsoft: {
      clientId: setting(env.MS_CLIENT_ID),
      clientSecret: setting(env.MS_CLIENT_SECRET),
      tenantId: setting(env.MS_TENANT_ID) ?? 'common',
    },
  };
}

export type SavedOAuthClient = { clientId: string; clientSecret?: string; tenantId?: string };
export type SavedOAuthClients = Partial<Record<'google' | 'microsoft', SavedOAuthClient>>;

/**
 * What an admin saved on the Settings page (`integration_config`, the old backend's table): one row per
 * provider, the secret encrypted. A row without a usable client id counts as not saved. A secret that does not
 * decrypt (another ENCRYPTION_KEY) is logged by `decrypt` and left out: that provider then shows as needing it.
 * Throws when the table cannot be read.
 */
export async function readSavedOAuthClients(
  db: Database,
  encryptionKey: string,
  log?: Pick<Logger, 'warn' | 'error'>,
): Promise<SavedOAuthClients> {
  const rows = await db
    .selectFrom('integration_config')
    .select(['provider', 'config'])
    .where('provider', 'in', ['google', 'microsoft'])
    .execute();
  const out: SavedOAuthClients = {};
  for (const row of rows) {
    const c = (row.config ?? {}) as Record<string, unknown>;
    const clientId = setting(c.clientId);
    if (!clientId || (row.provider !== 'google' && row.provider !== 'microsoft')) continue;
    const secret =
      typeof c.clientSecret === 'string' ? setting(decrypt(c.clientSecret, encryptionKey, log)) : undefined;
    const tenantId = setting(c.tenantId);
    out[row.provider] = {
      clientId,
      ...(secret ? { clientSecret: secret } : {}),
      ...(row.provider === 'microsoft' && tenantId ? { tenantId } : {}),
    };
  }
  return out;
}

/**
 * A provider saved in the database is taken whole from there (client id, secret, Microsoft tenant, default
 * `common`): never a saved client id with the environment's secret, which belongs to another client. A
 * provider not saved keeps the environment's values.
 */
export function mergeOAuthClients(env: OAuthClients, saved: SavedOAuthClients): OAuthClients {
  const g = saved.google;
  const m = saved.microsoft;
  return {
    google: g ? { clientId: g.clientId, clientSecret: g.clientSecret } : { ...env.google },
    microsoft: m
      ? { clientId: m.clientId, clientSecret: m.clientSecret, tenantId: m.tenantId ?? 'common' }
      : { ...env.microsoft },
  };
}

/**
 * The clients at start: the database's (Settings > Administration), else the environment's. A database error
 * leaves the environment's values, logged.
 */
export async function loadOAuthClients(
  db: Database,
  env: Record<string, string | undefined>,
  encryptionKey: string,
  log?: Pick<Logger, 'warn' | 'error'>,
): Promise<OAuthClients> {
  const clients = oauthClientsFromEnv(env);
  try {
    return mergeOAuthClients(clients, await readSavedOAuthClients(db, encryptionKey, log));
  } catch (err) {
    log?.warn({ err }, 'OAuth settings saved in the database not read: using the environment only');
    return clients;
  }
}

// ── Storage ───────────────────────────────────────────────────────────────────────────────────────

/** The `email_accounts` columns a refresh reads. Token columns are as stored (encrypted). */
export type OAuthAccountRow = {
  id: string;
  oauth_provider: string | null;
  oauth_access_token: string | null;
  oauth_refresh_token: string | null;
  oauth_token_expiry: Date | null;
  oauth_public_client: boolean;
  oauth_client_id: string | null;
  oauth_tenant_id: string | null;
};

export type OAuthTokenUpdate = {
  accessToken: string;
  /** Encrypted; null keeps the stored one (Google usually sends none). */
  refreshToken: string | null;
  expiry: Date;
  publicClient?: boolean;
  /** Recorded only when the row has none (accounts from before the old backend stored them). */
  clientId?: string;
  tenantId?: string;
};

export interface OAuthTokenStore {
  load(accountId: string): Promise<OAuthAccountRow | null>;
  /** Writes the tokens if the row still holds `usedRefreshToken`; false when it changed meanwhile. */
  save(accountId: string, usedRefreshToken: string | null, update: OAuthTokenUpdate): Promise<boolean>;
  markError(accountId: string, code: OAuthErrorCode, text: string): Promise<void>;
}

export class PgOAuthTokenStore implements OAuthTokenStore {
  private readonly db: Database;
  constructor(db: Database) {
    this.db = db;
  }

  async load(accountId: string): Promise<OAuthAccountRow | null> {
    const row = await this.db
      .selectFrom('email_accounts')
      .select([
        'id',
        'oauth_provider',
        'oauth_access_token',
        'oauth_refresh_token',
        'oauth_token_expiry',
        'oauth_public_client',
        'oauth_client_id',
        'oauth_tenant_id',
      ])
      .where('id', '=', accountId)
      .executeTakeFirst();
    if (!row) return null;
    const expiry = row.oauth_token_expiry;
    return {
      ...row,
      oauth_public_client: row.oauth_public_client === true,
      oauth_token_expiry: expiry == null ? null : new Date(expiry as string | Date),
    };
  }

  async save(accountId: string, usedRefreshToken: string | null, u: OAuthTokenUpdate): Promise<boolean> {
    let q = this.db
      .updateTable('email_accounts')
      .set((eb) => ({
        oauth_access_token: u.accessToken,
        oauth_refresh_token: u.refreshToken ?? eb.ref('oauth_refresh_token'),
        oauth_token_expiry: u.expiry,
        ...(u.publicClient === undefined ? {} : { oauth_public_client: u.publicClient }),
        ...(u.clientId ? { oauth_client_id: eb.fn.coalesce('oauth_client_id', eb.val(u.clientId)) } : {}),
        ...(u.tenantId ? { oauth_tenant_id: eb.fn.coalesce('oauth_tenant_id', eb.val(u.tenantId)) } : {}),
      }))
      .where('id', '=', accountId);
    q =
      usedRefreshToken === null
        ? q.where('oauth_refresh_token', 'is', null)
        : q.where('oauth_refresh_token', '=', usedRefreshToken);
    const res = await q.executeTakeFirst();
    return Number(res.numUpdatedRows) > 0;
  }

  async markError(accountId: string, code: OAuthErrorCode, text: string): Promise<void> {
    await this.db
      .updateTable('email_accounts')
      .set({ sync_error: text, sync_error_code: code })
      .where('id', '=', accountId)
      .execute();
  }
}

// ── Errors ────────────────────────────────────────────────────────────────────────────────────────

/**
 * A failed refresh. The message starts with the provider's OAuth error (`invalid_grant`, `AADSTS70008`
 * in the description...), which the engine's `classifyTokenRefreshError` reads; `accountErrorCode` is
 * set when retrying cannot help (what the scheduled sender reads).
 */
export class TokenRefreshError extends Error {
  readonly accountErrorCode: OAuthErrorCode | undefined;
  constructor(message: string, accountErrorCode?: OAuthErrorCode) {
    super(message);
    this.name = 'TokenRefreshError';
    this.accountErrorCode = accountErrorCode;
  }
}

// Microsoft identity platform codes (learn.microsoft.com/entra/identity-platform/reference-error-codes).
const REAUTH_AADSTS = new Set([
  '50076',
  '50079',
  '50133',
  '50173',
  '65001',
  '70000',
  '70008',
  '70043',
  '700082',
]);
const APP_AADSTS = new Set([
  '50011',
  '50194',
  '70002',
  '500011',
  '700016',
  '7000112',
  '7000215',
  '7000222',
  '7000218',
]);
const REAUTH_ERRORS = new Set([
  'invalid_grant',
  'interaction_required',
  'consent_required',
  'login_required',
]);
const APP_ERRORS = new Set(['invalid_client', 'unauthorized_client']);

type TokenAnswer = {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  error?: unknown;
  error_description?: unknown;
  error_codes?: unknown;
};

/** The account error code of a failed refresh, or null when it may be transient. */
export function classifyRefreshAnswer(answer: TokenAnswer): OAuthErrorCode | null {
  const description = typeof answer.error_description === 'string' ? answer.error_description : '';
  const codes = Array.isArray(answer.error_codes) ? answer.error_codes : [];
  const aadsts = /AADSTS(\d+)/.exec(description)?.[1] ?? (codes.length ? String(codes[0]) : '');
  if (aadsts && REAUTH_AADSTS.has(aadsts)) return 'oauth_reauth';
  if (aadsts && APP_AADSTS.has(aadsts)) return 'oauth_app_config';
  const error = typeof answer.error === 'string' ? answer.error.toLowerCase() : '';
  if (APP_ERRORS.has(error)) return 'oauth_app_config';
  if (REAUTH_ERRORS.has(error)) return 'oauth_reauth';
  return null;
}

const answerText = (a: TokenAnswer, status: number) => {
  const error = typeof a.error === 'string' ? a.error : `HTTP ${status}`;
  const description = typeof a.error_description === 'string' ? a.error_description : '';
  return description ? `${error}: ${description}` : error;
};

// ── The provider ──────────────────────────────────────────────────────────────────────────────────

export type TokenProviderDeps = {
  store: OAuthTokenStore;
  clients: OAuthClients;
  encryptionKey: string;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** Injected in tests; never the network there. */
  fetch?: typeof fetch;
  /** Where OAUTH_REFRESH_DISABLED is read, at every call (default `process.env`). */
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Called once per terminal failure, after the account was marked (e.g. to push `account_error`). */
  onTerminal?: (accountId: string, code: OAuthErrorCode, text: string) => void;
};

type Remembered = {
  refreshToken: string | null;
  error: TokenRefreshError;
  at: number;
  /** `oauth_app_config` only: the app in use when it was refused (`appInUse`). */
  app?: string;
};

/**
 * How long a refusal of the app itself (an expired secret, a disabled app) is remembered: an administrator may repair
 * it at the provider without saving anything here.
 */
const APP_REFUSAL_MS = 15 * 60_000;

type Refreshed = {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
  publicClient?: boolean;
  /** Microsoft: the client and tenant the refresh went through. */
  clientId?: string;
  tenantId?: string;
};

export function createTokenProvider(deps: TokenProviderDeps): TokenProvider {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const terminal = new Map<string, Remembered>();
  const transient = new Map<string, Remembered>();
  /** When this process last got a new token per account. */
  const refreshedAt = new Map<string, number>();
  const queue = new Map<string, Promise<unknown>>();
  const key = deps.encryptionKey;

  /** Tells one configured app, tenant and secret from another; the secret itself is not kept. */
  const appInUse = (provider: 'google' | 'microsoft') =>
    createHash('sha256').update(JSON.stringify(deps.clients[provider])).digest('hex');

  /** Whether a remembered refusal still holds: a new refresh token, or a repaired app, is worth asking again. */
  const stillRefused = (
    known: Remembered,
    row: OAuthAccountRow,
    provider: 'google' | 'microsoft',
    t: number,
  ) =>
    known.refreshToken === row.oauth_refresh_token &&
    (known.app === undefined || (known.app === appInUse(provider) && t - known.at < APP_REFUSAL_MS));

  async function post(
    url: string,
    form: Record<string, string>,
  ): Promise<{ status: number; body: TokenAnswer }> {
    const res = await doFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
      redirect: 'error',
    });
    let body: TokenAnswer = {};
    try {
      body = JSON.parse((await readBounded(res, MAX_TOKEN_ANSWER_BYTES)).toString('utf8')) as TokenAnswer;
    } catch {
      // an HTML error page or an answer over the cap: no usable body, so the status decides
    }
    return { status: res.status, body: body && typeof body === 'object' ? body : {} };
  }

  const fail = (a: TokenAnswer, status: number): never => {
    throw new TokenRefreshError(answerText(a, status), classifyRefreshAnswer(a) ?? undefined);
  };

  const parse = (status: number, a: TokenAnswer): Refreshed => {
    if (status < 200 || status >= 300 || typeof a.access_token !== 'string' || !a.access_token)
      fail(a, status);
    const expiresIn = Number(a.expires_in);
    return {
      accessToken: a.access_token as string,
      ...(typeof a.refresh_token === 'string' && a.refresh_token ? { refreshToken: a.refresh_token } : {}),
      expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : DEFAULT_LIFETIME_S,
    };
  };

  async function refreshGoogle(refreshToken: string): Promise<Refreshed> {
    const { clientId, clientSecret } = deps.clients.google;
    if (!clientId || !clientSecret) {
      throw new TokenRefreshError(
        'invalid_client: Google OAuth is not configured on this server (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET)',
        'oauth_app_config',
      );
    }
    const r = await post(GOOGLE_TOKEN_URL, {
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });
    return parse(r.status, r.body);
  }

  async function refreshMicrosoft(row: OAuthAccountRow, refreshToken: string): Promise<Refreshed> {
    const config = deps.clients.microsoft;
    // A refresh token is bound to the client that obtained it: the account's own, else the configured one.
    const clientId = row.oauth_client_id || config.clientId;
    const tenantId = row.oauth_tenant_id || config.tenantId;
    if (!clientId) {
      throw new TokenRefreshError(
        'invalid_client: Microsoft OAuth is not configured on this server (MS_CLIENT_ID)',
        'oauth_app_config',
      );
    }
    if (!TENANT_RE.test(tenantId)) {
      throw new TokenRefreshError(
        `invalid_client: unusable Microsoft tenant "${tenantId}"`,
        'oauth_app_config',
      );
    }
    // The configured secret belongs to the configured app only, and a public (device-code) client never sends one.
    const secret = clientId === config.clientId ? config.clientSecret : undefined;
    const form = (withSecret: boolean) => ({
      client_id: clientId,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
      scope: MICROSOFT_SCOPE,
      ...(withSecret && secret ? { client_secret: secret } : {}),
    });
    const sendSecret = Boolean(secret) && !row.oauth_public_client;
    let r = await post(microsoftTokenUrl(tenantId), form(sendSecret));
    let becamePublic = false;
    // AADSTS90023: "public clients can't send a client secret". An account from before the flag was
    // recorded: once more without the secret, and remember it.
    if (
      (r.status < 200 || r.status >= 300) &&
      sendSecret &&
      /AADSTS90023/.test(answerText(r.body, r.status))
    ) {
      r = await post(microsoftTokenUrl(tenantId), form(false));
      becamePublic = r.status >= 200 && r.status < 300;
    }
    const parsed = parse(r.status, r.body);
    return { ...parsed, clientId, tenantId, ...(becamePublic ? { publicClient: true } : {}) };
  }

  async function refresh(accountId: string, forceRefresh: boolean): Promise<string> {
    const row = await deps.store.load(accountId);
    if (!row) throw new Error('OAuth account not found');
    const provider = row.oauth_provider;
    if (provider !== 'google' && provider !== 'microsoft') throw new Error('Not an OAuth account');
    const stored = decrypt(row.oauth_access_token, key, deps.log) || null;
    const expiry = row.oauth_token_expiry?.getTime() ?? null;
    const t = now();
    // No recorded expiry: the old backend never refreshed such a token; the server's rejection will tell.
    const usable = stored !== null && (expiry === null || expiry - t >= REFRESH_MARGIN_MS);
    if (!forceRefresh && usable) return stored;
    const stillValid = stored !== null && (expiry === null || expiry > t);

    // Shadow run: never contact the provider, never mark the account. The stored token while it lasts
    // (a forced call means the server just rejected it: handing it back would only fail again).
    if (oauthRefreshDisabled(deps.env ?? process.env)) {
      if (!forceRefresh && stillValid) return stored;
      throw new TokenRefreshError(
        'token refresh disabled (OAUTH_REFRESH_DISABLED): the stored token has expired',
      );
    }

    const known = terminal.get(accountId);
    if (known && stillRefused(known, row, provider, t)) throw known.error;
    const recent = transient.get(accountId);
    if (recent && recent.refreshToken === row.oauth_refresh_token && t - recent.at < TRANSIENT_COOLDOWN_MS) {
      if (!forceRefresh && stillValid) return stored;
      throw recent.error;
    }

    // Read before the request: a save in the meantime must not be mistaken for the refused app.
    const app = appInUse(provider);
    try {
      const refreshToken = decrypt(row.oauth_refresh_token, key, deps.log);
      if (!refreshToken) {
        throw new TokenRefreshError(
          'invalid_grant: the stored OAuth refresh token is missing or unreadable, sign in to this account again',
          'oauth_reauth',
        );
      }
      const got =
        provider === 'google' ? await refreshGoogle(refreshToken) : await refreshMicrosoft(row, refreshToken);
      const saved = await deps.store.save(accountId, row.oauth_refresh_token, {
        accessToken: encrypt(got.accessToken, key) as string,
        refreshToken: got.refreshToken ? (encrypt(got.refreshToken, key) as string) : null,
        expiry: new Date(now() + got.expiresIn * 1000),
        ...(got.publicClient ? { publicClient: true } : {}),
        ...(got.clientId ? { clientId: got.clientId } : {}),
        ...(got.tenantId ? { tenantId: got.tenantId } : {}),
      });
      if (!saved)
        deps.log.warn(
          { accountId },
          'OAuth token refreshed but not saved: the account was signed in again meanwhile',
        );
      terminal.delete(accountId);
      transient.delete(accountId);
      refreshedAt.set(accountId, now());
      deps.log.info({ accountId, provider }, 'OAuth access token refreshed');
      return got.accessToken;
    } catch (err) {
      const e =
        err instanceof TokenRefreshError
          ? err
          : new TokenRefreshError(`token endpoint unreachable: ${(err as Error)?.message ?? err}`);
      if (e.accountErrorCode) {
        terminal.set(accountId, {
          refreshToken: row.oauth_refresh_token,
          error: e,
          at: t,
          ...(e.accountErrorCode === 'oauth_app_config' ? { app } : {}),
        });
        deps.log.error(
          { accountId, provider, code: e.accountErrorCode, err: scrubEmails(e.message) },
          'OAuth token refresh failed for good',
        );
        await deps.store
          .markError(accountId, e.accountErrorCode, e.message)
          .catch((dbErr) => deps.log.error({ accountId, err: dbErr }, 'OAuth account error not recorded'));
        deps.onTerminal?.(accountId, e.accountErrorCode, e.message);
        throw e;
      }
      transient.set(accountId, { refreshToken: row.oauth_refresh_token, error: e, at: t });
      if (!forceRefresh && stillValid) {
        deps.log.warn(
          { accountId, provider, err: scrubEmails(e.message) },
          'OAuth token refresh failed, using the stored token',
        );
        return stored;
      }
      deps.log.warn({ accountId, provider, err: scrubEmails(e.message) }, 'OAuth token refresh failed');
      throw e;
    }
  }

  return {
    getAccessToken(accountId, opts) {
      // One call at a time per account: a caller that waited behind a refresh reads the new token
      // from the row. A forced call that waited behind a refresh which ended after it asked takes
      // that brand-new token instead of refreshing again.
      const asked = now();
      const run = async () => {
        const force = opts.forceRefresh && (refreshedAt.get(accountId) ?? -1) < asked;
        return refresh(accountId, force);
      };
      const prev = queue.get(accountId) ?? Promise.resolve();
      const p = prev.then(run, run);
      const tail = p.catch(() => {});
      queue.set(accountId, tail);
      void tail.then(() => {
        if (queue.get(accountId) === tail) queue.delete(accountId);
      });
      return p;
    },
  };
}

/** Everything main.ts needs: the clients from the Settings page, else the environment, on Postgres. */
export async function createOAuthTokens(opts: {
  db: Database;
  env: Record<string, string | undefined>;
  encryptionKey: string;
  log: Logger;
  onTerminal?: TokenProviderDeps['onTerminal'];
  /** Already loaded (main.ts shares them with the sign-in routes); else read here. */
  clients?: OAuthClients;
}): Promise<TokenProvider> {
  const clients = opts.clients ?? (await loadOAuthClients(opts.db, opts.env, opts.encryptionKey, opts.log));
  return createTokenProvider({
    store: new PgOAuthTokenStore(opts.db),
    clients,
    encryptionKey: opts.encryptionKey,
    log: opts.log,
    ...(opts.onTerminal ? { onTerminal: opts.onTerminal } : {}),
  });
}
