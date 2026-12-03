import { route } from '@plimail/client';
import type { RequestHandler } from 'msw';
import { me } from '../fixtures.ts';
import { body, fail, mockRoute } from './route.ts';

/** The password the mock account has. */
export const PASSWORD = 'motdepasse';
/** The code the mock accepts for the TOTP setup. */
export const TOTP_CODE = '123456';
const SECRET = 'JBSWY3DPEHPK3PXP';
/** The codes `totp.enable` and `totp.recoveryCodes` hand out. */
export const RECOVERY_CODES = [
  'a1b2c-d3e4f',
  'g5h6j-k7m8n',
  'p9q2r-s3t4u',
  'v5w6x-y7z8a',
  'b2c3d-e4f5g',
  'h6j7k-m8n9p',
  'q2r3s-t4u5v',
  'w6x7y-z8a9b',
  'c2d3e-f4g5h',
  'j6k7m-n8p9q',
];
// A 1x1 PNG, enough for an <img>.
const QR =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

type Passkey = { id: string; name: string; createdAt: string; lastUsedAt: string | null; backedUp: boolean };
type Session = {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  ip: string | null;
  userAgent: string | null;
};

type SecurityEvent = {
  id: string;
  type: string;
  at: string;
  ip: string | null;
  userAgent: null;
  success: boolean;
};

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const uuid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;

function initial() {
  return {
    hasPassword: true,
    totpEnabled: false,
    /** Set once the user turned two-factor on or off, so the app-wide `auth.me` follows. */
    totpTouched: false,
    totpPending: false,
    /** Codes left of the current set, as `totp.recoveryCodesStatus` says. */
    recoveryRemaining: 7,
    /** What `totp.setup` answers as `qrCode`. */
    qrCode: QR,
    /** `false` makes the recovery codes route answer 404. */
    recoveryRoute: true,
    passkeyStatus: { available: true, rpId: 'plimail.test' } as
      | { available: true; rpId: string }
      | { available: false; reason: 'noAppUrl' | 'ip' | 'insecure' },
    passkeys: [
      {
        id: uuid(1),
        name: 'Portable',
        createdAt: ago(40 * 86_400_000),
        lastUsedAt: ago(2 * 3_600_000),
        backedUp: true,
      },
      { id: uuid(2), name: 'Clé USB', createdAt: ago(10 * 86_400_000), lastUsedAt: null, backedUp: false },
    ] as Passkey[],
    devices: [
      {
        id: uuid(11),
        name: 'Pixel 9',
        platform: 'android',
        createdAt: ago(20 * 86_400_000),
        lastUsedAt: ago(2 * 3_600_000),
        lastIp: '198.51.100.7',
        current: false,
      },
    ],
    sessions: [
      {
        id: 's-current',
        current: true,
        createdAt: ago(86_400_000),
        lastSeenAt: ago(10_000),
        ip: '192.0.2.10',
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
      },
      {
        id: 's-phone',
        current: false,
        createdAt: ago(5 * 86_400_000),
        lastSeenAt: ago(3 * 3_600_000),
        ip: '198.51.100.7',
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      },
      {
        id: 's-laptop',
        current: false,
        createdAt: ago(9 * 86_400_000),
        lastSeenAt: ago(2 * 86_400_000),
        ip: null,
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
      },
    ] as Session[],
    events: [
      { id: '3', type: 'login_fail', at: ago(60_000), ip: '203.0.113.9', userAgent: null, success: false },
      {
        id: '2',
        type: 'login_success',
        at: ago(86_400_000),
        ip: '192.0.2.10',
        userAgent: null,
        success: true,
      },
      {
        id: '1',
        type: 'password_changed',
        at: ago(9 * 86_400_000),
        ip: '192.0.2.10',
        userAgent: null,
        success: true,
      },
    ] as SecurityEvent[],
    /** What the mock server received, for the tests to look at. */
    calls: { passkeyOptions: 0, cancelled: 0 },
    lastPasskeyName: null as string | null,
  };
}

/** The state of the mock server; tests change it before rendering. */
export const security = initial();

/** The re-authentication of a second-factor change: password, then a current code while TOTP is on. */
function factorRefusal(given: { password?: string; currentCode?: string }) {
  if (!given.password) return fail(403, 'Enter your current password.', { code: 'reauth_required' });
  if (given.password !== PASSWORD) {
    return fail(403, 'The current password is wrong', { code: 'wrong_password' });
  }
  if (!security.totpEnabled) return null;
  if (!given.currentCode) return fail(403, 'Enter a code.', { code: 'code_required' });
  if (given.currentCode !== TOTP_CODE && !RECOVERY_CODES.includes(given.currentCode)) {
    return fail(403, 'Invalid code', { code: 'wrong_code' });
  }
  return null;
}

