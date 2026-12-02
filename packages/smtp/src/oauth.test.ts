import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SmtpDisabledError } from './guard.ts';
import { isSmtpTokenRejection, sendWithOAuthRetry } from './oauth.ts';
import { classify } from './scheduled/rules.ts';
import { accountTransportOptions, type SmtpAccount } from './transport.ts';

const before = { mailFromSent: false, bodyStarted: false };
const rejected = (extra: object = {}) =>
  Object.assign(new Error('Invalid login: 535-5.7.8 Username and Password not accepted'), {
    code: 'EAUTH',
    responseCode: 535,
    command: 'AUTH XOAUTH2',
    ...extra,
  });

/** A transport that records the token of each attempt and fails the ones listed. */
function fakeTransport(failures: Array<Error | null>) {
  const tokens: string[] = [];
  const createTransport = (options: SMTPTransport.Options) => ({
    async sendMail() {
      tokens.push(String((options.auth as { accessToken?: string }).accessToken));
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
  return { createTransport, tokens };
}

const opts = (createTransport: ReturnType<typeof fakeTransport>['createTransport']) => ({
  addresses: ['127.0.0.1'],
  host: 'smtp.gmail.com',
  options: { auth: { type: 'OAuth2' as const, user: 'ann@gmail.com', accessToken: 'old' } },
  createTransport,
});

afterEach(() => vi.unstubAllEnvs());

describe('isSmtpTokenRejection', () => {
  it('is a 535 at AUTH before MAIL FROM', () => {
    expect(isSmtpTokenRejection(rejected())).toBe(true);
    expect(isSmtpTokenRejection(rejected({ responseCode: 535, smtpStage: before }))).toBe(true);
  });
  it('is not a failure after MAIL FROM, a connection error, or SMTP AUTH turned off', () => {
    expect(isSmtpTokenRejection(rejected({ smtpStage: { mailFromSent: true, bodyStarted: false } }))).toBe(
      false,
    );
    expect(isSmtpTokenRejection(Object.assign(new Error('x'), { code: 'ECONNECTION' }))).toBe(false);
    const off = rejected({
      response:
        '535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Mailbox.',
    });
    expect(isSmtpTokenRejection(off)).toBe(false);
  });
});

describe('sendWithOAuthRetry', () => {
  it('sends with the token it was given when the server takes it', async () => {
    const t = fakeTransport([null]);
    const fresh = vi.fn(async () => 'new');
    await sendWithOAuthRetry({}, opts(t.createTransport), fresh);
    expect(t.tokens).toEqual(['old']);
    expect(fresh).not.toHaveBeenCalled();
  });
  it('refreshes once when the token is rejected at AUTH, then sends with the new one', async () => {
    const t = fakeTransport([rejected(), null]);
    const fresh = vi.fn(async () => 'new');
    await sendWithOAuthRetry({}, opts(t.createTransport), fresh);
    expect(t.tokens).toEqual(['old', 'new']);
    expect(fresh).toHaveBeenCalledTimes(1);
  });
  it('never tries a third time', async () => {
    const t = fakeTransport([rejected(), rejected()]);
    await expect(sendWithOAuthRetry({}, opts(t.createTransport), async () => 'new')).rejects.toMatchObject({
      responseCode: 535,
    });
    expect(t.tokens).toEqual(['old', 'new']);
  });
  it('does not refresh for another failure', async () => {
    const t = fakeTransport([Object.assign(new Error('550 no'), { responseCode: 550, command: 'RCPT TO' })]);
    const fresh = vi.fn(async () => 'new');
    await expect(sendWithOAuthRetry({}, opts(t.createTransport), fresh)).rejects.toThrow('550');
    expect(fresh).not.toHaveBeenCalled();
  });
  it('a refresh that fails for good leaves the message unsent and pauses a scheduled send', async () => {
    const t = fakeTransport([rejected()]);
    const failure = Object.assign(new Error('invalid_grant: Token has been expired or revoked.'), {
      accountErrorCode: 'oauth_reauth',
    });
    const err = await sendWithOAuthRetry({}, opts(t.createTransport), async () => {
      throw failure;
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ smtpStage: before, accountErrorCode: 'oauth_reauth' });
    expect(classify(err, 'send')).toEqual({
      outcome: 'paused',
      pauseReason: 'needs_reauth',
      code: 'oauth_reauth',
    });
  });
  it('with SMTP_DISABLED, neither sends nor asks for a token', async () => {
    vi.stubEnv('SMTP_DISABLED', '1');
    const t = fakeTransport([null]);
    const fresh = vi.fn(async () => 'new');
    await expect(sendWithOAuthRetry({}, opts(t.createTransport), fresh)).rejects.toBeInstanceOf(
      SmtpDisabledError,
    );
    expect(t.tokens).toEqual([]);
    expect(fresh).not.toHaveBeenCalled();
  });
});

describe('accountTransportOptions with a token from the provider', () => {
  const account: SmtpAccount = {
    email_address: 'ann@gmail.com',
    auth_user: null,
    auth_pass: null,
    smtp_auth_user: null,
    smtp_auth_pass: null,
    smtp_host: 'smtp.gmail.com',
    smtp_port: 587,
    smtp_tls: 'STARTTLS',
    imap_skip_tls_verify: false,
    oauth_provider: 'google',
    oauth_access_token: null,
  };
  const dec = () => null;
  it('uses XOAUTH2 with the given token even when none is stored', () => {
    const o = accountTransportOptions(account, { allowInsecureTls: false }, dec, {}, undefined, 'fresh');
    expect(o.auth).toEqual({ type: 'OAuth2', user: 'ann@gmail.com', accessToken: 'fresh' });
  });
  it('without a token, an OAuth account with nothing stored still answers 502', () => {
    expect(() => accountTransportOptions(account, { allowInsecureTls: false }, dec)).toThrow(
      expect.objectContaining({ status: 502 }),
    );
  });
});
