import { describe, expect, it } from 'vitest';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../testing.ts';
import { registerPgpRoutes } from './pgp.ts';

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'Plimail' };

async function build() {
  const deps = createTestDeps();
  deps.users.add('u1');
  deps.users.add('u2');
  const { app } = createTestApp(deps, { routes: [registerPgpRoutes] });
  return { app, deps, cookie: await loginCookie(deps, { userId: 'u1' }) };
}

describe('pgp.kdf', () => {
  it('needs a session', async () => {
    const { app } = await build();
    expect((await app.request('/api/pgp/kdf')).status).toBe(401);
  });

  it('gives a stable base64 salt per user, never cached', async () => {
    const { app, deps, cookie } = await build();
    const a = await app.request('/api/pgp/kdf', { headers: { cookie } });
    expect(a.headers.get('cache-control')).toBe('no-store');
    const { salt } = await jsonOf(a);
    expect(Buffer.from(salt, 'base64')).toHaveLength(16);
    expect((await jsonOf(await app.request('/api/pgp/kdf', { headers: { cookie } }))).salt).toBe(salt);
    const other = await loginCookie(deps, { userId: 'u2' });
    expect((await jsonOf(await app.request('/api/pgp/kdf', { headers: { cookie: other } }))).salt).not.toBe(
      salt,
    );
  });
});

describe('pgp.verifyPassword', () => {
  const post = (app: Awaited<ReturnType<typeof build>>['app'], cookie: string, body: unknown) =>
    app.request('/api/pgp/verify-password', {
      method: 'POST',
      headers: { ...H, cookie },
      body: JSON.stringify(body),
    });

  it('says whether the password is the current one', async () => {
    const { app, deps, cookie } = await build();
    deps.passwords.passwords.set('u1', 'correct horse');
    expect(await jsonOf(await post(app, cookie, { password: 'correct horse' }))).toEqual({
      ok: true,
      hasPassword: true,
    });
    expect(await jsonOf(await post(app, cookie, { password: 'wrong' }))).toEqual({
      ok: false,
      hasPassword: true,
    });
  });

  it('answers hasPassword false for a user without a local password', async () => {
    const { app, cookie } = await build();
    expect(await jsonOf(await post(app, cookie, { password: 'x' }))).toEqual({
      ok: false,
      hasPassword: false,
    });
  });

  it('refuses a missing or oversized password with 400', async () => {
    const { app, cookie } = await build();
    for (const body of [{}, { password: '' }, { password: 'x'.repeat(1025) }]) {
      const res = await post(app, cookie, body);
      expect(res.status).toBe(400);
      expect(await jsonOf(res)).toEqual({ error: 'password is required' });
    }
  });

  it('answers 429 with Retry-After when the login limiter refuses', async () => {
    const { app, deps, cookie } = await build();
    deps.passwords.limit = 42;
    const res = await post(app, cookie, { password: 'x' });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('42');
    expect(await jsonOf(res)).toEqual({ error: 'Too many attempts. Try again later.', code: 'rate_limited' });
  });
});
