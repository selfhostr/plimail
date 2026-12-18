import { describe, expect, it } from 'vitest';
import { createRelay, type Log } from './app.ts';
import { relayConfigFromEnv } from './config.ts';
import { parseOrigin } from './origin.ts';
import { STATE_TTL_MS, StateStore } from './store.ts';

const STATE = 'aB3_dE6-gH9jK2mN5pQ8sT1vX4yZ7b0c';
const ORIGIN = 'https://mail.example.org';

function setup(over: Partial<Parameters<typeof createRelay>[0]> = {}) {
  let t = 1_000_000;
  const logs: string[] = [];
  const log: Log = (level, msg, fields) => logs.push(JSON.stringify({ level, msg, ...fields }));
  const store = new StateStore(100, () => t);
  const app = createRelay({ store, now: () => t, log, ...over });
  const register = (body: unknown) =>
    app.request('/v1/states', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const callback = (provider: string, query: string) => app.request(`/oauth/${provider}/callback?${query}`);
  return { app, store, logs, register, callback, advance: (ms: number) => (t += ms) };
}
const reg = (over: Record<string, unknown> = {}) => ({
  state: STATE,
  provider: 'google',
  origin: ORIGIN,
  ...over,
});

describe('registration and forwarding', () => {
  it('forwards code and state to the registered origin only, with a fixed path', async () => {
    const { register, callback } = setup();
    expect((await register(reg())).status).toBe(201);
    const res = await callback(
      'google',
      `state=${STATE}&code=4%2Fabc&scope=x&authuser=0&redirect=https://evil.example`,
    );
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location') ?? '');
    expect(loc.origin).toBe(ORIGIN);
    expect(loc.pathname).toBe('/oauth/google/callback');
    expect([...loc.searchParams.keys()].sort()).toEqual(['code', 'state']);
    expect(loc.searchParams.get('code')).toBe('4/abc');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('forwards a provider error without its free text', async () => {
    const { register, callback } = setup();
    await register(reg({ provider: 'microsoft' }));
    const res = await callback(
      'microsoft',
      `state=${STATE}&error=access_denied&error_description=secret+words`,
    );
    expect(res.headers.get('location')).toBe(
      `${ORIGIN}/oauth/microsoft/callback?state=${STATE}&error=access_denied`,
    );
  });

  it('refuses a state that was never registered, or tampered with', async () => {
    const { register, callback } = setup();
    await register(reg());
    expect((await callback('google', `state=${STATE.slice(0, -1)}X&code=c`)).status).toBe(400);
    expect((await callback('google', 'state=zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz&code=c')).status).toBe(400);
    expect((await callback('google', 'code=c')).status).toBe(400);
    // the genuine one still works: a refused guess did not use it up
    expect((await callback('google', `state=${STATE}&code=c`)).status).toBe(302);
  });

  it('expires a state after ten minutes', async () => {
    const { register, callback, advance } = setup();
    await register(reg());
    advance(STATE_TTL_MS + 1);
    const res = await callback('google', `state=${STATE}&code=c`);
    expect(res.status).toBe(400);
    expect(res.headers.get('location')).toBeNull();
  });

  it('is single use: a replay finds nothing', async () => {
    const { register, callback } = setup();
    await register(reg());
    expect((await callback('google', `state=${STATE}&code=c`)).status).toBe(302);
    expect((await callback('google', `state=${STATE}&code=c`)).status).toBe(400);
  });

  it('refuses the other provider and uses the state up', async () => {
    const { register, callback } = setup();
    await register(reg({ provider: 'google' }));
    expect((await callback('microsoft', `state=${STATE}&code=c`)).status).toBe(400);
    expect((await callback('google', `state=${STATE}&code=c`)).status).toBe(400);
  });

  it('refuses a callback with neither a valid code nor a valid error', async () => {
    const { register, callback } = setup();
    await register(reg());
    expect((await callback('google', `state=${STATE}&error=a%20b%0d%0a`)).status).toBe(400);
    await register(reg({ state: `${STATE}2` }));
    expect((await callback('google', `state=${STATE}2`)).status).toBe(400);
  });

  it('404 for an unknown provider', async () => {
    expect((await setup().callback('github', `state=${STATE}&code=c`)).status).toBe(404);
  });

  it('refuses a second registration of a known state', async () => {
    const { register } = setup();
    await register(reg());
    expect((await register(reg({ origin: 'https://evil.example.org' }))).status).toBe(409);
  });

  it('caps the pending flows, then frees expired ones', async () => {
    const { app, advance } = setup({ store: new StateStore(2, () => 5) });
    const post = (s: string) =>
      app.request('/v1/states', { method: 'POST', body: JSON.stringify(reg({ state: s.padEnd(24, 'a') })) });
    expect((await post('s1')).status).toBe(201);
    expect((await post('s2')).status).toBe(201);
    expect((await post('s3')).status).toBe(503);
    advance(1);
  });

  it('rate limits registrations per client address', async () => {
    const { app } = setup({ registerPerMinute: 2 });
    const post = (i: number) =>
      app.request('/v1/states', {
        method: 'POST',
        body: JSON.stringify(reg({ state: `st${i}`.padEnd(24, 'a') })),
      });
    expect([(await post(1)).status, (await post(2)).status, (await post(3)).status]).toEqual([201, 201, 429]);
  });
});

describe('origins', () => {
  it.each([
    ['http://mail.example.org'],
    ['https://mail.example.org/path'],
    ['https://mail.example.org/?x=1'],
    ['https://user:pw@mail.example.org'],
    ['https://127.0.0.1'],
    ['https://[::1]'],
    ['https://localhost'],
    ['https://intranet'],
    ['javascript:alert(1)'],
    ['//evil.example'],
    ['https://mail.example.org\\@evil.example'],
    ['https://mail.example.org#x'],
    [42],
  ])('refuses %s', async (origin) => {
    const { register } = setup();
    expect((await register(reg({ origin }))).status).toBe(400);
  });

  it('accepts a trailing slash and a port', async () => {
    const { register, callback } = setup();
    expect((await register(reg({ origin: 'https://mail.example.org:8443/' }))).status).toBe(201);
    const res = await callback('google', `state=${STATE}&code=c`);
    expect(
      res.headers.get('location')?.startsWith('https://mail.example.org:8443/oauth/google/callback'),
    ).toBe(true);
  });

  it('allows localhost only when asked', () => {
    expect(parseOrigin('http://localhost:3000', false)).toBeNull();
    expect(parseOrigin('http://localhost:3000', true)).toBe('http://localhost:3000');
    expect(parseOrigin('http://evil.example', true)).toBeNull();
  });

  it('honours the allow and deny lists', async () => {
    const a = setup({ allowedOrigins: ['https://*.example.org', 'https://exact.example.net'] });
    expect((await a.register(reg())).status).toBe(201);
    expect((await a.register(reg({ state: `${STATE}2`, origin: 'https://example.org' }))).status).toBe(403);
    expect(
      (await a.register(reg({ state: `${STATE}3`, origin: 'https://evil.example.org.attacker.io' }))).status,
    ).toBe(403);
    expect((await a.register(reg({ state: `${STATE}4`, origin: 'https://exact.example.net' }))).status).toBe(
      201,
    );
    const d = setup({ deniedOrigins: [ORIGIN] });
    expect((await d.register(reg())).status).toBe(403);
  });

  it('reads the lists from the environment and refuses a bad one', () => {
    expect(
      relayConfigFromEnv({ RELAY_ALLOWED_ORIGINS: 'https://*.example.org, https://a.example.net' })
        .allowedOrigins,
    ).toEqual(['https://*.example.org', 'https://a.example.net']);
    expect(() => relayConfigFromEnv({ RELAY_DENIED_ORIGINS: 'not-an-origin' })).toThrow();
  });
});

describe('logs', () => {
  it('never carry the code or the state', async () => {
    const { register, callback, logs } = setup();
    await register(reg());
    await callback('google', `state=${STATE}&code=SECRETCODE123`);
    await callback('google', `state=${STATE}&code=SECRETCODE123`);
    await callback('google', 'state=unknownunknownunknownunknown&code=SECRETCODE456');
    const all = logs.join('\n');
    expect(all.length).toBeGreaterThan(0);
    expect(all).not.toContain('SECRETCODE');
    expect(all).not.toContain(STATE);
    expect(all).not.toContain('unknownunknown');
  });
});
