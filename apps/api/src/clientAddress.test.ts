import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { fromTrustedProxy, resolveClientAddress, warnOnExposedProxyTrust } from './clientAddress.ts';
import { parseTrustProxyFrom } from './config.ts';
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

describe('TRUST_PROXY_FROM', () => {
  const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'Plimail' };

  it('reads X-Forwarded-For only on a connection from a listed proxy', async () => {
    const deps = createTestDeps({ trustProxy: true, trustProxyHops: 1, trustProxyFrom: ['192.168.10.10'] });
    const { app } = createTestApp(deps);
    const attempt = (socket: string, xff: string) =>
      app.fetch(
        new Request('http://x/api/auth/login', {
          method: 'POST',
          headers: { ...H, 'X-Forwarded-For': xff },
          body: JSON.stringify({ username: 'nobody', password: 'whatever!' }),
        }),
        { incoming: { socket: { remoteAddress: socket } } },
      );
    // A host of the LAN that reaches the port itself: a new forged address each time, one budget all the same.
    for (let i = 0; i < 10; i++) expect((await attempt('192.168.10.77', `203.0.113.${i}`)).status).toBe(401);
    expect((await attempt('192.168.10.77', '203.0.113.200')).status).toBe(429);
    // Through the proxy (IPv4-mapped socket address too), each client keeps its own.
    expect((await attempt('::ffff:192.168.10.10', '203.0.113.201')).status).toBe(401);
    expect((await attempt('192.168.10.10', '203.0.113.202')).status).toBe(401);
  });

  it('matches addresses and ranges, and every socket when the list is empty', () => {
    expect(fromTrustedProxy('10.1.2.3', ['10.0.0.0/8'])).toBe(true);
    expect(fromTrustedProxy('11.1.2.3', ['10.0.0.0/8'])).toBe(false);
    expect(fromTrustedProxy('fd00::5', ['fd00::/8'])).toBe(true);
    expect(fromTrustedProxy('::ffff:172.18.0.4', ['172.18.0.4'])).toBe(true);
    expect(fromTrustedProxy('1.2.3.4', [])).toBe(true);
    expect(fromTrustedProxy('1.2.3.4', undefined)).toBe(true);
  });

  it('refuses a malformed entry', () => {
    expect(parseTrustProxyFrom(' 192.168.10.10 , fd00::/8 ')).toEqual(['192.168.10.10', 'fd00::/8']);
    expect(parseTrustProxyFrom(undefined)).toEqual([]);
    for (const bad of ['loopback', '10.0.0.0/33', '10.0.0.1/8/2', 'fd00::/129', '10.0.0.0/x']) {
      expect(() => parseTrustProxyFrom(bad)).toThrow(/TRUST_PROXY_FROM/);
    }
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
