import { describe, expect, it } from 'vitest';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from './testing.ts';

const APP = 'https://mail.example.com';
const XRW = { 'x-requested-with': 'Plimail' };

/** An app that signs in on POST /api/in, behind a proxy that says nothing of https unless a header is given. */
async function build(config: Parameters<typeof createTestDeps>[0] = {}) {
  const deps = createTestDeps({ appUrl: APP, corsOrigin: APP, ...config });
  const lines: string[] = [];
  deps.log.warn = ((_o: unknown, msg: string) => void lines.push(msg)) as never;
  deps.users.add('admin', true);
  const { app } = createTestApp(deps);
  const cookie = await loginCookie(deps, { userId: 'admin' });
  const get = (headers: Record<string, string>, path = '/api/version') =>
    app.request(path, { headers: { host: '127.0.0.1:3000', cookie, ...headers } });
  return { app, deps, cookie, get, lines };
}
const sent = (res: Response) => res.headers.get('set-cookie');

describe('the Secure flag behind a proxy that does not send X-Forwarded-Proto', () => {
  it('follows the page the browser says it is on', async () => {
    const { get } = await build();
    expect(sent(await get({ origin: APP }))).toContain('Secure');
    expect(sent(await get({ referer: `${APP}/mail/inbox` }))).toContain('Secure');
    // The name the browser used, when the proxy passes it on.
    expect(sent(await get({ host: 'other.example.com', origin: 'https://other.example.com' }))).toContain(
      'Secure',
    );
  });

  it('holds with TRUST_PROXY_HOPS=0, and on every cookie of the sign-out', async () => {
    const { app, cookie } = await build({ trustProxy: false, trustProxyHops: 0 });
    const res = await app.request('/api/auth/logout', {
      method: 'POST',
      body: '{}',
      headers: { ...XRW, cookie, origin: APP, 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const cookies = res.headers.getSetCookie();
    expect(cookies.length).toBeGreaterThanOrEqual(2);
    for (const c of cookies) expect(c).toContain('Secure');
  });

  it('never on plain http, or a browser on the local network could not sign in', async () => {
    const { get } = await build();
    const lan = 'http://192.168.1.5:3000';
    for (const headers of [
      { host: '192.168.1.5:3000', origin: lan },
      { host: '192.168.1.5:3000', referer: `${lan}/login` },
      // A proxy that hides the name: a browser on http sends no Sec-Fetch-Site.
      { origin: lan },
      { host: 'mail.example.com', origin: 'http://mail.example.com' },
    ] as Record<string, string>[]) {
      const c = sent(await get(headers));
      expect(c).toContain('connect.sid=');
      expect(c).not.toContain('Secure');
    }
  });

  it('is not undone by a request that does not tell, nor by a page of another site', async () => {
    const { get } = await build();
    expect(sent(await get({}))).toBeNull();
    expect(sent(await get({ origin: 'https://evil.example' }))).toBeNull();
    expect(sent(await get({ referer: 'http://evil.example/', 'sec-fetch-site': 'cross-site' }))).toBeNull();
  });

  it('stays as it was on an http APP_URL and behind a proxy that does its part', async () => {
    const plain = await build({ appUrl: 'http://localhost:3000' });
    expect(sent(await plain.get({}))).toMatch(/^connect\.sid=(?!.*Secure)/);
    const { get } = await build();
    expect(sent(await get({ 'x-forwarded-proto': 'https' }))).toContain('Secure');
  });
});

describe('what the operator is told', () => {
  const state = async (b: Awaited<ReturnType<typeof build>>) =>
    (await jsonOf(await b.get({ 'x-forwarded-proto': '' }, '/api/health'))).https;

  it('a silent proxy: one line in the log, and the administration until it is repaired', async () => {
    const b = await build();
    expect(await state(b)).toEqual({ proxySilent: false, plainHttp: false });
    for (let i = 0; i < 5; i++) await b.get({ origin: APP });
    expect(b.lines).toEqual([expect.stringContaining('X-Forwarded-Proto: https')]);
    expect(await state(b)).toEqual({ proxySilent: true, plainHttp: false });
    await b.get({ origin: APP, 'x-forwarded-proto': 'https' });
    expect(await state(b)).toEqual({ proxySilent: false, plainHttp: false });
  });

  it('someone on plain http, but not on the machine itself', async () => {
    const b = await build();
    await b.get({ host: 'localhost:3000', origin: 'http://localhost:3000' });
    expect(b.lines).toEqual([]);
    await b.get({ host: '192.168.1.5:3000', origin: 'http://192.168.1.5:3000' });
    expect(b.lines).toEqual([expect.stringContaining('plain http')]);
    expect(await state(b)).toEqual({ proxySilent: false, plainHttp: true });
  });

  it('nothing from someone who is not signed in', async () => {
    const b = await build();
    await b.app.request('/api/version', { headers: { origin: APP } });
    expect(b.lines).toEqual([]);
    expect(await jsonOf(await b.app.request('/api/health'))).toEqual({ status: 'ok' });
  });
});

describe('the log of the push registration routes', () => {
  it('is bounded for someone not signed in, with a short path', async () => {
    const b = await build();
    const path = `/api/push/${'a/'.repeat(2000)}`;
    for (let i = 0; i < 100; i++) await b.app.request(path);
    expect(b.lines.filter((l) => l === 'push route')).toHaveLength(20);
  });

  it('keeps every answer to a signed-in user', async () => {
    const b = await build();
    const paths: string[] = [];
    b.deps.log.warn = ((o: { path?: string }, msg: string) => {
      if (msg === 'push route') paths.push(o.path ?? '');
    }) as never;
    for (let i = 0; i < 30; i++) await b.get({}, `/api/push/${'a/'.repeat(2000)}`);
    expect(paths).toHaveLength(30);
    expect(paths[0]?.length).toBeLessThanOrEqual(200);
  });
});
