// Route tests that never need a row from the database (emptyDb answers every query with
// nothing). The flows that need real rows are in test/auth.db.test.ts, against the lab Postgres.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BCRYPT_MAX_QUEUE, configureBcryptPool } from '../auth/bcryptPool.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../testing.ts';
import { maskEmail } from './auth.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };
const USER = '0f8fad5b-d9cb-469f-a165-70867728950e';

function build(config = {}) {
  const deps = createTestDeps(config);
  deps.users.add(USER);
  return createTestApp(deps);
}

const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { ...XRW, ...headers },
  body: JSON.stringify(body),
});

describe('maskEmail', () => {
  it('keeps the first and last character of the local part', () => {
    expect(maskEmail('jdoe@example.com')).toBe('j**e@example.com');
    expect(maskEmail('abcdefghij@x.io')).toBe('a****j@x.io');
    expect(maskEmail('ab@x.io')).toBe('a*@x.io');
  });
});

describe('sign-in', () => {
  it('asks for both fields', async () => {
    const { app } = build();
    const res = await app.request('/api/auth/login', post({ username: 'a' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Username and password required' });
  });

  it('answers 429 with Retry-After, not 401, while the bcrypt queue is full', async () => {
    const { app } = build();
    configureBcryptPool({ maxQueue: 0 });
    try {
      const res = await app.request('/api/auth/login', post({ username: 'nobody', password: 'whatever!' }));
      expect(res.status).toBe(429);
      expect(res.headers.get('retry-after')).toBe('5');
    } finally {
      configureBcryptPool({ maxQueue: BCRYPT_MAX_QUEUE });
    }
    const after = await app.request('/api/auth/login', post({ username: 'nobody', password: 'whatever!' }));
    expect(after.status).toBe(401);
  });

  it('answers 401 for an unknown user, and the 11th attempt from an address is 429', async () => {
    const { app } = build();
    const headers = { 'X-Forwarded-For': '198.51.100.9' };
    for (let i = 0; i < 10; i++) {
      const res = await app.request(
        '/api/auth/login',
        post({ username: 'nobody', password: 'whatever!' }, headers),
      );
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'Invalid credentials' });
    }
    const limited = await app.request('/api/auth/login', post({ username: 'x', password: 'y' }, headers));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // Another address still has its budget: the limit is per client, from the right of X-Forwarded-For.
    const other = await app.request(
      '/api/auth/login',
      post(
        { username: 'nobody', password: 'whatever!' },
        { 'X-Forwarded-For': '198.51.100.9, 198.51.100.10' },
      ),
    );
    expect(other.status).toBe(401);
  });

  it('sets no cookie when nothing is signed in', async () => {
    const { app } = build();
    const res = await app.request('/api/auth/login', post({ username: 'nobody', password: 'whatever!' }));
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('refuses the second-factor steps without a pending sign-in', async () => {
    const { app } = build();
    for (const [path, error] of [
      ['/api/auth/2fa/challenge', 'No pending authentication'],
      ['/api/auth/2fa/verify-email-otp', 'No pending authentication'],
      ['/api/auth/2fa/send-email-otp', 'No pending authentication'],
      ['/api/auth/2fa/enrollment/enable', 'No pending enrollment'],
    ] as const) {
      const res = await app.request(path, post({ code: '000000' }));
      expect(res.status, path).toBe(400);
      expect(await res.json()).toEqual({ error });
    }
    const setup = await app.request('/api/auth/2fa/enrollment/setup');
    expect(await setup.json()).toEqual({ error: 'No pending enrollment' });
    const noCode = await app.request('/api/auth/2fa/challenge', post({}));
    expect(await noCode.json()).toEqual({ error: 'Code required' });
  });

  it('times out a pending sign-in and forgets it', async () => {
    const { app, deps } = build();
    const cookie = await loginCookie(
      deps,
      { pendingUserId: USER, pendingTOTPExpiry: Date.now() - 1 },
      'pending',
    );
    const res = await app.request('/api/auth/2fa/challenge', post({ code: '123456' }, { Cookie: cookie }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Authentication timed out. Please log in again.' });
    expect((await deps.sessions.get('pending'))?.data.pendingUserId).toBeUndefined();
  });

  it('limits second-factor attempts to 5 per pending user', async () => {
    const { app, deps } = build();
    const cookie = await loginCookie(deps, { pendingUserId: USER, pendingTOTPExpiry: Date.now() + 60_000 });
    for (let i = 0; i < 5; i++) {
      const res = await app.request('/api/auth/2fa/challenge', post({ code: '123456' }, { Cookie: cookie }));
      expect(res.status).toBe(401); // the user row is not there: "Authentication failed"
    }
    const res = await app.request('/api/auth/2fa/challenge', post({ code: '123456' }, { Cookie: cookie }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'Too many attempts. Please log in again.' });
  });

  it('answers the registration status and an unknown invite from the settings', async () => {
    const { app } = build();
    expect(await jsonOf(await app.request('/api/auth/registration-status'))).toEqual({
      open: false,
      internalAuthDisabled: false,
    });
    const invite = await app.request('/api/auth/invite/nope');
    expect(invite.status).toBe(404);
  });
});

describe('session routes', () => {
  it('locks, closes the session sockets after saving, and unlock needs a PIN', async () => {
    const { app, deps } = build();
    const closed: string[] = [];
    deps.hub.closeSession = (id, reason) => {
      closed.push(`${id}:${reason}:${deps.sessions.sessions.get(id)?.data.locked}`);
    };
    const cookie = await loginCookie(deps, { userId: USER }, 'sid');
    const lock = await app.request('/api/auth/lock', post({}, { Cookie: cookie }));
    expect(lock.status).toBe(200);
    expect(closed).toEqual(['sid:Locked:true']);
    const blocked = await app.request('/api/auth/preferences', { headers: { Cookie: cookie } });
    expect(blocked.status).toBe(423);
    const unlock = await app.request('/api/auth/unlock', post({ pin: '' }, { Cookie: cookie }));
    expect(await unlock.json()).toEqual({ error: 'PIN required' });
  });

  it('logs out: session gone, both cookies cleared, sockets closed, accounts stopped', async () => {
    const { app, deps } = build();
    const closed: string[] = [];
    deps.hub.closeSession = (id, reason) => void closed.push(`${id}:${reason}`);
    const cookie = await loginCookie(deps, { userId: USER }, 'sid');
    const res = await app.request('/api/auth/logout', post({}, { Cookie: `${cookie}; mf_td=abc` }));
    expect(await res.json()).toEqual({ ok: true, endSessionUrl: null });
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith('connect.sid=;'))).toBe(true);
    expect(cookies.some((c) => c.startsWith('mf_td=;'))).toBe(true);
    // The cache only: what to keep of the browser's storage is the page's to say.
    expect(res.headers.get('Clear-Site-Data')).toBe('"cache"');
    expect(deps.sessions.sessions.has('sid')).toBe(false);
    expect(closed).toEqual(['sid:Unauthorized']);
    expect(deps.auth.mail.disconnected).toEqual([USER]);
  });

  it('logout works signed out', async () => {
    const { app } = build();
    const res = await app.request('/api/auth/logout', { method: 'POST', headers: XRW });
    expect(res.status).toBe(200);
  });

  it('answers the effective frontend preferences and checks the new keys (#49)', async () => {
    const { app, deps } = build();
    const Cookie = await loginCookie(deps, { userId: USER });
    const res = await app.request('/api/auth/preferences', { headers: { Cookie } });
    expect(await res.json()).toEqual({
      blockRemoteImages: true,
      remoteImages: 'ask',
      remoteImagesKnown: true,
      undoSend: true,
      undoSendDelay: 10,
      shortcutsEnabled: true,
      undoNotices: true,
      replyDefault: 'reply',
      markReadBehavior: 'immediate',
      markReadDelay: '1',
      groupByConversation: false,
      workingHours: { start: 8, end: 18 },
      eventReminderMinutes: 60,
    });
    const patch = await app.request('/api/auth/preferences', {
      method: 'PATCH',
      headers: { ...XRW, Cookie },
      body: JSON.stringify({ undoSendDelay: 15 }),
    });
    expect(patch.status).toBe(400);
    expect(await patch.json()).toEqual({ error: 'undoSendDelay must be 0, 5, 10 or 30' });
  });

  it('checks the notification rules of a preferences patch (#49)', async () => {
    const { app, deps } = build();
    const Cookie = await loginCookie(deps, { userId: USER });
    const patch = (body: unknown) =>
      app.request('/api/auth/preferences', {
        method: 'PATCH',
        headers: { ...XRW, Cookie },
        body: JSON.stringify(body),
      });
    const quietHours = { enabled: true, start: '22:00', end: '07:00', days: [5], timezone: 'Europe/Zurich' };
    const ok = await patch({
      notifyVips: ['Boss@example.org'],
      mutedThreads: [{ id: 't', subject: 's' }],
      quietHours,
    });
    expect(ok.status).toBe(200);
    const bad = await patch({ quietHours: { ...quietHours, timezone: '+01:00' } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'quietHours must be { enabled, start, end, days, timezone }' });
  });

  it('checks the profile, avatar, PIN and preference bodies with the spec messages', async () => {
    const { app, deps } = build();
    const Cookie = await loginCookie(deps, { userId: USER });
    const call = async (method: string, path: string, body: unknown) =>
      jsonOf(await app.request(path, { method, headers: { ...XRW, Cookie }, body: JSON.stringify(body) }));
    expect(await call('PATCH', '/api/auth/profile', {})).toEqual({ error: 'Nothing to update' });
    expect(await call('POST', '/api/auth/avatar', { avatar: 5 })).toEqual({ error: 'Invalid avatar' });
    expect(await call('POST', '/api/auth/avatar', { avatar: 'data:text/html;base64,AA' })).toEqual({
      error: 'Invalid image format',
    });
    expect(
      await call('POST', '/api/auth/avatar', { avatar: `data:image/png;base64,${'A'.repeat(524288)}` }),
    ).toEqual({
      error: 'Image too large',
    });
    expect(await call('POST', '/api/auth/lock-pin', { pin: '12a4' })).toEqual({
      error: 'PIN must be 4 to 6 digits',
    });
    expect(await call('PATCH', '/api/auth/preferences', { undoSend: 1 })).toEqual({
      error: 'undoSend must be a boolean',
    });
    expect(
      await call('POST', '/api/auth/preferences/whitelist-add', { type: 'domain', value: 'nodot' }),
    ).toEqual({
      error: 'Invalid domain format',
    });
    expect(await call('PATCH', '/api/auth/profile/recovery-email', {})).toEqual({ error: 'email required' });
    expect(await call('POST', '/api/auth/password', { newPassword: 'x' })).toEqual({
      error: 'currentPassword is required',
    });
  });

  it('checks push subscriptions', async () => {
    const { app, deps } = build();
    const Cookie = await loginCookie(deps, { userId: USER });
    const sub = async (endpoint: string) =>
      jsonOf(
        await app.request(
          '/api/auth/push/subscribe',
          post({ endpoint, keys: { p256dh: 'k', auth: 'a' } }, { Cookie }),
        ),
      );
    expect(await sub('not a url')).toEqual({ error: 'Push endpoint is not a valid URL.' });
    expect(await sub('http://push.example.com/x')).toEqual({ error: 'Push endpoint must use HTTPS.' });
    expect(await sub('https://127.0.0.1/x')).toEqual({ error: 'Push endpoint host is not allowed.' });
    expect(await sub(`https://push.example.com/${'x'.repeat(2048)}`)).toEqual({
      error: 'Push subscription is too long.',
    });
    // One that passes is stored with its sign-in: pushSignIn.test.ts, on a real database.
    const vapid = await app.request('/api/auth/push/vapid-key', { headers: { Cookie } });
    expect(vapid.status).toBe(503);
  });
});

describe('totp settings', () => {
  it('sets up a secret in the session and refuses a wrong code', async () => {
    const { app, deps } = build();
    const Cookie = await loginCookie(deps, { userId: USER }, 'sid');
    const setup = await jsonOf(await app.request('/api/totp/setup', { headers: { Cookie } }));
    expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(deps.sessions.sessions.get('sid')?.data.pendingTOTPSecret).toBe(setup.secret);
    const wrong = await app.request('/api/totp/enable', post({ code: '000000' }, { Cookie }));
    expect(await wrong.json()).toEqual({ error: 'Invalid code, check your device clock and try again.' });
    await app.request('/api/totp/cancel', post({}, { Cookie }));
    expect(deps.sessions.sessions.get('sid')?.data.pendingTOTPSecret).toBeUndefined();
    const none = await app.request('/api/totp/enable', post({ code: '000000' }, { Cookie }));
    expect(await none.json()).toEqual({ error: 'No pending setup found. Start over.' });
  });

  it('allows 5 enable or disable attempts per 15 minutes', async () => {
    const { app, deps } = build();
    const Cookie = await loginCookie(deps, { userId: USER });
    for (let i = 0; i < 5; i++) await app.request('/api/totp/disable', post({}, { Cookie }));
    const res = await app.request('/api/totp/disable', post({}, { Cookie }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'Too many attempts. Try again later.' });
  });

  it('allows 10 new secrets per 15 minutes (each rewrites the session)', async () => {
    const { app, deps } = build();
    const Cookie = await loginCookie(deps, { userId: USER });
    for (let i = 0; i < 10; i++) {
      expect((await app.request('/api/totp/setup', { headers: { Cookie } })).status).toBe(200);
    }
    const res = await app.request('/api/totp/setup', { headers: { Cookie } });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(await res.json()).toEqual({ error: 'Too many attempts. Try again later.' });
  });
});

describe('passkeys', () => {
  it('reports availability from APP_URL', async () => {
    const { app } = build({ appUrl: 'https://mail.example.com' });
    expect(await jsonOf(await app.request('/api/passkeys/status'))).toEqual({
      available: true,
      rpId: 'mail.example.com',
    });
    const { app: ip } = build({ appUrl: 'https://192.0.2.1' });
    expect(await jsonOf(await ip.request('/api/passkeys/status'))).toEqual({
      available: false,
      reason: 'ip',
    });
  });

  it('keeps the login challenge in the session and accepts it once', async () => {
    const { app } = build({ appUrl: 'https://mail.example.com' });
    const opts = await app.request('/api/passkeys/login/options', { method: 'POST', headers: XRW });
    const body = await jsonOf(opts);
    expect(body.options.rpId).toBe('mail.example.com');
    expect(body.options.userVerification).toBe('required');
    const cookie = (opts.headers.get('set-cookie') ?? '').split(';')[0] as string;
    const verify = () =>
      app.request(
        '/api/passkeys/login/verify',
        post({ response: { id: 'unknown', response: {} } }, { Cookie: cookie }),
      );
    expect((await verify()).status).toBe(401); // unknown credential, after the challenge was taken
    expect(await (await verify()).json()).toEqual({
      error: 'This request has expired or was already used. Try again.',
      code: 'challenge',
    });
  });

  it('refuses a body without a response', async () => {
    const { app } = build({ appUrl: 'https://mail.example.com' });
    const res = await app.request('/api/passkeys/login/verify', post({}));
    expect(await res.json()).toEqual({ error: 'Passkey response required' });
  });

  it('answers 404 for a passkey id that is not a uuid', async () => {
    const { app, deps } = build();
    const Cookie = await loginCookie(deps, { userId: USER });
    const res = await app.request('/api/passkeys/nope', {
      method: 'PATCH',
      headers: { ...XRW, Cookie },
      body: '{"name":"x"}',
    });
    expect(res.status).toBe(404);
  });
});

describe('single sign-on (V1.1)', () => {
  it('answers empty', async () => {
    const { app, deps } = build();
    const Cookie = await loginCookie(deps, { userId: USER });
    expect(await jsonOf(await app.request('/api/auth/oidc/providers'))).toEqual({ providers: [] });
    expect(await jsonOf(await app.request('/api/auth/oidc/identities', { headers: { Cookie } }))).toEqual({
      identities: [],
    });
    const link = await app.request('/api/auth/oidc/link-confirm', post({ password: 'x' }, { Cookie }));
    expect(link.status).toBe(400);
  });
});

describe('admin users', () => {
  it('refuses a non-uuid id and a non-admin', async () => {
    const { app, deps } = build();
    deps.users.add('a1a1a1a1-0000-4000-8000-000000000001', true);
    const admin = await loginCookie(deps, { userId: 'a1a1a1a1-0000-4000-8000-000000000001' });
    const res = await app.request('/api/admin/users/nope', {
      method: 'DELETE',
      headers: { ...XRW, Cookie: admin },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid id' });
    const self = await app.request('/api/admin/users/a1a1a1a1-0000-4000-8000-000000000001', {
      method: 'DELETE',
      headers: { ...XRW, Cookie: admin },
    });
    expect(await self.json()).toEqual({ error: 'Cannot delete your own account' });
    const user = await loginCookie(deps, { userId: USER });
    const forbidden = await app.request('/api/admin/users', { headers: { Cookie: user } });
    expect(forbidden.status).toBe(403);
  });
});

describe('SMTP_DISABLED', () => {
  afterEach(() => vi.unstubAllEnvs());
  const OFF = { error: 'Sending mail is turned off on this server (SMTP_DISABLED).', code: 'smtp_disabled' };

  it('forgot-password answers 503 for every address, before looking it up', async () => {
    const { app, deps } = build();
    vi.stubEnv('SMTP_DISABLED', '1');
    const res = await app.request('/api/auth/forgot-password', post({ email: 'alice@example.com' }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(OFF);
    expect(deps.auth.mailer.sent).toEqual([]);
  });

  it('send-email-otp answers 503 to a pending sign-in', async () => {
    const { app, deps } = build();
    const cookie = await loginCookie(deps, {
      pendingUserId: USER,
      pendingTOTPExpiry: Date.now() + 60_000,
      pendingMethod: 'email',
    });
    vi.stubEnv('SMTP_DISABLED', '1');
    const res = await app.request('/api/auth/2fa/send-email-otp', post({}, { Cookie: cookie }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(OFF);
    expect(deps.auth.mailer.sent).toEqual([]);
  });
});

describe('preferences and the categories', () => {
  it('tells the engine to read the switch again when categorizationEnabled changes', async () => {
    const deps = createTestDeps();
    deps.users.add(USER);
    const { app } = createTestApp(deps);
    const cookie = await loginCookie(deps, { userId: USER });
    const patch = (body: unknown) =>
      app.request('/api/auth/preferences', {
        method: 'PATCH',
        headers: { ...XRW, cookie },
        body: JSON.stringify(body),
      });
    const invalidated = () => deps.engine.calls.filter((c) => c.method === 'invalidateCategories');
    expect((await patch({ undoSend: true })).status).toBe(200);
    expect(invalidated()).toEqual([]);
    expect((await patch({ categorizationEnabled: true })).status).toBe(200);
    expect(invalidated()).toEqual([{ method: 'invalidateCategories', args: [USER] }]);
  });
});
