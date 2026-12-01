import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { resolveClientAddress, warnOnExposedProxyTrust } from './clientAddress.ts';
import { registerPgpRoutes } from './routes/pgp.ts';
import { createTestApp, createTestDeps, loginCookie } from './testing.ts';

describe('resolveClientAddress', () => {
  it('ignores X-Forwarded-For when no proxy is trusted', () => {
    expect(resolveClientAddress('10.0.0.2', '203.0.113.7', 0)).toBe('10.0.0.2');
  });

  it('takes the entry our proxy appended, the rightmost one, with one hop', () => {
    expect(resolveClientAddress('10.0.0.2', '203.0.113.7', 1)).toBe('203.0.113.7');
    expect(resolveClientAddress('10.0.0.2', ' 1.1.1.1 , 203.0.113.7 ', 1)).toBe('203.0.113.7');
  });

  it('walks past each trusted hop from the right', () => {
    expect(resolveClientAddress('10.0.0.2', '203.0.113.7, 10.0.0.9', 2)).toBe('203.0.113.7');
    expect(resolveClientAddress('10.0.0.2', '1.1.1.1, 203.0.113.7, 10.0.0.9', 2)).toBe('203.0.113.7');
  });

  it('stops at the leftmost entry when the chain is shorter than the hops', () => {
    expect(resolveClientAddress('10.0.0.2', '203.0.113.7', 3)).toBe('203.0.113.7');
  });

  it('falls back to the socket without a usable header', () => {
    expect(resolveClientAddress('10.0.0.2', undefined, 1)).toBe('10.0.0.2');
    expect(resolveClientAddress('10.0.0.2', ' , ', 1)).toBe('10.0.0.2');
  });
});

describe('a forged X-Forwarded-For', () => {
  const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'Plimail' };

  it('cannot reset the sign-in budget: only the entry our proxy wrote counts', async () => {
    const { app } = createTestApp(createTestDeps({ trustProxy: true, trustProxyHops: 1 }));
    const attempt = (forged: string) =>
      app.request('/api/auth/login', {
        method: 'POST',
        headers: { ...H, 'X-Forwarded-For': `${forged}, 198.51.100.20` },
        body: JSON.stringify({ username: 'nobody', password: 'whatever!' }),
      });
    for (let i = 0; i < 10; i++) expect((await attempt(`203.0.113.${i}`)).status).toBe(401);
    expect((await attempt('203.0.113.200')).status).toBe(429);
  });

  it('gives the PGP password check the same address as the sign-in limits', async () => {
    const deps = createTestDeps({ trustProxy: true, trustProxyHops: 1 });
    deps.users.add('u1');
    const { app } = createTestApp(deps, { routes: [registerPgpRoutes] });
    const cookie = await loginCookie(deps, { userId: 'u1' });
    await app.request('/api/pgp/verify-password', {
      method: 'POST',
      headers: { ...H, cookie, 'X-Forwarded-For': '203.0.113.1, 198.51.100.20' },
      body: JSON.stringify({ password: 'x' }),
    });
    expect(deps.passwords.calls.at(-1)?.address).toBe('198.51.100.20');
  });
});

describe('warnOnExposedProxyTrust', () => {
  async function run(hops: number, requests: Array<{ socket: string; xff?: string }>) {
    const warnings: Array<{ obj: object; msg: string }> = [];
    const app = new Hono();
    app.use('*', warnOnExposedProxyTrust({ warn: (obj, msg) => warnings.push({ obj, msg }) }, hops) as never);
    app.get('/', (c) => c.text('ok'));
    for (const r of requests) {
      const headers: Record<string, string> = r.xff ? { 'X-Forwarded-For': r.xff } : {};
      const res = await app.fetch(new Request('http://x/', { headers }), {
        incoming: { socket: { remoteAddress: r.socket } },
      });
      expect(res.status).toBe(200);
    }
    return warnings;
  }

  it('warns once when a public socket sends X-Forwarded-For', async () => {
    const w = await run(1, [
      { socket: '93.184.216.34', xff: '1.2.3.4' },
      { socket: '8.8.8.8', xff: '1.2.3.4' },
    ]);
    expect(w).toHaveLength(1);
    expect(w[0]?.obj).toMatchObject({ socket: '93.184.216.34', hops: 1 });
    expect(w[0]?.msg).toContain('TRUST_PROXY_HOPS');
  });

  it('stays quiet behind a private or loopback proxy, without the header, or with no hops', async () => {
    expect(await run(1, [{ socket: '172.18.0.2', xff: '8.8.8.8' }])).toHaveLength(0);
    expect(await run(1, [{ socket: '::1', xff: '8.8.8.8' }])).toHaveLength(0);
    expect(await run(1, [{ socket: '::ffff:10.0.0.2', xff: '8.8.8.8' }])).toHaveLength(0);
    expect(await run(1, [{ socket: '8.8.4.4' }])).toHaveLength(0);
    expect(await run(0, [{ socket: '8.8.4.4', xff: '1.2.3.4' }])).toHaveLength(0);
  });

  it('keeps waiting for a matching request after harmless ones', async () => {
    const w = await run(2, [
      { socket: '10.0.0.2', xff: '1.1.1.1' },
      { socket: '8.8.4.4' },
      { socket: '8.8.4.4', xff: 'x' },
    ]);
    expect(w).toHaveLength(1);
  });
});