export const securityHandlers: RequestHandler[] = [
  mockRoute(route('auth.me'), () => ({
    user: { ...me, hasPassword: security.hasPassword, totpEnabled: security.totpEnabled },
  })),
  mockRoute(route('auth.changePassword'), async ({ request }) => {
    const { currentPassword, newPassword } = await body<{ currentPassword: string; newPassword: string }>(
      request,
    );
    if (!security.hasPassword)
      return fail(400, 'This account signs in without a password', { code: 'no_password' });
    if (currentPassword !== PASSWORD)
      return fail(403, 'The current password is wrong', { code: 'wrong_password' });
    if (newPassword.length < 8) return fail(400, 'Password must be at least 8 characters');
    return { ok: true };
  }),
  mockRoute(route('totp.setup'), () => {
    security.totpPending = true;
    return { secret: SECRET, qrCode: security.qrCode };
  }),
  mockRoute(route('totp.enable'), async ({ request }) => {
    const given = await body<{ code: string; password?: string; currentCode?: string }>(request);
    if (given.code !== TOTP_CODE) return fail(400, 'Invalid code, check your device clock and try again.');
    const refused = factorRefusal(given);
    if (refused) return refused;
    security.totpEnabled = true;
    security.totpTouched = true;
    security.totpPending = false;
    security.recoveryRemaining = RECOVERY_CODES.length;
    return { ok: true, recoveryCodes: RECOVERY_CODES };
  }),
  mockRoute(route('totp.cancel'), () => {
    security.totpPending = false;
    security.calls.cancelled += 1;
    return { ok: true };
  }),
  mockRoute(route('totp.disable'), async ({ request }) => {
    const { password, code } = await body<{ password: string; code?: string }>(request);
    const refused = factorRefusal({ password, currentCode: code });
    if (refused) return refused;
    security.totpEnabled = false;
    security.totpTouched = true;
    return { ok: true };
  }),
  mockRoute(route('totp.recoveryCodesStatus'), () => ({
    remaining: security.recoveryRemaining,
    used: RECOVERY_CODES.length - security.recoveryRemaining,
    generatedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  })),
  mockRoute(route('totp.recoveryCodes'), async ({ request }) => {
    if (!security.recoveryRoute) return fail(404, 'Not found');
    const refused = factorRefusal(await body<{ password?: string; currentCode?: string }>(request));
    if (refused) return refused;
    security.recoveryRemaining = RECOVERY_CODES.length;
    return { codes: RECOVERY_CODES };
  }),
  mockRoute(route('passkeys.status'), () => security.passkeyStatus),
  mockRoute(route('passkeys.list'), () => ({ passkeys: security.passkeys })),
  mockRoute(route('passkeys.registrationOptions'), async ({ request }) => {
    const { password } = await body<{ password: string }>(request);
    if (password !== PASSWORD) return fail(400, 'Incorrect password', { reauth: 'password' });
    security.calls.passkeyOptions += 1;
    return {
      options: {
        challenge: 'Y2hhbGxlbmdl',
        rp: { name: 'Plimail', id: 'plimail.test' },
        user: { id: 'dXNlcg', name: 'noe' },
      },
    };
  }),
  mockRoute(route('passkeys.registrationVerify'), async ({ request }) => {
    const { name } = await body<{ name?: string }>(request);
    security.lastPasskeyName = name ?? null;
    const passkey = {
      id: uuid(10 + security.passkeys.length),
      name: name || 'Passkey',
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      backedUp: false,
    };
    security.passkeys.push(passkey);
    return new Response(JSON.stringify({ passkey }), {
      status: 201,
      headers: { 'content-type': 'application/json' },
    });
  }),
  mockRoute(route('passkeys.rename'), async ({ params, request }) => {
    const { name } = await body<{ name: string }>(request);
    const p = security.passkeys.find((x) => x.id === params.id);
    if (!p) return fail(404, 'Passkey not found');
    p.name = name;
    return { passkey: p };
  }),
  mockRoute(route('passkeys.remove'), async ({ params, request }) => {
    const { password } = await body<{ password: string }>(request);
    if (password !== PASSWORD) return fail(400, 'Incorrect password', { reauth: 'password' });
    const i = security.passkeys.findIndex((x) => x.id === params.id);
    if (i < 0) return fail(404, 'Passkey not found');
    security.passkeys.splice(i, 1);
    return { ok: true };
  }),
  mockRoute(route('auth.sessions'), () => ({ sessions: security.sessions })),
  mockRoute(route('auth.events'), ({ request }) => {
    const url = new URL(request.url);
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 50), 100);
    const before = url.searchParams.get('before');
    const events = security.events
      .filter((e) => !before || e.at < before)
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .slice(0, limit);
    return { events };
  }),
  mockRoute(route('auth.revokeSession'), ({ params }) => {
    const target = security.sessions.find((x) => x.id === params.id);
    if (!target) return fail(404, 'Session not found');
    if (target.current) return fail(400, 'This is the current session');
    security.sessions = security.sessions.filter((x) => x.id !== params.id);
    return { ok: true };
  }),
  mockRoute(route('auth.listDevices'), () => ({ devices: security.devices })),
  mockRoute(route('auth.revokeDevice'), ({ params }) => {
    if (!security.devices.some((d) => d.id === params.id)) return fail(404, 'Device not found');
    security.devices = security.devices.filter((d) => d.id !== params.id);
    return { ok: true };
  }),
  mockRoute(route('auth.revokeOtherSessions'), () => {
    // The server ends the other devices (mobile apps) too.
    const revoked = security.sessions.filter((x) => !x.current).length + security.devices.length;
    security.sessions = security.sessions.filter((x) => x.current);
    security.devices = [];
    return { ok: true, revoked };
  }),
  mockRoute(route('apiTokens.list'), () => ({
    enabled: false,
    reauth: 'password',
    expiryChoices: [],
    maxTokens: 20,
    tokens: [],
  })),
];

/** Puts the mock state back as it was (between tests). */
export function resetSecurityMocks() {
  Object.assign(security, initial());
}
