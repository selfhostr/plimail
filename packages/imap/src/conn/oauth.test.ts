import { ImapFlow, type ImapFlowOptions } from 'imapflow';
import { afterEach, describe, expect, it } from 'vitest';
import { Connector, forceClose } from './connect.ts';
import { defaultTimings } from './constants.ts';
import type { AccountErrorCode } from './errors.ts';
import { ConnectionManager } from './manager.ts';
import { isTokenRejection, OAuthAuthError, type TokenProvider } from './oauth.ts';
import { profiles } from './profiles.ts';
import type { ConnEvent, ImapCredentials } from './types.ts';
import { startXoauthServer, type XoauthServer } from './xoauthServer.testkit.ts';

const policy = { allowInsecureTls: true, allowPrivateHosts: true };
/** The fake provider speaks plain text, which the connector never allows a token to go over. */
const plainText = (o: ImapFlowOptions) => new ImapFlow({ ...o, doSTARTTLS: false });
let server: XoauthServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

function oauthCreds(port: number, provider: 'google' | 'microsoft', accessToken?: string): ImapCredentials {
  return {
    host: '127.0.0.1',
    port,
    secure: false,
    user: 'someone@example.com',
    // what a stray password fallback would send
    pass: 'not-a-password',
    oauthProvider: provider,
    ...(accessToken ? { accessToken } : {}),
  };
}

/** A token provider whose refresh hands out the next token of `refreshed`, or throws `refreshError`. */
function fakeTokens(current: string, refreshed: string[] = [], refreshError?: string) {
  const calls: Array<{ accountId: string; forceRefresh: boolean }> = [];
  let token = current;
  const tokens: TokenProvider = {
    async getAccessToken(accountId, { forceRefresh }) {
      calls.push({ accountId, forceRefresh });
      if (forceRefresh) {
        if (refreshError) throw new Error(refreshError);
        token = refreshed.shift() ?? token;
      }
      return token;
    },
  };
  return { tokens, calls };
}

const connector = (tokens?: TokenProvider) =>
  new Connector({
    factory: plainText,
    timings: defaultTimings,
    policy,
    ...(tokens ? { tokens } : {}),
  });

const refreshes = (calls: Array<{ forceRefresh: boolean }>) => calls.filter((c) => c.forceRefresh).length;
const passwordCommands = (s: XoauthServer) =>
  s.commands.filter((c) => c === 'LOGIN' || (c.startsWith('AUTHENTICATE') && c !== 'AUTHENTICATE XOAUTH2'));

