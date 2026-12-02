// Sending from an existing OAuth account (specs/api/mail-send.md, "SMTP transport"): the connector asks
// the TokenProvider, never the stored token, and goes through packages/smtp's guard.
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TokenRefreshError } from '../oauth/tokens.ts';
import { smtpConnector } from './sending.ts';
import type { AccountRow } from './store.ts';

const log = { info() {}, warn() {}, error() {}, debug() {} } as never;
const store = {
  connectionPolicy: vi.fn(async () => ({
    allowInsecureTls: false,
    allowPrivateHosts: true,
    allowNonstandardPorts: false,
  })),
} as never;

const account = {
  id: 'acc-1',
  email_address: 'ann@gmail.com',
  auth_user: null,
  auth_pass: null,
  smtp_auth_user: null,
  smtp_auth_pass: null,
  smtp_host: '127.0.0.1',
  smtp_port: 587,
  smtp_tls: 'STARTTLS',
  imap_skip_tls_verify: false,
  oauth_provider: 'google',
  // accountsOf() never hands the stored token to the send side
  oauth_access_token: null,
} as unknown as AccountRow;

function transport(failures: Array<Error | null> = []) {
  const auths: unknown[] = [];
  const createTransport = (options: SMTPTransport.Options) => ({
    async sendMail() {
      auths.push(options.auth);
      const err = failures.shift();
      if (err) throw err;
      return {
        messageId: '<m@x>',
        accepted: ['b@x'],
        rejected: [],
      } as unknown as SMTPTransport.SentMessageInfo;
    },
    close() {},
  });
  return { createTransport, auths };
}

const tokenSource = (impl: (force: boolean) => Promise<string>) => {
  const getAccessToken = vi.fn((_id: string, o: { forceRefresh: boolean }) => impl(o.forceRefresh));
  return { getAccessToken };
};

afterEach(() => vi.unstubAllEnvs());

describe('smtpConnector, OAuth account', () => {
  it('sends with XOAUTH2 and the token of the provider (no 502)', async () => {
    const t = transport();
    const tokens = tokenSource(async () => 'fresh');
    const send = await smtpConnector(store, 'k'.repeat(64), {}, log, {
      tokens,
      createTransport: t.createTransport,
    })(account);
    await send({ to: 'b@x' });
    expect(t.auths).toEqual([{ type: 'OAuth2', user: 'ann@gmail.com', accessToken: 'fresh' }]);
    expect(tokens.getAccessToken).toHaveBeenCalledWith('acc-1', { forceRefresh: false });
  });

  it('a token rejected at AUTH is refreshed once', async () => {
    const t = transport([Object.assign(new Error('535 5.7.8'), { code: 'EAUTH', responseCode: 535 })]);
    const tokens = tokenSource(async (force) => (force ? 'forced' : 'cached'));
    const send = await smtpConnector(store, 'k'.repeat(64), {}, log, {
      tokens,
      createTransport: t.createTransport,
    })(account);
    await send({ to: 'b@x' });
    expect(t.auths.map((a) => (a as { accessToken: string }).accessToken)).toEqual(['cached', 'forced']);
  });

  it('a revoked sign-in answers 502 with code oauth_reauth before anything is sent', async () => {
    const t = transport();
    const tokens = tokenSource(async () => {
      throw new TokenRefreshError('invalid_grant: revoked', 'oauth_reauth');
    });
    const connect = smtpConnector(store, 'k'.repeat(64), {}, log, {
      tokens,
      createTransport: t.createTransport,
    });
    await expect(connect(account)).rejects.toMatchObject({
      status: 502,
      code: 'oauth_reauth',
      accountErrorCode: 'oauth_reauth',
    });
    expect(t.auths).toEqual([]);
  });

  it('a transient refresh failure goes up as is (500 on a send route, retried when scheduled)', async () => {
    const tokens = tokenSource(async () => {
      throw new TokenRefreshError('token endpoint unreachable: fetch failed');
    });
    await expect(smtpConnector(store, 'k'.repeat(64), {}, log, { tokens })(account)).rejects.toBeInstanceOf(
      TokenRefreshError,
    );
  });

  it('with SMTP_DISABLED, no token is asked for', async () => {
    vi.stubEnv('SMTP_DISABLED', '1');
    const tokens = tokenSource(async () => 'fresh');
    await expect(smtpConnector(store, 'k'.repeat(64), {}, log, { tokens })(account)).rejects.toMatchObject({
      status: 503,
    });
    expect(tokens.getAccessToken).not.toHaveBeenCalled();
  });

  it('a password account never asks for a token', async () => {
    const t = transport();
    const tokens = tokenSource(async () => 'fresh');
    const pw = { ...account, oauth_provider: null, auth_user: 'ann', auth_pass: 'secret' } as AccountRow;
    const send = await smtpConnector(store, 'k'.repeat(64), {}, log, {
      tokens,
      createTransport: t.createTransport,
    })(pw);
    await send({ to: 'b@x' });
    expect(t.auths).toEqual([{ user: 'ann', pass: 'secret' }]);
    expect(tokens.getAccessToken).not.toHaveBeenCalled();
  });
});
