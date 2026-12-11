import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { authRoutes, NotifyRulesPatch, Preferences } from './auth.ts';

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
  'auth.enrollmentEnable': [200, { user: { ...USER, totpEnabled: true }, recoveryCodes: ['abcde-fghjk'] }],
  'auth.logout': [200, { ok: true, endSessionUrl: null }],
  'auth.me': [
    200,
    { user: { ...USER, hasPassword: true, hasLockPin: false, lockPinLength: null, locked: false } },
  ],
  'auth.sessions': [
    200,
    {
      sessions: [
        {
          id: '3f1d0c9b8a7e6d5c4b3a2918f7e6d5c4',
          current: true,
          createdAt: '2026-12-01T08:00:00.000Z',
          lastSeenAt: '2026-12-02T13:00:00.000Z',
          ip: '203.0.113.7',
          userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0',
        },
        {
          id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
          current: false,
          createdAt: '2026-11-28T18:30:00.000Z',
          lastSeenAt: '2026-11-29T07:45:00.000Z',
          ip: null,
          userAgent: null,
        },
      ],
    },
  ],
  'auth.revokeOtherSessions': [200, { ok: true, revoked: 2 }],
  'auth.revokeSession': [400, { error: 'This is the current session: sign out instead' }],
  'auth.browserSessions': [
    200,
    {
      sessions: [
        { id: '3f1d0c9b8a7e6d5c4b3a2918f7e6d5c4', active: true, locked: false, user: USER },
        {
          id: '9a8b7c6d5e4f30211203f4e5d6c7b8a9',
          active: false,
          locked: true,
          user: { ...USER, id: '1b2c3d4e-5f60-4718-8a9b-0c1d2e3f4a5b', username: 'public', isAdmin: false },
        },
      ],
      max: 5,
    },
  ],
  'auth.addBrowserSession': [409, { error: 'Too many users signed in on this browser' }],
  'auth.switchBrowserSession': [200, { user: USER, locked: false }],
  'auth.logoutBrowserSession': [200, { ok: true, wasActive: false }],
  'auth.logoutAllBrowserSessions': [200, { ok: true, count: 2 }],
  'auth.deviceLogin': [
    200,
    {
      token: 'plmd_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG',
      expiresAt: '2027-03-03T08:00:00.000Z',
      device: {
        id: '8a7b6c5d-4e3f-4a1b-9c8d-7e6f5a4b3c2d',
        name: 'Pixel 9',
        platform: 'android',
        createdAt: '2026-12-03T08:00:00.000Z',
        lastUsedAt: '2026-12-03T08:00:00.000Z',
        lastIp: '203.0.113.7',
        current: false,
      },
      user: USER,
    },
  ],
  'auth.deviceEnrollmentSetup': [
    200,
    { secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', qrCode: 'data:image/png;base64,iVBORw0KGgo=' },
  ],
  'auth.deviceEnrollmentEnable': [
    200,
    {
      token: 'plmd_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG',
      expiresAt: '2027-03-03T08:00:00.000Z',
      device: {
        id: '8a7b6c5d-4e3f-4a1b-9c8d-7e6f5a4b3c2d',
        name: 'iPhone',
        platform: 'ios',
        createdAt: '2026-12-03T08:00:00.000Z',
        lastUsedAt: '2026-12-03T08:00:00.000Z',
        lastIp: '203.0.113.7',
        current: false,
      },
      user: { ...USER, totpEnabled: true },
      recoveryCodes: ['a2b3c-d4e5f', 'g6h7j-k8m9n'],
    },
  ],
  'auth.deviceRefresh': [
    200,
    {
      token: 'plmd_GFEDCBAzyxwvutsrqponmlkjihgfedcba9876543210',
      expiresAt: '2027-03-04T08:00:00.000Z',
      device: {
        id: '8a7b6c5d-4e3f-4a1b-9c8d-7e6f5a4b3c2d',
        name: 'Pixel 9',
        platform: 'android',
        createdAt: '2026-12-03T08:00:00.000Z',
        lastUsedAt: '2026-12-04T08:00:00.000Z',
        lastIp: '203.0.113.7',
        current: true,
      },
    },
  ],
  'auth.listDevices': [
    200,
    {
      devices: [
        {
          id: '8a7b6c5d-4e3f-4a1b-9c8d-7e6f5a4b3c2d',
          name: 'iPhone',
          platform: 'ios',
          createdAt: '2026-12-01T08:00:00.000Z',
          lastUsedAt: null,
          lastIp: null,
          current: true,
        },
      ],
    },
  ],
  'auth.revokeDevice': [404, { error: 'Device not found' }],
  'auth.events': [
    200,
    {
      events: [
        {
          id: '41',
          type: 'login_fail',
          at: '2026-12-02T12:00:00.000Z',
          ip: '198.51.100.4',
          userAgent: null,
          success: false,
        },
      ],
    },
  ],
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
      calendarTimezone: 'Europe/Zurich',
      weekStart: 'monday',
      notifyVips: ['boss@example.org'],
      mutedThreads: [{ id: '<a1b2c3@mail.example.test>', subject: 'Weekly sync' }],
      quietHours: {
        enabled: true,
        start: '22:00',
        end: '07:00',
        days: [1, 2, 3, 4, 5],
        timezone: 'Europe/Zurich',
      },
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
  'auth.deletionStatus': [200, { scheduledFor: '2026-12-17T10:00:00.000Z' }],
  'auth.scheduleDeletion': [200, { scheduledFor: '2026-12-17T10:00:00.000Z' }],
  'auth.cancelDeletion': [200, { ok: true }],
  'auth.pushSubscribe': [400, { error: 'Push endpoint must use HTTPS.' }],
  'auth.pushUnsubscribe': [200, OK],
  'totp.setup': [200, QR],
  'totp.enable': [200, { ok: true, recoveryCodes: ['abcde-fghjk'] }],
  'totp.cancel': [200, OK],
  'totp.disable': [403, { error: 'Incorrect password' }],
  'totp.recoveryCodesStatus': [200, { remaining: 8, used: 2, generatedAt: '2026-12-02T09:15:00.000Z' }],
  'totp.recoveryCodes': [
    200,
    {
      codes: [
        'a2b3c-d4e5f',
        'g6h7j-k8m9n',
        'p2q3r-s4t5u',
        'v6w7x-y8z9a',
        'b2c3d-e4f5g',
        'h6j7k-m8n9p',
        'q2r3s-t4u5v',
        'w6x7y-z8a9b',
        'c2d3e-f4g5h',
        'j6k7m-n8p9q',
      ],
    },
  ],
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

  it('keeps every WebAuthn key a browser needs', () => {
    for (const id of ['passkeys.loginOptions', 'passkeys.registrationOptions']) {
      const route = authRoutes.find((r) => r.id === id);
      const schema = (route?.responses as Record<number, { parse(v: unknown): unknown }> | undefined)?.[200];
      const options = { challenge: 'c', rp: { id: 'mail.example.com' }, pubKeyCredParams: [{ alg: -7 }] };
      expect(schema?.parse({ options }), id).toEqual({ options });
    }
    const verify = (
      authRoutes.find((r) => r.id === 'passkeys.loginVerify') as { body?: { parse(v: unknown): unknown } }
    )?.body;
    const response = { id: 'x', rawId: 'x', type: 'public-key', response: { clientDataJSON: 'e30' } };
    expect(verify?.parse({ response })).toEqual({ response });
  });

  it('tells a second-factor answer from a signed-in one', () => {
    const login = authRoutes.find((r) => r.id === 'auth.login');
    const ok = login?.responses[200];
    expect(ok?.safeParse({ user: USER }).success).toBe(true);
    expect(ok?.safeParse({ requiresTOTP: true, deviceTrustAvailable: false }).success).toBe(true);
    expect(ok?.safeParse({ requiresTOTP: true }).success).toBe(false);
  });

  it('types the notification rules of the preferences and of a patch', () => {
    const quiet = { enabled: false, start: '22:00', end: '07:00', days: [0, 6], timezone: 'UTC' };
    expect(Preferences.safeParse({ quietHours: quiet }).success).toBe(true);
    expect(Preferences.safeParse({ quietHours: { ...quiet, start: '7:00' } }).success).toBe(false);
    expect(Preferences.safeParse({ quietHours: { ...quiet, days: [7] } }).success).toBe(false);
    expect(Preferences.safeParse({ mutedThreads: [{ id: '', subject: '' }] }).success).toBe(false);
    expect(
      NotifyRulesPatch.safeParse({ notifyVips: null, mutedThreads: [], quietHours: quiet }).success,
    ).toBe(true);
  });
});
