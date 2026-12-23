import { describe, expect, it } from 'vitest';
import { DEFAULT_BODY_BYTES, LARGE_BODY_BYTES } from './middleware.ts';
import { registerSystemRoutes } from './routes/system.ts';
import { createTestApp, createTestDeps, loginCookie } from './testing.ts';

const XRW = { 'X-Requested-With': 'Plimail' };

// A few raw routes to exercise the chain without any domain.
function build() {
  const deps = createTestDeps();
  const { app } = createTestApp(deps, { routes: [registerSystemRoutes] });
  app.post('/api/echo', async (c) => c.json({ size: (await c.req.text()).length }));
  app.post('/api/mail/send', async (c) => c.json({ size: (await c.req.text()).length }));
  app.get('/api/boom', () => {
    throw new Error('secret detail');
  });
  app.get('/api/auth/me', (c) => c.json({ ok: true }));
  app.post('/api/auth/unlock', (c) => c.json({ ok: true }));
  return { app, deps };
}

describe('request chain', () => {
  it('answers /api/health', async () => {
    const { app } = build();
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('answers an unknown /api path with a JSON 404', async () => {
    const { app } = build();
    const res = await app.request('/api/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  it('hides unhandled errors behind a JSON 500', async () => {
    const { app } = build();
    const res = await app.request('/api/boom');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Internal server error' });
  });

  it('sets the security headers, and HSTS only behind an HTTPS proxy', async () => {
    const { app } = build();
    const plain = await app.request('/api/health');
    expect(plain.headers.get('x-content-type-options')).toBe('nosniff');
    expect(plain.headers.get('x-frame-options')).toBe('DENY');
    expect(plain.headers.get('referrer-policy')).toBe('same-origin');
    expect(plain.headers.get('permissions-policy')).toBe(
      'camera=(self), microphone=(self), display-capture=(self), geolocation=()',
    );
    expect(plain.headers.get('content-security-policy')).toContain("connect-src 'self' ws://localhost:3000;");
    expect(plain.headers.get('strict-transport-security')).toBeNull();
    const tls = await app.request('/api/health', { headers: { 'X-Forwarded-Proto': 'https' } });
    expect(tls.headers.get('strict-transport-security')).toBe('max-age=63072000');
    expect(tls.headers.get('content-security-policy')).toContain("connect-src 'self' ws://localhost:3000;");
    // Without APP_URL (development), any WebSocket host, plain ones only over plain HTTP.
    const { app: dev } = createTestApp(createTestDeps({ appUrl: null }));
    expect((await dev.request('/api/health')).headers.get('content-security-policy')).toContain(
      "connect-src 'self' wss: ws:;",
    );
    const devTls = await dev.request('/api/health', { headers: { 'X-Forwarded-Proto': 'https' } });
    expect(devTls.headers.get('content-security-policy')).toContain("connect-src 'self' wss:;");
  });

  it("limits the app's CSP to its own WebSocket, its own fonts and its own forms", async () => {
    const { app } = createTestApp(createTestDeps({ appUrl: 'https://mail.example.com' }));
    const csp = (await app.request('/api/health')).headers.get('content-security-policy') ?? '';
    const directives = csp.replace(/;$/, '').split('; ');
    expect(directives).toContain("connect-src 'self' wss://mail.example.com");
    expect(directives).toContain("font-src 'self' data:");
    expect(directives).toContain("form-action 'self'");
    const { app: lan } = createTestApp(createTestDeps({ appUrl: 'http://192.168.1.5:8080' }));
    expect((await lan.request('/api/health')).headers.get('content-security-policy')).toContain(
      "connect-src 'self' ws://192.168.1.5:8080;",
    );
  });

  it('adds the LiveKit address to connect-src and lets the page use the microphone, the camera and the screen', async () => {
    const livekit = {
      url: 'http://livekit:7880',
      publicUrl: 'wss://rtc.example.com',
      apiKey: 'k',
      apiSecret: 's'.repeat(32),
    };
    const { app } = createTestApp(createTestDeps({ appUrl: 'https://mail.example.com', livekit }));
    const res = await app.request('/api/health');
    expect(res.headers.get('content-security-policy')).toContain(
      "connect-src 'self' wss://mail.example.com wss://rtc.example.com https://rtc.example.com;",
    );
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self' 'wasm-unsafe-eval';");
    const { app: without } = createTestApp(createTestDeps({ appUrl: 'https://mail.example.com' }));
    expect((await without.request('/api/health')).headers.get('content-security-policy')).toContain(
      "script-src 'self';",
    );
    expect(res.headers.get('permissions-policy')).toBe(
      'camera=(self), microphone=(self), display-capture=(self), geolocation=()',
    );
    const { app: dev } = createTestApp(
      createTestDeps({
        appUrl: 'http://localhost:3000',
        livekit: { ...livekit, publicUrl: 'ws://localhost:7880' },
      }),
    );
    expect((await dev.request('/api/health')).headers.get('content-security-policy')).toContain(
      "connect-src 'self' ws://localhost:3000 ws://localhost:7880 http://localhost:7880;",
    );
  });

  it('allows the frontend origin with credentials', async () => {
    const { app } = build();
    const res = await app.request('/api/health', { headers: { Origin: 'http://localhost:5173' } });
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
  });

  it('refuses a mutating request without X-Requested-With', async () => {
    const { app } = build();
    const res = await app.request('/api/echo', { method: 'POST', body: '{}' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Missing required X-Requested-With header' });
    expect((await app.request('/api/echo', { method: 'POST', body: '{}', headers: XRW })).status).toBe(200);
  });

  it('holds a locked session at 423 except on the lock screen paths', async () => {
    const { app, deps } = build();
    deps.users.add('u1');
    const cookie = await loginCookie(deps, { userId: 'u1', locked: true });
    const res = await app.request('/api/echo', { method: 'POST', headers: { ...XRW, cookie } });
    expect(res.status).toBe(423);
    expect(await res.json()).toEqual({ error: 'Locked', locked: true });
    expect((await app.request('/api/auth/me?x=1', { headers: { cookie } })).status).toBe(200);
    expect(
      (await app.request('/api/auth/unlock', { method: 'POST', headers: { ...XRW, cookie } })).status,
    ).toBe(200);
    expect((await app.request('/api/health', { headers: { cookie } })).status).toBe(200);
    // The recipient side of a secure message never reads the session: the lock does not hold it.
    expect((await app.request('/api/s/tok/meta', { headers: { cookie } })).status).not.toBe(423);
    expect(
      (await app.request('/api/s/tok/reply?x=1', { method: 'POST', headers: { ...XRW, cookie } })).status,
    ).not.toBe(423);
    expect((await app.request('/api/s/tok/other', { headers: { cookie } })).status).toBe(423);
  });

  it('limits bodies to 1 MB', async () => {
    const { app } = build();
    const ok = await app.request('/api/echo', {
      method: 'POST',
      headers: XRW,
      body: 'x'.repeat(DEFAULT_BODY_BYTES),
    });
    expect(ok.status).toBe(200);
    const res = await app.request('/api/echo', {
      method: 'POST',
      headers: XRW,
      body: 'x'.repeat(DEFAULT_BODY_BYTES + 1),
    });
    expect(res.status).toBe(413);
    // answered before the body is read: the connection must not be offered for reuse
    expect(res.headers.get('connection')).toBe('close');
    expect(await res.json()).toEqual({
      error: 'Request too large. Total attachment size must not exceed 25 MB.',
    });
  });

  it('allows 35 MB on send, but only once signed in', async () => {
    const { app, deps } = build();
    const body = 'x'.repeat(2 * DEFAULT_BODY_BYTES);
    const anon = await app.request('/api/mail/send', { method: 'POST', headers: XRW, body });
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ error: 'Not authenticated' });
    const cookie = await loginCookie(deps, { userId: 'u1' });
    const res = await app.request('/api/mail/send', { method: 'POST', headers: { ...XRW, cookie }, body });
    expect(res.status).toBe(200);
    const tooBig = await app.request('/api/mail/send', {
      method: 'POST',
      headers: { ...XRW, cookie, 'content-length': String(LARGE_BODY_BYTES + 1) },
      body: 'x',
    });
    expect(tooBig.status).toBe(413);
  });
});
