// The refusals of the CSRF guard and of the QR sign-in and device login routes leave a warn line in the log:
// method, path (no query, QR ids masked), status, error code, user agent. Never a token, cookie or body.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiLogger } from './logging.ts';
import { REFUSALS_PER_MINUTE } from './refusalLog.ts';
import { registerSystemRoutes } from './routes/system.ts';
import { createTestApp, createTestDeps } from './testing.ts';

const UA = 'PlimailApp/1.0 (Android 15)';
const SECRET = 'Zm9vYmFyYmF6cXV4c2VjcmV0dG9rZW4tc2hvdWxkLW5vdA';
const CODE = 'A'.repeat(43);

/** An app whose log lines land in `lines` (parsed), with the full route set or a few raw routes. */
function build(full = false) {
  const lines: Array<Record<string, unknown>> = [];
  const raw: string[] = [];
  const deps = createTestDeps();
  (deps as { log: unknown }).log = createApiLogger(
    { logLevel: 'info' },
    {
      write: (s) => {
        raw.push(s);
        lines.push(JSON.parse(s));
      },
    },
  );
  const { app } = createTestApp(deps, full ? {} : { routes: [registerSystemRoutes] });
  if (!full) {
    app.post('/api/echo', (c) => c.json({ ok: true }));
    app.post('/api/auth/qr/pairings/exchange', (c) => c.json({ ok: true }));
    app.post('/api/auth/qr/logins/:id/approve', (c) =>
      c.json({ error: 'Nothing to approve', code: 'not_claimed' }, 409),
    );
  }
  const warns = () => lines.filter((l) => l.level === 'warn');
  return { app, warns, raw, lines };
}

const secretHeaders = {
  'User-Agent': UA,
  Cookie: `plimail.sid=${SECRET}`,
  Authorization: `Bearer ${SECRET}`,
};

afterEach(() => {
  vi.useRealTimers();
});

