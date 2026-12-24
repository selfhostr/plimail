import { createHmac } from 'node:crypto';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  MemorySessionStore,
  SESSION_IDLE_MS,
  type Session,
  SessionsReplacing,
  sessionIdFromCookieHeader,
  sessionMiddleware,
  signSessionId,
  unsignSessionId,
} from './session.ts';

const SECRET = 'a-session-secret-of-at-least-32-chars!';

describe('cookie value', () => {
  it('is s:<id>.<base64 HMAC-SHA256 without padding>, as express-session signs it', () => {
    const mac = createHmac('sha256', SECRET).update('abc').digest('base64').replace(/=+$/, '');
    expect(signSessionId('abc', SECRET)).toBe(`s:abc.${mac}`);
    expect(unsignSessionId(`s:abc.${mac}`, SECRET)).toBe('abc');
  });

  it('refuses a forged, unsigned or foreign-secret value', () => {
    expect(unsignSessionId('s:abc.forged', SECRET)).toBeNull();
    expect(unsignSessionId('abc', SECRET)).toBeNull();
    expect(unsignSessionId(signSessionId('abc', 'another-secret-another-secret-xx'), SECRET)).toBeNull();
  });

  it('is read URL-encoded from the Cookie header', () => {
    const header = `a=1; connect.sid=${encodeURIComponent(signSessionId('id.with.dots', SECRET))}; b=2`;
    expect(sessionIdFromCookieHeader(header, SECRET)).toBe('id.with.dots');
    expect(sessionIdFromCookieHeader('a=1', SECRET)).toBeNull();
  });
});

function build(store = new MemorySessionStore(), now = () => 1_000_000) {
  const app = new Hono<{ Variables: { session: Session } }>();
  app.use('*', sessionMiddleware({ store, secret: SECRET, isSecure: () => false, now }));
  app.get('/read', (c) => c.json(c.get('session').data));
  app.post('/login', (c) => {
    const s = c.get('session');
    s.regenerate();
    s.data.userId = 'u1';
    return c.json({ ok: true });
  });
  app.post('/logout', (c) => {
    c.get('session').destroy();
    return c.json({ ok: true });
  });
  return { app, store };
}

function cookieOf(res: Response): string {
  const set = res.headers.get('set-cookie') ?? '';
  return set.split(';')[0] as string;
}

describe('session middleware', () => {
  it('sets no cookie for a visitor whose session stays empty', async () => {
    const { app, store } = build();
    const res = await app.request('/read');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(store.sessions.size).toBe(0);
  });

  it('creates the session on first write, with the cookie attributes of the old backend', async () => {
    const { app, store } = build();
    const res = await app.request('/login', { method: 'POST' });
    const set = res.headers.get('set-cookie') ?? '';
    expect(set).toMatch(/^connect\.sid=s%3A[^;]+; Path=\/; Expires=[^;]+; HttpOnly; SameSite=Lax$/);
    expect(new Date(/Expires=([^;]+)/.exec(set)?.[1] ?? '').getTime()).toBe(
      Math.floor((1_000_000 + SESSION_IDLE_MS) / 1000) * 1000,
    );
    expect([...store.sessions.values()][0]?.data).toEqual({ userId: 'u1' });
  });

  it('reads the session back and rolls the cookie and expiry on every request', async () => {
    let t = 1_000_000;
    const { app, store } = build(new MemorySessionStore(() => t), () => t);
    const cookie = cookieOf(await app.request('/login', { method: 'POST' }));
    t += 60_000;
    const res = await app.request('/read', { headers: { cookie } });
    expect(await res.json()).toEqual({ userId: 'u1' });
    expect(res.headers.get('set-cookie')).toContain('connect.sid=');
    expect([...store.sessions.values()][0]?.expiresAt.getTime()).toBe(t + SESSION_IDLE_MS);
  });

  it('regenerates the id at sign-in, dropping the old session', async () => {
    const { app, store } = build();
    const first = cookieOf(await app.request('/login', { method: 'POST' }));
    const second = cookieOf(await app.request('/login', { method: 'POST', headers: { cookie: first } }));
    expect(second).not.toBe(first);
    expect(store.sessions.size).toBe(1);
  });

  it('destroys the session on logout and sends no cookie for it', async () => {
    const { app, store } = build();
    const cookie = cookieOf(await app.request('/login', { method: 'POST' }));
    const res = await app.request('/logout', { method: 'POST', headers: { cookie } });
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(store.sessions.size).toBe(0);
    expect(await (await app.request('/read', { headers: { cookie } })).json()).toEqual({});
  });

  it('gives back no cookie of a session that a restore ended while the request ran', async () => {
    const replacing = new SessionsReplacing();
    const store = new MemorySessionStore();
    const app = new Hono<{ Variables: { session: Session } }>();
    let ran = () => {};
    let running = new Promise<void>(() => {});
    app.use('*', sessionMiddleware({ store, secret: SECRET, isSecure: () => false, replacing }));
    app.get('/slow', async (c) => {
      ran();
      await running;
      return c.text('ok');
    });
    const headers = { cookie: `connect.sid=${encodeURIComponent(signSessionId('old', SECRET))}` };
    for (const [restored, sent] of [
      [true, false],
      [false, true],
    ] as const) {
      await store.create('old', { userId: 'u1' }, new Date(Date.now() + SESSION_IDLE_MS));
      let go = () => {};
      running = new Promise((resolve) => {
        go = resolve;
      });
      const started = new Promise<void>((resolve) => {
        ran = resolve;
      });
      const answer = app.request('/slow', { headers });
      await started;
      // The restore, or one that failed and left the session as it was.
      await replacing.during(async () => {
        if (restored) await store.destroy('old');
      });
      go();
      expect((await answer).headers.has('set-cookie')).toBe(sent);
    }
  });

  it('ignores a cookie whose signature is wrong', async () => {
    const { app, store } = build();
    await store.create('known', { userId: 'u1' }, new Date(2_000_000_000_000));
    const res = await app.request('/read', { headers: { cookie: 'connect.sid=s%3Aknown.bad' } });
    expect(await res.json()).toEqual({});
  });
});

