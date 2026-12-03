import { describe, expect, it } from 'vitest';
import {
  classifyAccountError,
  classifyTokenRefreshError,
  extractImapError,
  failureClass,
  imapErrorForLog,
  isAuthFailure,
  isConnectionRefusal,
  isServerLimitFailure,
  isServerUnreachable,
  normalizeUnreachable,
  ServerUnreachableError,
} from './errors.ts';

describe('extractImapError', () => {
  it('prefers the TEXT attribute of the response, prefixed with the response code', () => {
    const err = Object.assign(new Error('Command failed'), {
      serverResponseCode: 'LIMIT',
      response: {
        attributes: [
          { type: 'ATOM', value: 'x' },
          { type: 'TEXT', value: 'Too many connections' },
        ],
      },
    });
    expect(extractImapError(err)).toBe('[LIMIT] Too many connections');
  });

  it('falls back to responseText, then serverResponse, then message', () => {
    expect(extractImapError(Object.assign(new Error('Command failed'), { responseText: 'Try again' }))).toBe(
      'Try again',
    );
    expect(extractImapError(Object.assign(new Error('Command failed'), { serverResponse: 'NO nope' }))).toBe(
      'NO nope',
    );
    expect(extractImapError(new Error('Socket timeout'))).toBe('Socket timeout');
  });

  it('keeps a string response of an authentication failure', () => {
    const err = Object.assign(new Error('Command failed'), {
      authenticationFailed: true,
      serverResponseCode: 'AUTHENTICATIONFAILED',
      response: 'NO [AUTHENTICATIONFAILED] Invalid credentials',
    });
    expect(extractImapError(err)).toBe(
      '[AUTHENTICATIONFAILED] NO [AUTHENTICATIONFAILED] Invalid credentials',
    );
  });

  it('unwraps AggregateError', () => {
    const agg = new AggregateError([
      new Error('connect ECONNREFUSED ::1'),
      new Error('connect ETIMEDOUT 1.2.3.4'),
    ]);
    expect(extractImapError(agg)).toBe('connect ECONNREFUSED ::1; connect ETIMEDOUT 1.2.3.4');
    expect(extractImapError(Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }))).toBe(
      'ECONNREFUSED',
    );
  });
});

describe('classifiers', () => {
  it.each([
    '[LIMIT] slow down',
    'Connection not available',
    'Too many simultaneous connections',
    'Maximum number of connections from user+IP exceeded',
    'rate limit',
    'Service temporarily unavailable',
    'please try again later',
    'Account is over quota',
    'THROTTLED',
  ])('refusal: %s', (text) => expect(isConnectionRefusal(text)).toBe(true));

  it('a timeout is not a refusal: a slow server has not said no', () => {
    for (const text of ['Socket timeout', 'IMAP connect timeout after 30s']) {
      expect(isConnectionRefusal(text)).toBe(false);
      expect(failureClass(text)).toBe('other');
    }
  });

  it.each([
    '[AUTHENTICATIONFAILED] Authentication failed.',
    'Invalid credentials',
    'invalid login or password',
    'LOGIN failed.',
    'Password incorrect',
    '[AUTHORIZATIONFAILED] no',
  ])('auth: %s', (text) => {
    expect(isAuthFailure(text)).toBe(true);
    expect(failureClass(text)).toBe('auth');
  });

  it('auth stays narrow', () => {
    expect(isAuthFailure('Mailbox does not exist')).toBe(false);
    expect(isAuthFailure('[UNAVAILABLE] Server busy')).toBe(false);
  });

  it('server-limit covers auth, [UNAVAILABLE] and bandwidth but not a dropped connection', () => {
    expect(isServerLimitFailure('[UNAVAILABLE] busy')).toBe(true);
    expect(isServerLimitFailure('Bandwidth exceeded')).toBe(true);
    expect(isServerLimitFailure('Invalid credentials')).toBe(true);
    expect(isServerLimitFailure('Connection closed')).toBe(false);
  });
});

