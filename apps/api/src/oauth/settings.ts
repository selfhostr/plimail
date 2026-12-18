// The Google and Microsoft OAuth clients as an admin sets them in Réglages > Administration (specs/api/oauth.md,
// "Configuration"): one `integration_config` row per provider, the secret encrypted. They win over the
// environment, provider by provider; the environment stays the fallback.
//
// This object owns the clients the process uses. `clients` is one object for the life of the process: the token
// provider reads it at each refresh and the sign-in reads `signIn()` at each request, so `reload()` after a save
// changes both at once, without a restart.

import type { Database, Logger } from '@plimail/core';
import { encrypt } from '@plimail/core';
import { sql } from 'kysely';
import { BUILTIN_APPS, type BuiltinApps, isShipped, relayUrlFromEnv } from './builtin.ts';
import {
  GOOGLE_SCOPE,
  MICROSOFT_SIGNIN_SCOPE,
  type Provider,
  type SignInConfig,
  signInConfig,
  signInOrigin,
} from './signin.ts';
import {
  isOAuthSetting,
  mergeOAuthClients,
  type OAuthClients,
  oauthClientsFromEnv,
  readSavedOAuthClients,
  type SavedOAuthClients,
  TENANT_RE,
} from './tokens.ts';

export type OAuthClientSource = 'settings' | 'environment' | 'builtin' | 'none';

export type OAuthClientView = {
  clientId: string | null;
  secretSet: boolean;
  source: OAuthClientSource;
  configured: boolean;
  redirectUri: string | null;
  scopes: string[];
};

export type OAuthSettingsView = {
  google: OAuthClientView;
  microsoft: OAuthClientView & { tenantId: string };
};

export type OAuthSettingsInput = {
  clientId: string;
  /** A string replaces the stored secret, undefined keeps it, null removes it. */
  clientSecret?: string | null | undefined;
  tenantId?: string | undefined;
};

export type OAuthSaveRefusal = { error: string; code: 'client_id' | 'secret_required' | 'tenant' };

export type OAuthSettings = {
  /** The clients in use, updated in place. */
  readonly clients: OAuthClients;
  /** The sign-ins offered now. */
  signIn(): SignInConfig;
  /** At start: the saved clients over the environment; a database error leaves the environment, logged. */
  load(): Promise<void>;
  view(): OAuthSettingsView;
  save(provider: Provider, input: OAuthSettingsInput): Promise<OAuthSaveRefusal | OAuthSettingsView>;
  remove(provider: Provider): Promise<OAuthSettingsView>;
};

/** Printable ASCII, no space: what Google and Microsoft client ids are made of. */
const CLIENT_ID_RE = /^[\x21-\x7e]{1,512}$/;

const SCOPES: Record<Provider, string[]> = {
  google: GOOGLE_SCOPE.split(' '),
  microsoft: MICROSOFT_SIGNIN_SCOPE.split(' '),
};