describe('refusal logs', () => {
  it('logs a CSRF 403 with the user agent, without query, cookie, token or body', async () => {
    const { app, warns, raw } = build();
    const res = await app.request(`/api/echo?token=${SECRET}`, {
      method: 'POST',
      headers: { 'User-Agent': UA, Cookie: `plimail.sid=${SECRET}` },
      body: JSON.stringify({ password: SECRET }),
    });
    expect(res.status).toBe(403);
    expect(warns()).toHaveLength(1);
    expect(warns()[0]).toMatchObject({
      msg: 'csrf header missing',
      method: 'POST',
      path: '/api/echo',
      status: 403,
      userAgent: UA,
    });
    expect(raw.join('')).not.toContain(SECRET);
  });

  it('logs a CSRF 403 on a QR route once', async () => {
    const { app, warns } = build();
    const res = await app.request('/api/auth/qr/pairings/exchange', {
      method: 'POST',
      headers: { 'User-Agent': UA },
    });
    expect(res.status).toBe(403);
    expect(warns()).toHaveLength(1);
    expect(warns()[0]).toMatchObject({
      msg: 'auth route refused',
      path: '/api/auth/qr/pairings/exchange',
      status: 403,
    });
  });

  it('logs a QR 4xx with its code and the id masked', async () => {
    const { app, warns, raw } = build();
    const res = await app.request(`/api/auth/qr/logins/${SECRET}/approve?x=${SECRET}`, {
      method: 'POST',
      headers: { ...secretHeaders, 'X-Requested-With': 'Plimail' },
    });
    expect(res.status).toBe(409);
    expect(warns()).toEqual([
      expect.objectContaining({
        msg: 'auth route refused',
        method: 'POST',
        path: '/api/auth/qr/logins/:id/approve',
        status: 409,
        code: 'not_claimed',
        userAgent: UA,
      }),
    ]);
    expect(raw.join('')).not.toContain(SECRET);
  });

  it('logs a refused QR claim (the real route), never the pairing code', async () => {
    const { app, warns, raw } = build(true);
    const res = await app.request('/api/auth/qr/pairings/claim', {
      method: 'POST',
      headers: { ...secretHeaders, 'X-Requested-With': 'PlimailApp', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: CODE,
        codeChallenge: 'C'.repeat(43),
        deviceName: 'Pixel 9',
        platform: 'android',
      }),
    });
    expect(res.status).toBe(404);
    expect(warns()).toEqual([
      expect.objectContaining({
        msg: 'auth route refused',
        path: '/api/auth/qr/pairings/claim',
        status: 404,
        code: 'expired',
        userAgent: UA,
      }),
    ]);
    expect(raw.join('')).not.toContain(SECRET);
    expect(raw.join('')).not.toContain(CODE);
  });

  it('logs a refused device login', async () => {
    const { app, warns } = build(true);
    const res = await app.request('/api/auth/device-login', {
      method: 'POST',
      headers: { 'User-Agent': UA, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(400);
    expect(warns()).toEqual([
      expect.objectContaining({ path: '/api/auth/device-login', status: 400, userAgent: UA }),
    ]);
  });

  it('logs nothing on success', async () => {
    const { app, warns } = build();
    const xrw = { 'X-Requested-With': 'Plimail', 'User-Agent': UA };
    expect((await app.request('/api/echo', { method: 'POST', headers: xrw })).status).toBe(200);
    expect(
      (await app.request('/api/auth/qr/pairings/exchange', { method: 'POST', headers: xrw })).status,
    ).toBe(200);
    expect(warns()).toEqual([]);
  });

  it('logs the route template, never the token of /api/s/:token/reply or /api/auth/invite/:token', async () => {
    const { app, warns, raw } = build(true);
    for (const path of [
      `/api/s/${SECRET}/reply`,
      `/api/auth/invite/${SECRET}`,
      '/api/auth/invite/abc123def',
    ]) {
      const res = await app.request(`${path}?k=${SECRET}`, { method: 'POST', headers: { 'User-Agent': UA } });
      expect(res.status).toBe(403);
    }
    expect(warns().map((l) => l.path)).toEqual([
      '/api/s/:token/reply',
      '/api/auth/invite/:redacted',
      '/api/auth/invite/:redacted',
    ]);
    expect(raw.join('')).not.toContain(SECRET);
    expect(raw.join('')).not.toContain('abc123def');
  });

  it('keeps at most a few lines per address and minute, then one line with the dropped count', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-17T10:00:00Z'));
    const { app, warns } = build();
    const hit = (ip: string) =>
      app.request('/api/echo', { method: 'POST', headers: { 'User-Agent': UA, 'X-Forwarded-For': ip } });
    for (let i = 0; i < REFUSALS_PER_MINUTE + 5; i++) await hit('203.0.113.7');
    await hit('203.0.113.8');
    expect(warns().filter((l) => l.msg === 'csrf header missing')).toHaveLength(REFUSALS_PER_MINUTE + 1);
    expect(warns().some((l) => l.msg === 'refusal logs dropped')).toBe(false);
    vi.setSystemTime(new Date('2026-12-17T10:01:01Z'));
    await hit('203.0.113.7');
    const dropped = warns().filter((l) => l.msg === 'refusal logs dropped');
    expect(dropped).toEqual([expect.objectContaining({ ip: '203.0.113.7', dropped: 5 })]);
    expect(warns().filter((l) => l.msg === 'csrf header missing')).toHaveLength(REFUSALS_PER_MINUTE + 2);
  });
});

describe('unhandled error logs', () => {
  it.each([
    ['/api/calendar/public/', '/api/calendar/public/:token'],
    ['/api/auth/invite/', '/api/auth/invite/:token'],
  ])('name the route of %s, never the token of the link', async (prefix, template) => {
    const { app, lines, raw } = build();
    app.get(template, () => {
      throw new Error('the database is away');
    });
    const res = await app.request(`${prefix}${SECRET}`);
    expect(res.status).toBe(500);
    expect(lines).toContainEqual(
      expect.objectContaining({ msg: 'unhandled route error', method: 'GET', path: template }),
    );
    expect(raw.join('')).not.toContain(SECRET);
  });
});
