// OAuth logins against the lab Dovecot, which takes XOAUTH2 / OAUTHBEARER and checks each bearer token
// with the fake introspection service of lab/introspect: `good:<user>:<anything>` is valid for <user>,
// anything else is refused with the same AUTHENTICATIONFAILED an expired Gmail or Microsoft token gets.
// The token provider below plays the token endpoint; no real provider and no real secret is involved.
import { lab, labUser } from '@plimail/lab';
import { ImapFlow } from 'imapflow';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { type ConnEvent, ConnectionManager, type ImapCredentials, type TokenProvider } from '../src/index.ts';

const lease = labUser('oauth');
const USER = lease.user;
afterAll(() => lease.dispose());
const creds = (oauthProvider: 'google' | 'microsoft'): ImapCredentials => ({
  host: lab.host,
  port: lab.imap.port,
  secure: false,
  user: USER,
  // what a password fallback would send; Dovecot would accept it, so a fallback would show as a success
  pass: lab.password,
  oauthProvider,
});

type Call = { forceRefresh: boolean };

/** Hands out `current` until a forced refresh, which returns the next of `refreshed` or throws. */
function tokenServer(current: string, refreshed: Array<string | Error>) {
  const calls: Call[] = [];
  let token = current;
  const tokens: TokenProvider = {
    async getAccessToken(_accountId, { forceRefresh }) {
      calls.push({ forceRefresh });
      if (forceRefresh) {
        const next = refreshed.shift();
        if (next instanceof Error) throw next;
        if (next !== undefined) token = next;
      }
      return token;
    },
  };
  return { tokens, calls };
}

let m: ConnectionManager | null = null;
afterEach(async () => {
  await m?.shutdown();
  m = null;
});

function manager(provider: 'google' | 'microsoft', tokens: TokenProvider) {
  const events: ConnEvent[] = [];
  m = new ConnectionManager({
    credentials: async () => creds(provider),
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    // the lab speaks plain text, which the connector never allows a token to go over
    createClient: (o) => new ImapFlow({ ...o, doSTARTTLS: false }),
    tokens,
    tick: async () => undefined,
    timings: { accountErrorMinStreak: 1 },
  });
  m.on((e) => events.push(e));
  return { m, events };
}

const forced = (calls: Call[]) => calls.filter((c) => c.forceRefresh).length;
const errors = (events: ConnEvent[]) => events.filter((e) => e.type === 'account_error');

describe('OAuth against Dovecot (lab)', () => {
  it.each(['google', 'microsoft'] as const)(
    '%s: an expired token is refreshed once and the account connects',
    async (provider) => {
      const { tokens, calls } = tokenServer('expired', [`good:${USER}:1`]);
      const { m, events } = manager(provider, tokens);
      expect(await m.start('a1')).toBe(true);
      expect(forced(calls)).toBe(1);
      expect(m.health('a1')).toMatchObject({ connected: true, lastErrorCode: null });
      expect(events.some((e) => e.type === 'account_connected')).toBe(true);
      expect(errors(events)).toEqual([]);
      // pool sessions reuse the refreshed token instead of refreshing again
      await m.withClient('a1', async (client) => {
        expect(client.usable).toBe(true);
      });
      expect(forced(calls)).toBe(1);
    },
  );

  it('a token rejected again right after the refresh is a connection error (rule 77), with no third login', async () => {
    const { tokens, calls } = tokenServer('expired', ['revoked', `good:${USER}:never-used`]);
    const { m, events } = manager('google', tokens);
    expect(await m.start('a1')).toBe(false);
    expect(forced(calls)).toBe(1);
    // signing in again right after a refresh would loop: not a re-login
    expect(errors(events)).toEqual([
      expect.objectContaining({ type: 'account_error', accountId: 'a1', code: 'connection' }),
    ]);
    const health = m.health('a1');
    expect(health.lastErrorCode).toBe('connection');
    expect(health.cooldownUntil).not.toBeNull();
    // the health check does not retry inside the auth cooldown: nothing asks for a token again
    m.checkHealth();
    await new Promise((r) => setTimeout(r, 500));
    expect(calls).toHaveLength(2);
    expect(errors(events)).toHaveLength(1);
  });

  it('a refresh refused for good ends in oauth_reauth without a second login', async () => {
    const { tokens, calls } = tokenServer('expired', [
      new Error('invalid_grant: Token has been expired or revoked.'),
    ]);
    const { m, events } = manager('microsoft', tokens);
    expect(await m.start('a1')).toBe(false);
    expect(calls).toEqual([{ forceRefresh: false }, { forceRefresh: true }]);
    expect(errors(events)).toEqual([expect.objectContaining({ code: 'oauth_reauth' })]);
  });

  it('a token for another mailbox is refused, never accepted for this one', async () => {
    const { tokens } = tokenServer('good:u7:1', ['good:u7:2']);
    const { m, events } = manager('google', tokens);
    expect(await m.start('a1')).toBe(false);
    // refused again right after its refresh: rule 77's connection, never a login as u7
    expect(errors(events)).toEqual([expect.objectContaining({ code: 'connection' })]);
  });
});
