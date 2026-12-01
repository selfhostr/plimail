import { describe, expect, it } from 'vitest';
import { resolveClientAddress } from './clientAddress.ts';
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