describe('classifyAccountError', () => {
  it('password account', () => {
    expect(classifyAccountError('Invalid credentials').code).toBe('auth_failed');
    expect(classifyAccountError('Too many connections').code).toBe('connection');
  });

  it('Microsoft with IMAP turned off, personal or work', () => {
    const text = 'User is authenticated but not connected.';
    expect(classifyAccountError(text, { oauthProvider: 'microsoft', email: 'a@outlook.fr' }).code).toBe(
      'ms_imap_disabled_personal',
    );
    expect(classifyAccountError(text, { oauthProvider: 'microsoft', oauthTenant: 'consumers' }).code).toBe(
      'ms_imap_disabled_personal',
    );
    expect(classifyAccountError(text, { oauthProvider: 'microsoft', email: 'a@corp.ch' }).code).toBe(
      'ms_imap_disabled_work',
    );
  });

  it('OAuth auth failure: remembered terminal refresh, fresh token, else reauth', () => {
    const text = 'AUTHENTICATE failed.';
    expect(classifyAccountError(text, { oauthProvider: 'google' }).code).toBe('oauth_reauth');
    expect(classifyAccountError(text, { oauthProvider: 'google', freshToken: true }).code).toBe('connection');
    const terminal = { code: 'oauth_app_config' as const, text: 'AADSTS700016' };
    expect(classifyAccountError(text, { oauthProvider: 'microsoft', terminalRefresh: terminal })).toEqual(
      terminal,
    );
  });

  it('token refresh failures', () => {
    expect(classifyTokenRefreshError('AADSTS70008: The refresh token has expired')).toBe('oauth_reauth');
    expect(classifyTokenRefreshError('AADSTS700016: Application not found')).toBe('oauth_app_config');
    expect(classifyTokenRefreshError('invalid_grant')).toBe('oauth_reauth');
    expect(classifyTokenRefreshError('unauthorized_client')).toBe('oauth_app_config');
    expect(classifyTokenRefreshError('503 Service Unavailable')).toBeNull();
  });
});

describe('unreachable servers', () => {
  const coded = (message: string, code: string) => Object.assign(new Error(message), { code });

  it.each([
    ['socket timeout', coded('Socket timeout', 'ETIMEOUT')],
    ['greeting timeout', coded('Greeting not received', 'GREETING_TIMEOUT')],
    ['connect timeout', coded('Connection timeout', 'CONNECT_TIMEOUT')],
    ['closed before the greeting', coded('Unexpected close', 'ClosedAfterConnectText')],
    ['reset', coded('read ECONNRESET', 'ECONNRESET')],
    ['refused', coded('connect ECONNREFUSED 1.2.3.4:993', 'ECONNREFUSED')],
    ['unknown host', coded('getaddrinfo ENOTFOUND imap.nope', 'ENOTFOUND')],
    ['dns hiccup', coded('getaddrinfo EAI_AGAIN imap.nope', 'EAI_AGAIN')],
    ['tls certificate', coded('certificate has expired', 'CERT_HAS_EXPIRED')],
    ['tls protocol', coded('wrong version number', 'ERR_SSL_WRONG_VERSION_NUMBER')],
    ['tls alt name', coded('Hostname/IP does not match', 'ERR_TLS_CERT_ALTNAME_INVALID')],
    ['a wrapped cause', Object.assign(new Error('x'), { cause: coded('y', 'ECONNRESET') })],
    ['every address failed', new AggregateError([coded('a', 'ECONNREFUSED'), coded('b', 'ETIMEDOUT')], '')],
  ])('%s is unreachable, typed with the cause kept', (_n, err) => {
    expect(isServerUnreachable(err)).toBe(true);
    const out = normalizeUnreachable(err);
    expect(out).toBeInstanceOf(ServerUnreachableError);
    expect(out).toMatchObject({ unreachable: true, name: 'ServerUnreachableError' });
    expect((out as ServerUnreachableError).cause).toBe(err);
    expect(extractImapError(out)).toBe(extractImapError(err));
  });

  it('keeps the code and does not wrap twice', () => {
    const typed = normalizeUnreachable(coded('Socket timeout', 'ETIMEOUT')) as ServerUnreachableError;
    expect(typed.code).toBe('ETIMEOUT');
    expect(normalizeUnreachable(typed)).toBe(typed);
  });

  it('leaves server answers, refusals and plain errors alone', () => {
    for (const e of [
      Object.assign(new Error('Command failed'), { responseText: '[LIMIT] too many' }),
      new Error('boom'),
      coded('No mailbox', 'NoMailboxSelected'),
      'text',
      null,
    ]) {
      expect(isServerUnreachable(e)).toBe(false);
      expect(normalizeUnreachable(e)).toBe(e);
    }
  });
});

describe('imapErrorForLog', () => {
  it('masks the login address the server repeats in its auth answer, and only for the log', () => {
    const err = Object.assign(new Error('Command failed'), {
      authenticationFailed: true,
      response: 'NO [AUTHENTICATIONFAILED] Invalid credentials for ann@example.org',
    });
    expect(extractImapError(err)).toContain('ann@example.org');
    expect(imapErrorForLog(err)).toBe('NO [AUTHENTICATIONFAILED] Invalid credentials for [email]');
  });
});