export function createOAuthSettings(opts: {
  db: Database;
  env: Record<string, string | undefined>;
  encryptionKey: string;
  appUrl: string | null | undefined;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** The apps of the release; tests pass their own. */
  builtin?: BuiltinApps;
}): OAuthSettings {
  const { db, encryptionKey: key, log } = opts;
  const fromEnv = oauthClientsFromEnv(opts.env);
  const relayUrl = relayUrlFromEnv(opts.env.OAUTH_RELAY_URL);
  const builtin = opts.builtin ?? BUILTIN_APPS;
  // A provider with no client of its own (saved or in the environment, even half set) uses the built-in app,
  // when the release ships one and a relay is set. The refresh uses the same client as the sign-in.
  const withBuiltin = (c: OAuthClients): OAuthClients => {
    if (!relayUrl) return c;
    const g = builtin.google;
    const m = builtin.microsoft;
    return {
      google:
        !c.google.clientId && isShipped(g, 'google')
          ? {
              clientId: g.clientId,
              ...(g.clientSecret ? { clientSecret: g.clientSecret } : {}),
              builtin: true,
            }
          : c.google,
      microsoft:
        !c.microsoft.clientId && isShipped(m, 'microsoft')
          ? { clientId: m.clientId, tenantId: 'common', builtin: true }
          : c.microsoft,
    };
  };
  const clients: OAuthClients = withBuiltin(mergeOAuthClients(fromEnv, {}));
  let saved: SavedOAuthClients = {};
  let offered: SignInConfig = signInConfig(clients, opts.appUrl, relayUrl);
  // Saves one at a time: each reads the row it may keep the secret of, then the clients again.
  let chain: Promise<unknown> = Promise.resolve();

  function apply(next: SavedOAuthClients) {
    saved = next;
    const merged = withBuiltin(mergeOAuthClients(fromEnv, next));
    clients.google = merged.google;
    clients.microsoft = merged.microsoft;
    offered = signInConfig(clients, opts.appUrl, relayUrl);
  }

  const reload = async () => apply(await readSavedOAuthClients(db, key, log));

  function view(): OAuthSettingsView {
    const origin = signInOrigin(opts.appUrl);
    const one = (p: Provider): OAuthClientView => {
      const c = clients[p];
      const source: OAuthClientSource = saved[p]
        ? 'settings'
        : c.builtin
          ? 'builtin'
          : c.clientId
            ? 'environment'
            : 'none';
      return {
        clientId: c.clientId ?? null,
        // A built-in app's secret is the release's, not one an admin stored.
        secretSet: Boolean(c.clientSecret) && !c.builtin,
        source,
        configured: Boolean(offered[p]),
        redirectUri: c.builtin
          ? (offered[p]?.redirectUri ?? null)
          : origin
            ? `${origin}/oauth/${p}/callback`
            : null,
        scopes: [...SCOPES[p]],
      };
    };
    return {
      google: one('google'),
      microsoft: { ...one('microsoft'), tenantId: clients.microsoft.tenantId },
    };
  }

  async function storedSecret(provider: Provider): Promise<string | undefined> {
    const row = await db
      .selectFrom('integration_config')
      .select('config')
      .where('provider', '=', provider)
      .executeTakeFirst();
    const value = (row?.config as Record<string, unknown> | undefined)?.clientSecret;
    if (typeof value !== 'string' || !isOAuthSetting(value)) return undefined;
    // A secret the old backend stored in clear is encrypted on this save.
    return value.startsWith('enc:') ? value : (encrypt(value, key) as string);
  }

  async function save(provider: Provider, input: OAuthSettingsInput) {
    const clientId = input.clientId.trim();
    if (!CLIENT_ID_RE.test(clientId)) {
      return {
        error: 'A client ID is required (printable characters, no spaces)',
        code: 'client_id',
      } as const;
    }
    const tenantId = provider === 'microsoft' ? input.tenantId?.trim() || 'common' : undefined;
    if (tenantId !== undefined && !TENANT_RE.test(tenantId)) {
      return { error: 'The tenant must be a GUID, a domain, or common', code: 'tenant' } as const;
    }
    const typed = typeof input.clientSecret === 'string' ? input.clientSecret.trim() : '';
    const secret =
      input.clientSecret === null
        ? undefined
        : typed
          ? (encrypt(typed, key) as string)
          : await storedSecret(provider);
    if (provider === 'google' && !secret) {
      return {
        error: 'Google needs the client secret of its OAuth client',
        code: 'secret_required',
      } as const;
    }
    const config = {
      clientId,
      ...(secret ? { clientSecret: secret } : {}),
      ...(tenantId ? { tenantId } : {}),
    };
    // No user_id: the row must outlive the admin who saved it (the column cascades on user deletion).
    await sql`INSERT INTO integration_config (provider, config, updated_at)
      VALUES (${provider}, ${JSON.stringify(config)}::jsonb, NOW())
      ON CONFLICT (provider) DO UPDATE SET config = EXCLUDED.config, user_id = NULL, updated_at = NOW()`.execute(
      db,
    );
    await reload();
    log.info({ provider }, 'OAuth client saved by an admin');
    return view();
  }

  async function remove(provider: Provider) {
    await db.deleteFrom('integration_config').where('provider', '=', provider).execute();
    await reload();
    log.info({ provider }, 'OAuth client removed by an admin');
    return view();
  }

  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  };

  return {
    clients,
    signIn: () => offered,
    async load() {
      try {
        await reload();
      } catch (err) {
        log.warn({ err }, 'OAuth settings saved in the database not read: using the environment only');
      }
    },
    view,
    save: (provider, input) => serial(() => save(provider, input)),
    remove: (provider) => serial(() => remove(provider)),
  };
}
