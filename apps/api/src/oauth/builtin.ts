// The apps built into a release.
//
// - Microsoft: a public client for personal accounts (Outlook.com, Hotmail, Live, MSN), signed in with a code
//   (oauth/device.ts, specs/api/oauth.md, "Sign-in with a code"). No redirect, so no relay and nothing for the host
//   to set up. Its id is the only value to replace here.
// - Google: signed in through the relay (specs/api/oauth.md, "The selfhostr relay"), for an instance with no client
//   of its own. Its secret is not secret for a distributed app: it identifies the app, it does not protect a user.
//
// The values below are placeholders until the apps are created: a `REPLACE_` value is never offered.

import { scrubEmails } from '@plimail/core';
import type { Provider, SignInClient } from './signin.ts';

export const DEFAULT_RELAY_URL = 'https://auth.selfhostr.io';

export type BuiltinApp = { clientId: string; clientSecret?: string };
export type BuiltinApps = Record<Provider, BuiltinApp>;

export const BUILTIN_APPS: BuiltinApps = {
  google: {
    clientId: 'REPLACE_WITH_SELFHOSTR_GOOGLE_CLIENT_ID',
    clientSecret: 'REPLACE_WITH_SELFHOSTR_GOOGLE_CLIENT_SECRET',
  },
  microsoft: { clientId: 'REPLACE_WITH_SELFHOSTR_MICROSOFT_CLIENT_ID' },
};

/** Whether the release ships a real app for this provider (Google: with its secret). */
export function isShipped(app: BuiltinApp, provider: Provider): boolean {
  const real = (v: string | undefined) => Boolean(v) && !v?.startsWith('REPLACE_');
  return real(app.clientId) && (provider === 'microsoft' || real(app.clientSecret));
}

/**
 * `OAUTH_RELAY_URL`: unset means the selfhostr relay; empty, `off`, `0` or `false` mean none. Returns an origin
 * or null (off, or not a usable URL: `https:`, or `http:` on localhost, no credentials, path or query).
 */
export function relayUrlFromEnv(raw: string | undefined): string | null {
  if (raw === undefined) return DEFAULT_RELAY_URL;
  const v = raw.trim();
  if (v === '' || /^(off|0|false)$/i.test(v)) return null;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  return url.protocol === 'https:' || (url.protocol === 'http:' && local) ? url.origin : null;
}

const REGISTER_TIMEOUT_MS = 5_000;

/**
 * Tells the relay where to send the browser back to for this flow, before the browser leaves for the provider.
 * True only when the relay answers 201. Never throws, never logs the state.
 */
export async function registerRelayState(opts: {
  client: SignInClient;
  state: string;
  fetch?: typeof fetch;
  log?: { warn(o: object, msg: string): void };
}): Promise<boolean> {
  const { relay } = opts.client;
  if (!relay) return true;
  try {
    const res = await (opts.fetch ?? fetch)(`${relay.url}/v1/states`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ state: opts.state, provider: opts.client.provider, origin: relay.origin }),
      signal: AbortSignal.timeout(REGISTER_TIMEOUT_MS),
      redirect: 'error',
    });
    if (res.status === 201) return true;
    opts.log?.warn({ provider: opts.client.provider, status: res.status }, 'OAuth relay refused the flow');
  } catch (err) {
    opts.log?.warn(
      { provider: opts.client.provider, err: scrubEmails(String((err as Error)?.message ?? err)) },
      'OAuth relay unreachable',
    );
  }
  return false;
}
