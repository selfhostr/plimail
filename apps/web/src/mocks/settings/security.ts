import { route } from '@plimail/client';
import { HttpResponse, type RequestHandler } from 'msw';
import { adminMock } from '../admin.ts';
import { me } from '../fixtures.ts';
import { body, fail, mockRoute } from './route.ts';

/** The password the mock account has. */
export const PASSWORD = 'motdepasse';
/** What the mock's `apiTokens.create` hands out, once. */
export const API_TOKEN = `plm_${'Mk'.repeat(21)}x`;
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

type ApiToken = {
  id: string;
  name: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  expired: boolean;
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
    /** `auth.me` says the user is an admin (the switch of the API tokens shows). */
    isAdmin: true,
    hasPassword: true,
    password: PASSWORD,
    totpEnabled: false,
    /** Set once the user turned two-factor on or off, so the app-wide `auth.me` follows. */
    totpTouched: false,
    totpPending: false,
    /** A passkey confirmed who is there (`passkeys.confirmVerify`). */
    confirmed: false,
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
    stillActing: [] as {
      kind: 'forward' | 'public_link' | 'reply_to' | 'assistant';
      name: string;
      target: string | null;
    }[],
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
    apiTokens: [] as ApiToken[],
    /** `auth.getRecoveryEmail`: the active address, and the one waiting for its link. */
    recoveryEmail: null as string | null,
    pendingEmail: null as string | null,
    /** The server cannot send mail (`smtp_disabled`), or answers that the confirmation mail failed (`500`). */
    mailOff: false,
    mailBroken: false,
    /** `true`: five links an hour are used up. */
    linksUsedUp: false,
    /** The addresses a confirmation link was sent to, in order. */
    links: [] as string[],
    /** What the mock server received, for the tests to look at. */
    calls: { passkeyOptions: 0, cancelled: 0 },
    lastPasskeyName: null as string | null,
  };
}

/** The state of the mock server; tests change it before rendering. */
export const security = initial();

