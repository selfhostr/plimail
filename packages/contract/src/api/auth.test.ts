import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { authRoutes } from './auth.ts';

const ROOT = new URL('../../../../', import.meta.url);

/** GitHub's heading anchor: lower case, punctuation other than `-` and `_` dropped, spaces to `-`. */
function anchors(specPath: string): Set<string> {
  const text = readFileSync(new URL(specPath, ROOT), 'utf8');
  const found = new Set<string>();
  for (const line of text.split('\n')) {
    const m = /^#{1,6} (.+)$/.exec(line);
    if (m?.[1])
      found.add(
        m[1]
          .trim()
          .toLowerCase()
          .replace(/[^\w\- ]/g, '')
          .replace(/ /g, '-'),
      );
  }
  return found;
}

const USER = {
  id: '6f1c2a4e-3b7d-4c1a-9e2f-0a1b2c3d4e5f',
  username: 'rox',
  displayName: null,
  avatar: null,
  isAdmin: true,
  totpEnabled: false,
};
const PASSKEY = {
  id: '0d5e8f7a-1b2c-4d3e-8f9a-b0c1d2e3f4a5',
  name: 'Laptop',
  createdAt: '2026-11-30T09:12:00.000Z',
  lastUsedAt: null,
  backedUp: true,
};
const QR = { secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', qrCode: 'data:image/png;base64,iVBORw0KGgo=' };
const OK = { ok: true };

/** One realistic answer per route, taken from what the old backend sends. */
const examples: Record<string, [number, unknown]> = {
  'auth.register': [200, { user: USER }],
  'auth.login': [200, { requiresEmailOTP: true, emailHint: 'j**e@example.com', deviceTrustAvailable: true }],
  'auth.totpChallenge': [200, { user: { ...USER, totpEnabled: true } }],
  'auth.sendEmailOtp': [200, { ok: true, emailHint: 'j**e@example.com' }],
  'auth.verifyEmailOtp': [401, { error: 'Invalid or expired code' }],
  'auth.enrollmentSetup': [200, QR],
  'auth.enrollmentEnable': [200, { user: { ...USER, totpEnabled: true } }],
  'auth.logout': [200, { ok: true, endSessionUrl: null }],
  'auth.me': [200, { user: { ...USER, hasPassword: true, hasLockPin: false, locked: false } }],
  'auth.lock': [200, OK],
  'auth.unlock': [401, { error: 'Too many attempts', signedOut: true }],
  'auth.setLockPin': [400, { error: 'PIN must be 4 to 6 digits' }],
  'auth.removeLockPin': [403, { error: 'Current PIN is incorrect' }],
  'auth.updateProfile': [200, { ok: true, displayName: 'Rox' }],
  'auth.uploadAvatar': [400, { error: 'Invalid image format' }],
  'auth.deleteAvatar': [200, OK],
  'auth.registrationStatus': [200, { open: false, internalAuthDisabled: false }],
  'auth.validateInvite': [200, { valid: true, email: 'new@example.com' }],
  'auth.getPreferences': [
    200,
    {
      theme: 'selfhostr',
      pageSize: '50',
      sidebarWidth: '240',
      threadedView: true,
      imageWhitelist: { domains: ['example.com'] },
      listSort: { 'all:INBOX': { sort: 'from', dir: 'asc', starredFirst: false } },
      customCss: '.x{}',
      blockRemoteImages: true,
      remoteImages: 'never',
      undoSend: true,
      undoSendDelay: 30,
      shortcutsEnabled: false,
      shortcuts: { archive: 'a' },
      replyDefault: 'replyAll',
      markReadBehavior: 'delay',
      markReadDelay: '3',
    },
  ],
  'auth.patchPreferences': [400, { error: 'undoSend must be a boolean' }],
  'auth.whitelistAdd': [200, OK],
  'auth.getRecoveryEmail': [200, { email: 'old@example.com', pendingEmail: 'new@example.com' }],
  'auth.updateRecoveryEmail': [400, { error: 'Invalid email address' }],
  'auth.recoveryEmailConfirmPage': [400, '<!doctype html><html><body><h1>Link not valid</h1></body></html>'],
  'auth.confirmRecoveryEmail': [
    200,
    '<!doctype html><html><body><h1>Recovery email confirmed</h1></body></html>',
  ],
  'auth.changePassword': [403, { error: 'The current password is wrong', code: 'wrong_password' }],
  'auth.forgotPassword': [200, OK],
  'auth.resetPassword': [400, { error: 'Invalid or expired reset link' }],
  'auth.pushVapidKey': [503, { error: 'Push notifications are not configured on this server.' }],
  'auth.pushSubscribe': [400, { error: 'Push endpoint must use HTTPS.' }],
  'auth.pushUnsubscribe': [200, OK],
  'totp.setup': [200, QR],
  'totp.enable': [200, OK],
  'totp.cancel': [200, OK],
  'totp.disable': [403, { error: 'Incorrect password' }],
  'passkeys.status': [200, { available: false, reason: 'ip' }],
  'passkeys.loginOptions': [
    200,
    {
      options: { challenge: 'q2X9', timeout: 300000, rpId: 'mail.example.com', userVerification: 'required' },
    },
  ],
  'passkeys.loginVerify': [
    400,
    { error: 'This request has expired or was already used. Try again.', code: 'challenge' },
  ],
  'passkeys.list': [200, { passkeys: [PASSKEY] }],
  'passkeys.registrationOptions': [400, { error: 'Incorrect password', reauth: 'password' }],
  'passkeys.registrationVerify': [201, { passkey: PASSKEY }],
  'passkeys.rename': [200, { passkey: { ...PASSKEY, name: 'Phone' } }],
  'passkeys.remove': [404, { error: 'Passkey not found' }],
  'oidc.providers': [200, { providers: [] }],
  'oidc.identities': [200, { identities: [] }],
  'oidc.linkConfirm': [400, { error: 'Single sign-on is not available on this server.' }],
  'oidc.unlinkIdentity': [404, { error: 'Identity not found' }],
};

describe('authRoutes', () => {
  it('has unique ids', () => {
    const ids = authRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('points every route at an existing anchor of its spec', () => {
    for (const route of authRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file, route.id).toBe('specs/api/auth.md');
      expect(anchors(file as string).has(anchor as string), route.spec).toBe(true);
    }
  });

  it('accepts a realistic answer for every route', () => {
    for (const route of authRoutes) {
      const example = examples[route.id];
      expect(example, route.id).toBeDefined();
      const [status, body] = example as [number, unknown];
      const schema = (route.responses as Record<number, { safeParse(v: unknown): { success: boolean } }>)[
        status
      ];
      expect(schema, `${route.id} ${status}`).toBeDefined();
      expect(schema?.safeParse(body).success, route.id).toBe(true);
    }
  });

  it('tells a second-factor answer from a signed-in one', () => {
    const login = authRoutes.find((r) => r.id === 'auth.login');
    const ok = login?.responses[200];
    expect(ok?.safeParse({ user: USER }).success).toBe(true);
    expect(ok?.safeParse({ requiresTOTP: true, deviceTrustAvailable: false }).success).toBe(true);
    expect(ok?.safeParse({ requiresTOTP: true }).success).toBe(false);
  });
});
