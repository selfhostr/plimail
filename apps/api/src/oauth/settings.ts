// The Google and Microsoft OAuth clients (specs/api/oauth.md, "Configuration"): the environment, or a row of
// `integration_config` that an older version let an admin save (the secret encrypted). A saved row wins over the
// environment, provider by provider. Nothing writes the table any more: it is only read.
//
// This object owns the clients the process uses. `clients` is one object for the life of the process: the token
// provider reads it at each refresh and the sign-in reads `signIn()` at each request, so a `load()`
// changes both at once.

import type { Database, Logger } from '@plimail/core';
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
} from './tokens.ts';

export type OAuthClientSource = 'settings' | 'environment' | 'none';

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

export type OAuthSettings = {
  /** The clients in use, updated in place. */
  readonly clients: OAuthClients;
  /** The sign-ins offered now. */
  signIn(): SignInConfig;
  /** At start: the saved clients over the environment; a database error leaves the environment, logged. */
  load(): Promise<void>;
  view(): OAuthSettingsView;
};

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
}): OAuthSettings {
  const { db, encryptionKey: key, log } = opts;
  const fromEnv = oauthClientsFromEnv(opts.env);
  const clients: OAuthClients = mergeOAuthClients(fromEnv, {});
  let saved: SavedOAuthClients = {};
  let offered: SignInConfig = signInConfig(clients, opts.appUrl);

  function apply(next: SavedOAuthClients) {
    saved = next;
    const merged = mergeOAuthClients(fromEnv, next);
    clients.google = merged.google;
    clients.microsoft = merged.microsoft;
    offered = signInConfig(clients, opts.appUrl);
  }

  const reload = async () => apply(await readSavedOAuthClients(db, key, log));

  function view(): OAuthSettingsView {
    const origin = signInOrigin(opts.appUrl);
    const one = (p: Provider): OAuthClientView => {
      const c = clients[p];
      const source: OAuthClientSource = saved[p] ? 'settings' : c.clientId ? 'environment' : 'none';
      return {
        clientId: c.clientId ?? null,
        secretSet: Boolean(c.clientSecret),
        source,
        configured: Boolean(offered[p]),
        redirectUri: origin ? `${origin}/oauth/${p}/callback` : null,
        scopes: [...SCOPES[p]],
      };
    };
    return {
      google: one('google'),
      microsoft: { ...one('microsoft'), tenantId: clients.microsoft.tenantId },
    };
  }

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
  };
}