export const securityHandlers: RequestHandler[] = [
  mockRoute(route('auth.me'), () => ({
    user: {
      ...me,
      isAdmin: security.isAdmin,
      hasPassword: security.hasPassword,
      totpEnabled: security.totpEnabled,
    },
  })),
  mockRoute(route('auth.changePassword'), async ({ request }) => {
    const { currentPassword, newPassword } = await body<{ currentPassword: string; newPassword: string }>(
      request,
    );
    if (!security.hasPassword)
      return fail(400, 'This account signs in without a password', { code: 'no_password' });
    if (currentPassword !== security.password)
      return fail(403, 'The current password is wrong', { code: 'wrong_password' });
    if (newPassword.length < 8) return fail(400, 'Password must be at least 8 characters');
    security.password = newPassword;
    return { ok: true };
  }),
  mockRoute(route('auth.getRecoveryEmail'), () => ({
    email: security.recoveryEmail,
    pendingEmail: security.pendingEmail,
    canSend: !security.mailOff,
  })),
  // As apps/api/src/routes/auth.ts: removal and the active address again apply at once (and drop a pending
  // change); any other address needs the password or a confirmation, then a link that the person opens.
  mockRoute(route('auth.updateRecoveryEmail'), async ({ request }) => {
    const { email: given, currentPassword } = await body<{ email: string | null; currentPassword?: string }>(
      request,
    );
    const email = given?.trim().toLowerCase() || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400, 'Invalid email address');
    if (email !== security.recoveryEmail) {
      if (!currentPassword) {
        if (!security.confirmed)
          return fail(403, 'Enter your current password to change the recovery email.', {
            code: 'reauth_required',
          });
      } else if (!security.hasPassword) {
        return fail(400, 'This account signs in without a password', { code: 'no_password' });
      } else if (currentPassword !== security.password) {
        return fail(403, 'The current password is wrong', { code: 'wrong_password' });
      }
    }
    if (!email || email === security.recoveryEmail) {
      security.recoveryEmail = email;
      security.pendingEmail = null;
      return { ok: true };
    }
    if (security.mailOff) return fail(503, 'Email sending is disabled', { code: 'smtp_disabled' });
    if (security.linksUsedUp) return fail(429, 'Too many recovery email changes. Try again later.');
    if (security.mailBroken) return fail(500, 'The confirmation email could not be sent.');
    security.pendingEmail = email;
    security.links.push(email);
    return { ok: true };
  }),
  mockRoute(route('totp.setup'), () => {
    security.totpPending = true;
    return { secret: SECRET, qrCode: security.qrCode };
  }),
  mockRoute(route('totp.enable'), async ({ request }) => {
    const { code, password } = await body<{ code: string; password?: string }>(request);
    if (code !== TOTP_CODE) return fail(400, 'Invalid code, check your device clock and try again.');
    if (!password && !security.confirmed)
      return fail(403, 'Enter your current password to turn on two-factor authentication.', {
        code: 'reauth_required',
      });
    if (password && password !== PASSWORD)
      return fail(403, 'The current password is wrong', { code: 'wrong_password' });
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
    if (password !== PASSWORD) return fail(403, 'Incorrect password');
    if (!code) return fail(400, 'Code required');
    if (code !== TOTP_CODE && !RECOVERY_CODES.includes(code)) return fail(403, 'Invalid code');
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
    const { password } = await body<{ password: string }>(request);
    if (password !== PASSWORD) return fail(403, 'Incorrect password');
    security.recoveryRemaining = RECOVERY_CODES.length;
    return { codes: RECOVERY_CODES };
  }),
  mockRoute(route('passkeys.status'), () => security.passkeyStatus),
  mockRoute(route('passkeys.list'), () => ({ passkeys: security.passkeys })),
  mockRoute(route('passkeys.confirmOptions'), () => ({ options: { challenge: 'Y2hhbGxlbmdl' } })),
  mockRoute(route('passkeys.confirmVerify'), () => {
    security.confirmed = true;
    const confirmedUntil = new Date(Date.now() + 5 * 60_000).toISOString();
    adminMock.confirmedUntil = confirmedUntil;
    return { confirmedUntil };
  }),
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
    if (password !== security.password) return fail(400, 'Incorrect password', { reauth: 'password' });
    const i = security.passkeys.findIndex((x) => x.id === params.id);
    if (i < 0) return fail(404, 'Passkey not found');
    security.passkeys.splice(i, 1);
    return { ok: true };
  }),
  mockRoute(route('auth.sessions'), () => ({ sessions: security.sessions })),
  mockRoute(route('auth.stillActing'), () => ({
    items: (globalThis as { __mockStillActing?: boolean }).__mockStillActing
      ? [
          { kind: 'forward' as const, name: 'Copie', target: 'ailleurs@exemple.test' },
          { kind: 'public_link' as const, name: 'Famille', target: null },
        ]
      : security.stillActing,
  })),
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
  // The switch is the admin setting `api_tokens_enabled` (mocks/admin.ts), off as on a new server.
  mockRoute(route('apiTokens.list'), () => ({
    enabled: adminMock.settings.api_tokens_enabled === 'true',
    reauth: security.totpEnabled ? 'totp' : 'password',
    expiryChoices: [7, 30, 90, 365],
    maxTokens: 20,
    tokens: security.apiTokens,
  })),
  mockRoute(route('apiTokens.create'), async ({ request }) => {
    if (adminMock.settings.api_tokens_enabled !== 'true') {
      return fail(403, 'API tokens are turned off on this server', { code: 'tokens_off' });
    }
    const b = await body<{
      name: string;
      scopes: string[];
      expiresInDays: number;
      password?: string;
      totpCode?: string;
    }>(request);
    if (security.totpEnabled && b.totpCode !== TOTP_CODE) {
      return fail(400, 'Confirm with your current two-factor code', { code: 'wrong_code', reauth: 'totp' });
    }
    if (!security.totpEnabled && b.password !== PASSWORD) {
      return fail(400, 'Incorrect password', { code: 'wrong_password', reauth: 'password' });
    }
    const now = Date.now();
    const apiToken: ApiToken = {
      id: uuid(70 + security.apiTokens.length),
      name: b.name,
      scopes: b.scopes,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + b.expiresInDays * 86_400_000).toISOString(),
      lastUsedAt: null,
      lastUsedIp: null,
      expired: false,
    };
    security.apiTokens = [apiToken, ...security.apiTokens];
    return HttpResponse.json({ token: API_TOKEN, apiToken }, { status: 201 });
  }),
  mockRoute(route('apiTokens.revoke'), ({ params }) => {
    if (!security.apiTokens.some((x) => x.id === params.id)) return fail(404, 'API token not found');
    security.apiTokens = security.apiTokens.filter((x) => x.id !== params.id);
    return { ok: true };
  }),
];

/** Puts the mock state back as it was (between tests). */
export function resetSecurityMocks() {
  Object.assign(security, initial());
  delete adminMock.settings.api_tokens_enabled;
}
