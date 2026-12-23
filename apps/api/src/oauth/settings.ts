// The Google and Microsoft OAuth clients (specs/api/oauth.md, "Configuration"): the environment, or a row of
// `integration_config` (the secret encrypted). A saved row wins over the environment, provider by provider. The
// administration writes Microsoft's; Google's can only be one an older version saved.
//
// This object owns the clients the process uses. `clients` is one object for the life of the process: the token
// provider reads it at each refresh and the sign-in reads `signIn()` at each request, so a save changes both at
// once, without a restart.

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

export type MicrosoftClientInput = {
  clientId: string;
  /** A string replaces the stored secret, undefined keeps it, null removes it. */
  clientSecret?: string | null | undefined;
  /** Undefined keeps the one in force, blank means `common`. */
  tenantId?: string | undefined;
};

export type OAuthSaveRefusal = { error: string; code: 'client_id' | 'tenant' };

export type OAuthSettings = {
  /** The clients in use, updated in place. */
  readonly clients: OAuthClients;
  /** The sign-ins offered now. */
  signIn(): SignInConfig;
  /** At start: the saved clients over the environment; a database error leaves the environment, logged. */
  load(): Promise<void>;
  view(): OAuthSettingsView;
  /** The instance's own Microsoft app, set by an admin; in use at once. */
  saveMicrosoft(input: MicrosoftClientInput): Promise<OAuthSaveRefusal | OAuthSettingsView>;
  /** Back to the environment's app, or to none. */
  removeMicrosoft(): Promise<OAuthSettingsView>;
};

/** Printable ASCII, no space: what a client id is made of. */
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
  // Google with no client of its own (saved or in the environment, even half set) uses the built-in app, when the
  // release ships one and a relay is set. The refresh uses the same client as the sign-in. Microsoft's built-in app
  // never comes here: it signs in with a code (oauth/device.ts), and its accounts record the client they refresh with.
  const withBuiltin = (c: OAuthClients): OAuthClients => {
    if (!relayUrl) return c;
    const g = builtin.google;
    return {
      google:
        !c.google.clientId && isShipped(g, 'google')
          ? {
              clientId: g.clientId,
              ...(g.clientSecret ? { clientSecret: g.clientSecret } : {}),
              builtin: true,
            }
          : c.google,
      microsoft: c.microsoft,
    };
  };
  const clients: OAuthClients = withBuiltin(mergeOAuthClients(fromEnv, {}));
  let saved: SavedOAuthClients = {};
  let offered: SignInConfig = signInConfig(clients, opts.appUrl, relayUrl);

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
      const isBuiltin = 'builtin' in c;
      const source: OAuthClientSource = saved[p]
        ? 'settings'
        : isBuiltin
          ? 'builtin'
          : c.clientId
            ? 'environment'
            : 'none';
      return {
        clientId: c.clientId ?? null,
        // A built-in app's secret is the release's, not one an admin stored.
        secretSet: Boolean(c.clientSecret) && !isBuiltin,
        source,
        configured: Boolean(offered[p]),
        redirectUri: isBuiltin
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

  async function saveMicrosoft(input: MicrosoftClientInput) {
    const clientId = input.clientId.trim();
    if (!CLIENT_ID_RE.test(clientId)) {
      return {
        error: 'An application ID is required (printable characters, no spaces)',
        code: 'client_id',
      } as const;
    }
    // Read again: the row may have been written since the start.
    await reload();
    // The secret and the tenant belong to the application they were given with: another ID starts without them.
    const same = clients.microsoft.clientId === clientId;
    const tenantId = (input.tenantId ?? (same ? clients.microsoft.tenantId : '')).trim() || 'common';
    if (!TENANT_RE.test(tenantId)) {
      return { error: 'The tenant must be a GUID, a domain, or common', code: 'tenant' } as const;
    }
    const secret =
      input.clientSecret === undefined
        ? same
          ? clients.microsoft.clientSecret
          : undefined
        : input.clientSecret?.trim() || undefined;
    const row = { clientId, tenantId, ...(secret ? { clientSecret: encrypt(secret, key) } : {}) };
    // No user_id: the row must outlive the admin who saved it (the column cascades on user deletion).
    await sql`INSERT INTO integration_config (provider, config, updated_at)
      VALUES ('microsoft', ${JSON.stringify(row)}::jsonb, NOW())
      ON CONFLICT (provider) DO UPDATE SET config = EXCLUDED.config, user_id = NULL, updated_at = NOW()`.execute(
      db,
    );
    await reload();
    return view();
  }

  async function removeMicrosoft() {
    await db.deleteFrom('integration_config').where('provider', '=', 'microsoft').execute();
    await reload();
    return view();
  }

  // One write at a time: each reads what it may keep, then the clients again.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  };

  return {
    clients,
    saveMicrosoft: (input) => serial(() => saveMicrosoft(input)),
    removeMicrosoft: () => serial(removeMicrosoft),
    signIn: () => offered,
    async load() {
      try {
        await reload();
      } catch (err) {
        log.warn({ err }, 'OAuth settings saved in the database not read: using the environment only');
      }
    },
    view,
  };
}
