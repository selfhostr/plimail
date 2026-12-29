import { ApiError, LockedError, route, SessionExpiredError } from '@plimail/client';
import { describe, expect, it, vi } from 'vitest';
import {
  isAuthPath,
  onAuthEvent,
  reportCallError,
  safeRedirect,
  sectionOf,
  stateToken,
  validateLoginSearch,
} from './session.ts';

describe('sectionOf', () => {
  it.each([
    ['/mail?q=devis', '/mail'],
    ['/mail/a1/INBOX?m=12', '/mail'],
    ['/chat?c=c1', '/chat'],
    ['/compose?to=robin@example.org', '/compose'],
    ['/calendar#e1', '/calendar'],
    ['/', '/'],
  ])('%s', (input, out) => {
    expect(sectionOf(input)).toBe(out);
  });
});

describe('safeRedirect', () => {
  it.each([
    ['/tasks?list=today', '/tasks?list=today'],
    ['/mail/a1/INBOX#m', '/mail/a1/INBOX#m'],
    ['/calendar?week=2026-12-01', '/calendar?week=2026-12-01'],
  ])('keeps a path of the app: %s', (input, out) => {
    expect(safeRedirect(input)).toBe(out);
  });

  it.each([
    undefined,
    '',
    'mail',
    'https://evil.example/',
    '//evil.example/mail',
    '/\\evil.example',
    '/.//evil.example/',
    '/x/..//evil.example',
    '/%2e//evil.example',
    '/\tevil',
    'javascript:alert(1)',
    '/login',
    '/login?redirect=/mail',
    '/register',
    '/reset',
    '/forgot/',
  ])('gives the mail for anything else: %s', (input) => {
    expect(safeRedirect(input)).toBe('/mail');
  });
});

describe('reportCallError', () => {
  const tasks = route('accounts.list');

  it('reports a 401 outside the sign-in routes as an expired session, a 423 anywhere as locked', () => {
    const seen = vi.fn();
    const off = onAuthEvent(seen);
    reportCallError(tasks, new SessionExpiredError(tasks.id, 401, { error: 'Not authenticated' }));
    reportCallError(
      route('auth.unlock'),
      new LockedError('auth.unlock', 423, { error: 'Locked', locked: true }),
    );
    off();
    reportCallError(tasks, new SessionExpiredError(tasks.id, 401, {}));
    expect(seen.mock.calls).toEqual([['expired'], ['locked']]);
  });

  it('leaves a wrong password, code, PIN or passkey to its form', () => {
    const seen = vi.fn();
    const off = onAuthEvent(seen);
    for (const id of [
      'auth.login',
      'auth.totpChallenge',
      'auth.unlock',
      'auth.me',
      'passkeys.loginVerify',
    ] as const) {
      reportCallError(route(id), new SessionExpiredError(id, 401, { error: 'Invalid credentials' }));
    }
    reportCallError(tasks, new ApiError(tasks.id, 500, { error: 'x' }));
    off();
    expect(seen).not.toHaveBeenCalled();
  });
});

describe('login search', () => {
  it('keeps a known notice and the redirect, and turns any oidc_error into the fixed sso notice', () => {
    expect(validateLoginSearch({ redirect: '/tasks', notice: 'expired' })).toEqual({
      redirect: '/tasks',
      notice: 'expired',
    });
    expect(validateLoginSearch({ notice: '<b>hi</b>' })).toEqual({});
    expect(validateLoginSearch({ oidc_error: 'Anything the URL says' })).toEqual({ notice: 'sso' });
  });

  it('reads a token from the history state only when it is a non-empty string', () => {
    expect(stateToken({ resetToken: 'abc' }, 'resetToken')).toBe('abc');
    expect(stateToken({ resetToken: '' }, 'resetToken')).toBeUndefined();
    expect(stateToken({ invite: 3 }, 'invite')).toBeUndefined();
    expect(stateToken(undefined, 'invite')).toBeUndefined();
  });

  it('knows the signed-out pages', () => {
    expect(isAuthPath('/login')).toBe(true);
    expect(isAuthPath('/reset/')).toBe(true);
    expect(isAuthPath('/mail')).toBe(false);
  });
});