describe('MemorySessionStore', () => {
  it('forgets expired sessions', async () => {
    let t = 0;
    const store = new MemorySessionStore(() => t);
    await store.create('a', { userId: 'u' }, new Date(100));
    expect(await store.get('a')).not.toBeNull();
    t = 100;
    expect(await store.get('a')).toBeNull();
  });

  it('ends every session of a user except the kept one', async () => {
    const store = new MemorySessionStore();
    const later = new Date(Date.now() + 1000);
    await store.create('a', { userId: 'u' }, later);
    await store.create('b', { userId: 'u' }, later);
    await store.create('c', { userId: 'v' }, later);
    expect(await store.destroyUser('u', 'b')).toEqual(['a']);
    expect([...store.sessions.keys()].sort()).toEqual(['b', 'c']);
  });
});

describe('lock generation', () => {
  it('an unlock wins over a save from a request that loaded the session while locked', async () => {
    const store = new MemorySessionStore();
    const later = new Date(Date.now() + 1000);
    await store.create('a', { userId: 'u', locked: true }, later);
    const loaded = (await store.get('a'))?.data ?? {};
    await store.update('a', { ...loaded, locked: false }, later, { unlock: true });
    await store.update('a', { ...loaded, seen: 1 }, later);
    expect((await store.get('a'))?.data).toMatchObject({ locked: false, lockGen: 1, seen: 1 });
    await store.update('a', { userId: 'u', locked: true, lockGen: 1 }, later);
    await store.update('a', { ...loaded, locked: false }, later);
    expect((await store.get('a'))?.data.locked).toBe(true);
  });
});

describe('afterSave', () => {
  it('runs once the session is in the store', async () => {
    const store = new MemorySessionStore();
    const seen: Array<boolean | undefined> = [];
    const app = new Hono<{ Variables: { session: Session } }>();
    app.use('*', sessionMiddleware({ store, secret: SECRET, isSecure: () => false }));
    app.post('/lock', (c) => {
      const s = c.get('session');
      s.data.locked = true;
      s.afterSave.push(() => seen.push(store.sessions.get(s.id ?? '')?.data.locked as boolean | undefined));
      return c.json({});
    });
    await app.request('/lock', { method: 'POST' });
    expect(seen).toEqual([true]);
  });
});

describe('revocation while a request is in flight (security audit, finding 1)', () => {
  it('a request that loaded the session before destroyUser does not write it back', async () => {
    const store = new MemorySessionStore();
    await store.create('victim', { userId: 'u1' }, new Date(Date.now() + 1e6));
    const app = new Hono<{ Variables: { session: Session } }>();
    app.use('*', sessionMiddleware({ store, secret: SECRET, isSecure: () => false }));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let loaded!: () => void;
    const started = new Promise<void>((r) => (loaded = r));
    // Stands in for GET /api/totp/setup: loads the session, waits, writes a new secret into it.
    app.get('/setup', async (c) => {
      loaded();
      await gate;
      c.get('session').data.pendingTOTPSecret = 'NEWSECRET';
      return c.json({});
    });
    const cookie = `connect.sid=${encodeURIComponent(signSessionId('victim', SECRET))}`;
    const inflight = app.request('/setup', { headers: { cookie } });
    await started;
    expect(await store.destroyUser('u1')).toEqual(['victim']);
    release();
    const res = await inflight;
    expect(await store.get('victim')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('update never creates a session, create always does', async () => {
    const store = new MemorySessionStore();
    const later = new Date(Date.now() + 1000);
    expect(await store.update('gone', { userId: 'u' }, later)).toBe(false);
    expect(store.sessions.size).toBe(0);
    await store.create('new', { userId: 'u' }, later);
    expect(await store.update('new', { userId: 'u', x: 1 }, later)).toBe(true);
    expect((await store.get('new'))?.data).toEqual({ userId: 'u', x: 1 });
  });

  it('update never lowers sessionEpoch (a request that loaded it before its own password change)', async () => {
    const store = new MemorySessionStore();
    const later = new Date(Date.now() + 1000);
    await store.create('s', { userId: 'u', sessionEpoch: 2 }, later);
    await store.update('s', { userId: 'u', sessionEpoch: 1, x: 1 }, later);
    expect((await store.get('s'))?.data).toEqual({ userId: 'u', sessionEpoch: 2, x: 1 });
    await store.update('s', { userId: 'u', sessionEpoch: 3 }, later);
    expect((await store.get('s'))?.data.sessionEpoch).toBe(3);
  });
});