describe('XOAUTH2 login', () => {
  it('logs in with the provider token over AUTHENTICATE XOAUTH2', async () => {
    server = await startXoauthServer({ style: 'google', validTokens: () => new Set(['good']) });
    const { tokens, calls } = fakeTokens('good');
    const client = await connector(tokens).open(oauthCreds(server.port, 'google'), 'fresh', profiles.google, {
      accountId: 'a1',
    });
    expect(client.usable).toBe(true);
    forceClose(client);
    expect(server.tokens).toEqual(['good']);
    expect(calls).toEqual([{ accountId: 'a1', forceRefresh: false }]);
    expect(passwordCommands(server)).toEqual([]);
  });

  it.each(['google', 'microsoft'] as const)(
    '%s: an expired token is refreshed once and the login retried',
    async (style) => {
      server = await startXoauthServer({ style, validTokens: () => new Set(['fresh']) });
      const { tokens, calls } = fakeTokens('expired', ['fresh']);
      const client = await connector(tokens).open(oauthCreds(server.port, style), 'fresh', profiles[style], {
        accountId: 'a1',
      });
      forceClose(client);
      expect(server.tokens).toEqual(['expired', 'fresh']);
      expect(refreshes(calls)).toBe(1);
      expect(passwordCommands(server)).toEqual([]);
    },
  );

  it.each(['google', 'microsoft'] as const)(
    '%s: rejected again after the refresh fails as oauth_reauth, no third try, no password',
    async (style) => {
      server = await startXoauthServer({ style, validTokens: () => new Set() });
      const { tokens, calls } = fakeTokens('expired', ['still-bad']);
      const err = await connector(tokens)
        .open(oauthCreds(server.port, style), 'fresh', profiles[style], { accountId: 'a1' })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(OAuthAuthError);
      expect((err as OAuthAuthError).code).toBe('oauth_reauth');
      expect(server.tokens).toEqual(['expired', 'still-bad']);
      expect(refreshes(calls)).toBe(1);
      expect(passwordCommands(server)).toEqual([]);
    },
  );

  it('sessions of one account rejected together share a single refresh', async () => {
    server = await startXoauthServer({ style: 'microsoft', validTokens: () => new Set(['fresh']) });
    const { tokens, calls } = fakeTokens('expired', ['fresh', 'stranded']);
    const c = connector(tokens);
    const port = server.port;
    const clients = await Promise.all(
      [1, 2, 3, 4].map(() =>
        c.open(oauthCreds(port, 'microsoft'), 'pool', profiles.microsoft, { accountId: 'a1' }),
      ),
    );
    for (const client of clients) forceClose(client);
    expect(refreshes(calls)).toBe(1);
    expect(server.tokens.filter((t) => t === 'fresh')).toHaveLength(4);
    expect(server.tokens).not.toContain('stranded');
  });

  it('never falls back to a password when the server offers no OAuth mechanism', async () => {
    server = await startXoauthServer({
      style: 'google',
      validTokens: () => new Set(['good']),
      mechanisms: ['PLAIN', 'LOGIN'],
    });
    const { tokens, calls } = fakeTokens('good');
    const err = await connector(tokens)
      .open(oauthCreds(server.port, 'google'), 'fresh', profiles.google, { accountId: 'a1' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OAuthAuthError);
    expect((err as OAuthAuthError).code).toBe('oauth_app_config');
    expect(server.commands.filter((c) => c.startsWith('AUTHENTICATE') || c === 'LOGIN')).toEqual([]);
    expect(refreshes(calls)).toBe(0);
  });

  it('without a token provider uses the stored token and does not refresh', async () => {
    server = await startXoauthServer({ style: 'google', validTokens: () => new Set(['stored']) });
    const ok = await connector().open(oauthCreds(server.port, 'google', 'stored'), 'fresh', profiles.google);
    forceClose(ok);
    const err = await connector()
      .open(oauthCreds(server.port, 'google', 'old'), 'fresh', profiles.google)
      .catch((e: unknown) => e);
    expect((err as OAuthAuthError).code).toBe('oauth_reauth');
    expect(server.tokens).toEqual(['stored', 'old']);
    await expect(
      connector().open(oauthCreds(server.port, 'google'), 'fresh', profiles.google),
    ).rejects.toThrow(/no access token/);
    expect(passwordCommands(server)).toEqual([]);
  });

  it('a terminal refresh failure carries its code; the stored token is not tried after it', async () => {
    server = await startXoauthServer({ style: 'microsoft', validTokens: () => new Set() });
    const { tokens } = fakeTokens('expired', [], 'AADSTS7000215: Invalid client secret provided');
    const err = await connector(tokens)
      .open(oauthCreds(server.port, 'microsoft'), 'fresh', profiles.microsoft, { accountId: 'a1' })
      .catch((e: unknown) => e);
    expect((err as OAuthAuthError).code).toBe('oauth_app_config');
    expect(server.tokens).toEqual(['expired']);
  });
  it("reads the provider's accountErrorCode before its text", async () => {
    server = await startXoauthServer({ style: 'microsoft', validTokens: () => new Set() });
    const tokens: TokenProvider = {
      async getAccessToken(_id, { forceRefresh }) {
        if (!forceRefresh) return 'expired';
        // the text alone reads as transient
        throw Object.assign(new Error('token endpoint answered 400'), {
          accountErrorCode: 'oauth_app_config',
        });
      },
    };
    const err = await connector(tokens)
      .open(oauthCreds(server.port, 'microsoft'), 'fresh', profiles.microsoft, { accountId: 'a1' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OAuthAuthError);
    expect((err as OAuthAuthError).code).toBe('oauth_app_config');
  });
});

describe('isTokenRejection', () => {
  const authErr = (response: string, extra: object = {}) =>
    Object.assign(new Error('Command failed'), { authenticationFailed: true, response, ...extra });

  it('is a server refusal of the token, not a throttle or a client-side failure', () => {
    expect(isTokenRejection(authErr('AUTHENTICATE failed.'))).toBe(true);
    expect(
      isTokenRejection(authErr('Invalid credentials (Failure)', { oauthError: { status: '401' } })),
    ).toBe(true);
    expect(isTokenRejection(authErr('[LIMIT] Too many simultaneous connections'))).toBe(false);
    expect(
      isTokenRejection(Object.assign(new Error('No password configured'), { authenticationFailed: true })),
    ).toBe(false);
    expect(isTokenRejection(new Error('Socket timeout'))).toBe(false);
  });
});

describe('ConnectionManager with OAuth', () => {
  it('a token rejected right after a refresh marks the account loudly as a connection error, without a loop', async () => {
    server = await startXoauthServer({ style: 'microsoft', validTokens: () => new Set() });
    const port = server.port;
    const { tokens, calls } = fakeTokens('expired', ['still-bad']);
    const events: ConnEvent[] = [];
    const m = new ConnectionManager({
      credentials: async () => oauthCreds(port, 'microsoft'),
      tokens,
      policy,
      createClient: plainText,
    });
    m.on((e) => events.push(e));
    try {
      expect(await m.start('acc')).toBe(false);
      const errors = events.filter((e) => e.type === 'account_error');
      expect(errors).toHaveLength(1);
      // rule 77: signing in again right after a refresh would loop, so this is not a re-login
      expect(errors[0]).toMatchObject({ accountId: 'acc', code: 'connection' as AccountErrorCode });
      const h = m.health('acc');
      expect(h.lastErrorCode).toBe('connection');
      expect(h.connected).toBe(false);
      expect(h.cooldownUntil).not.toBeNull();
      // the health check leaves an account in auth cooldown alone
      m.checkHealth();
      await new Promise((r) => setTimeout(r, 50));
      expect(server.tokens).toEqual(['expired', 'still-bad']);
      expect(refreshes(calls)).toBe(1);
      expect(passwordCommands(server)).toEqual([]);
    } finally {
      await m.shutdown();
    }
  });

  it('a terminal refresh failure shows its own code: an app misconfiguration is not a re-login', async () => {
    server = await startXoauthServer({ style: 'microsoft', validTokens: () => new Set() });
    const port = server.port;
    const { tokens } = fakeTokens('expired', [], 'AADSTS7000215: Invalid client secret provided.');
    const events: ConnEvent[] = [];
    const m = new ConnectionManager({
      credentials: async () => oauthCreds(port, 'microsoft'),
      tokens,
      policy,
      createClient: plainText,
    });
    m.on((e) => events.push(e));
    try {
      await m.start('acc');
      expect(events.find((e) => e.type === 'account_error')).toMatchObject({ code: 'oauth_app_config' });
      expect(m.health('acc').lastErrorCode).toBe('oauth_app_config');
      expect(m.health('acc').cooldownUntil).not.toBeNull();
    } finally {
      await m.shutdown();
    }
  });
});
