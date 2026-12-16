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
  syncErrorReason,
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

describe('syncErrorReason', () => {
  it('takes the sign-in reasons from the stored code first', () => {
    expect(syncErrorReason('ms_imap_disabled_work', 'User is authenticated but not connected.')).toBe(
      'imap_disabled',
    );
    expect(syncErrorReason('ms_imap_disabled_personal', 'x')).toBe('imap_disabled');
    expect(syncErrorReason('oauth_reauth', 'invalid_grant')).toBe('oauth_sign_in');
    expect(syncErrorReason('oauth_app_config', 'AADSTS700016')).toBe('oauth_app');
    expect(syncErrorReason('auth_failed', 'anything')).toBe('auth_refused');
  });

  it('reads the error text when the code says only connection', () => {
    const cases: Array<[string, string]> = [
      ['[AUTHENTICATIONFAILED] Authentication failed.', 'auth_refused'],
      ['JMAP: HTTP 401 Invalid credentials', 'auth_refused'],
      ['C0:error:0A00010B:SSL routines:ssl3_get_record:wrong version number', 'tls'],
      ['self-signed certificate', 'tls'],
      ['certificate has expired', 'tls'],
      ["Hostname/IP does not match certificate's altnames: Host: x. is not in the cert's altnames", 'tls'],
      ['Client network socket disconnected before secure TLS connection was established', 'tls'],
      ['connect ETIMEDOUT 10.0.0.1:993', 'timeout'],
      ['Connection timed out', 'timeout'],
      ['IMAP command timed out: nothing received for 30s', 'timeout'],
      ['getaddrinfo ENOTFOUND imap.example.invalid', 'unreachable'],
      ['connect ECONNREFUSED 127.0.0.1:1', 'unreachable'],
      ['connect EHOSTUNREACH 10.0.0.1:993', 'unreachable'],
      ['read ECONNRESET', 'connection_lost'],
      ['Unexpected close', 'connection_lost'],
      ['[UNAVAILABLE] Maximum number of connections from user+IP exceeded', 'server_busy'],
      ['IMAP sync keeps failing: 3 ticks in a row failed (last: Command failed)', 'unknown'],
    ];
    for (const [text, reason] of cases)
      expect([text, syncErrorReason('connection', text)]).toEqual([text, reason]);
    expect(syncErrorReason(null, 'connect ECONNREFUSED 127.0.0.1:1')).toBe('unreachable');
  });
});
