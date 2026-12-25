import { describe, expect, it } from 'vitest';
import type { SemanticService } from '../semantic/service.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../testing.ts';
import { registerSystemRoutes } from './system.ts';

const TOKEN = 'monitor-token-0123456789-abcdefghij';

function build(healthToken?: string) {
  const deps = createTestDeps();
  if (healthToken) deps.system.healthToken = healthToken;
  const { app } = createTestApp(deps, { routes: [registerSystemRoutes] });
  return { app, deps };
}

async function twoAccounts(deps: ReturnType<typeof build>['deps']) {
  deps.accounts.ids.push('acc-1', 'acc-2');
  await deps.engine.start('acc-1');
  await deps.engine.start('acc-2');
  deps.engine.fail('acc-2', 'AUTHENTICATIONFAILED imap.internal.lan');
}

describe('system routes', () => {
  it('answers health without a session, ok with no account, only status', async () => {
    const { app } = build();
    const res = await app.request('/api/health?_=1');
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ status: 'ok' });
  });

  it('answers without the database while a restore writes, and as before once it is over', async () => {
    const { app, deps } = build();
    deps.accounts.listEnabledIds = () => Promise.reject(new Error('no free connection'));
    let end = () => {};
    const restore = deps.sessionsReplacing?.during(() => new Promise<void>((r) => (end = r)));
    const res = await app.request('/api/health', { headers: { authorization: 'Bearer x' } });
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ status: 'ok' });
    end();
    await restore;
    expect((await app.request('/api/health')).status).toBe(500);
  });

  it('shows no per-account field without a session, yet reports degraded (INV-12)', async () => {
    const { app, deps } = build();
    await twoAccounts(deps);
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ status: 'degraded' });
  });

  it('gives an admin the per-account detail', async () => {
    const { app, deps } = build();
    deps.users.add('admin', true);
    await twoAccounts(deps);
    const cookie = await loginCookie(deps, { userId: 'admin' });
    const body = await jsonOf(await app.request('/api/health', { headers: { cookie } }));
    expect(body.status).toBe('degraded');
    expect(body.accounts.map((a: { accountId: string }) => a.accountId)).toEqual(['acc-1', 'acc-2']);
    expect(body.accounts[0]).toMatchObject({ connected: true, idling: true });
    expect(body.accounts[1].problem).toContain('AUTHENTICATIONFAILED');
    expect(body.accounts[0].problem).toBeUndefined();
  });

  it('shows the semantic indexer counter of each account to an admin, and nothing without a session', async () => {
    const { app, deps } = build();
    deps.users.add('admin', true);
    deps.semantic = {
      progress: (id: string) => ({ state: 'running', filled: id === 'acc-1' ? 2 : 0, total: 5 }),
    } as unknown as SemanticService;
    await twoAccounts(deps);
    const cookie = await loginCookie(deps, { userId: 'admin' });
    const body = await jsonOf(await app.request('/api/health', { headers: { cookie } }));
    expect(body.accounts[0].semantic).toEqual({ state: 'running', filled: 2, total: 5 });
    expect(body.accounts[1].semantic).toEqual({ state: 'running', filled: 0, total: 5 });
    expect(await jsonOf(await app.request('/api/health'))).toEqual({ status: 'degraded' });
  });

  it('shows the folder STATUS freshness the engine reports in the detail only, never as degraded', async () => {
    const deps = createTestDeps();
    const freshness = { folders: 9, stale: 2, neverObserved: 0, oldestAgeMs: 2_400_000, boundMs: 720_000 };
    Object.assign(deps.engine, {
      statusFreshness: (id: string) => (id === 'acc-1' ? freshness : undefined),
    });
    const { app } = createTestApp(deps, { routes: [registerSystemRoutes] });
    deps.users.add('admin', true);
    deps.accounts.ids.push('acc-1', 'acc-2');
    await deps.engine.start('acc-1');
    await deps.engine.start('acc-2');
    expect(await jsonOf(await app.request('/api/health'))).toEqual({ status: 'ok' });
    const cookie = await loginCookie(deps, { userId: 'admin' });
    const body = await jsonOf(await app.request('/api/health', { headers: { cookie } }));
    expect(body.status).toBe('ok');
    expect(body.accounts[0].statusFreshness).toEqual(freshness);
    expect(body.accounts[1]).not.toHaveProperty('statusFreshness');
  });

  it('is degraded by a stuck INBOX sync even though the account is connected and error free', async () => {
    const { app, deps } = build();
    deps.users.add('admin', true);
    deps.accounts.ids.push('acc-1');
    await deps.engine.start('acc-1');
    const fine = deps.engine.health.bind(deps.engine);
    // what the IMAP engine reports once every INBOX sync ends incomplete
    const stuck = 'INBOX sync incomplete (membership-inconsistent)';
    deps.engine.health = (id) => ({ ...fine(id), problem: stuck });
    expect(await jsonOf(await app.request('/api/health'))).toEqual({ status: 'degraded' });
    const cookie = await loginCookie(deps, { userId: 'admin' });
    const body = await jsonOf(await app.request('/api/health', { headers: { cookie } }));
    expect(body.accounts[0]).toMatchObject({ connected: true, lastError: null, problem: stuck });
  });

  it('reports a failing or stale remote CardDAV or CalDAV account like a mail account', async () => {
    const { app, deps } = build();
    deps.users.add('admin', true);
    const fresh = new Date().toISOString();
    deps.accounts.dav.push(
      { accountId: 'card-ok', kind: 'carddav', intervalMs: 60_000, lastSyncAt: fresh, lastError: null },
      { accountId: 'cal-ok', kind: 'caldav', intervalMs: 60_000, lastSyncAt: fresh, lastError: null },
    );
    expect(await jsonOf(await app.request('/api/health'))).toEqual({ status: 'ok' });
    deps.accounts.dav.push({
      accountId: 'card-bad',
      kind: 'carddav',
      intervalMs: 60_000,
      lastSyncAt: fresh,
      lastError: 'Unauthorized',
    });
    expect(await jsonOf(await app.request('/api/health'))).toEqual({ status: 'degraded' });
    const cookie = await loginCookie(deps, { userId: 'admin' });
    const body = await jsonOf(await app.request('/api/health', { headers: { cookie } }));
    expect(body.accounts).toEqual([]);
    expect(body.davAccounts).toEqual([
      { accountId: 'card-ok', kind: 'carddav', lastSyncAt: fresh, lastError: null },
      { accountId: 'cal-ok', kind: 'caldav', lastSyncAt: fresh, lastError: null },
      {
        accountId: 'card-bad',
        kind: 'carddav',
        lastSyncAt: fresh,
        lastError: 'Unauthorized',
        problem: 'error: Unauthorized',
      },
    ]);
  });

  it('withholds the detail from a non-admin user and from a locked admin', async () => {
    const { app, deps } = build();
    deps.users.add('u1');
    deps.users.add('admin', true);
    await twoAccounts(deps);
    const user = await loginCookie(deps, { userId: 'u1' });
    const locked = await loginCookie(deps, { userId: 'admin', locked: true });
    for (const cookie of [user, locked]) {
      expect(await jsonOf(await app.request('/api/health', { headers: { cookie } }))).toEqual({
        status: 'degraded',
      });
    }
  });

  it('gives the detail to a request with the monitoring token, not to a wrong or absent one', async () => {
    const { app, deps } = build(TOKEN);
    await twoAccounts(deps);
    const get = (authorization?: string) =>
      app.request('/api/health', authorization ? { headers: { authorization } } : {});
    expect((await jsonOf(await get(`Bearer ${TOKEN}`))).accounts).toHaveLength(2);
    expect(await jsonOf(await get('Bearer wrong'))).toEqual({ status: 'degraded' });
    expect(await jsonOf(await get(TOKEN))).toEqual({ status: 'degraded' });
    expect(await jsonOf(await get())).toEqual({ status: 'degraded' });
  });

  it('stops trying a token after 10 failures from one address, even the right one', async () => {
    const { app, deps } = build(TOKEN);
    await twoAccounts(deps);
    const get = (token: string) =>
      app.request('/api/health', { headers: { authorization: `Bearer ${token}` } });
    for (let i = 0; i < 10; i++) expect(await jsonOf(await get('wrong'))).toEqual({ status: 'degraded' });
    expect(await jsonOf(await get(TOKEN))).toEqual({ status: 'degraded' });
  });

  it('counts the addresses of one IPv6 /64 as one client', async () => {
    const { app, deps } = build(TOKEN);
    deps.config.trustProxyHops = 1;
    await twoAccounts(deps);
    const get = (token: string, from: string) =>
      app.request('/api/health', { headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': from } });
    for (let i = 0; i < 10; i++) await get('wrong', `2001:db8:1:2::${i + 1}`);
    expect(await jsonOf(await get(TOKEN, '2001:db8:1:2:aaaa::1'))).toEqual({ status: 'degraded' });
    expect((await jsonOf(await get(TOKEN, '2001:db8:1:3::1'))).accounts).toHaveLength(2);
  });

  it('does not count right tokens against the limit', async () => {
    const { app, deps } = build(TOKEN);
    await twoAccounts(deps);
    for (let i = 0; i < 25; i++) {
      const res = await app.request('/api/health', { headers: { authorization: `Bearer ${TOKEN}` } });
      expect((await jsonOf(res)).accounts).toHaveLength(2);
    }
  });

  it('ignores a bearer token when none is configured', async () => {
    const { app, deps } = build();
    await twoAccounts(deps);
    const res = await app.request('/api/health', { headers: { authorization: 'Bearer ' } });
    expect(await jsonOf(res)).toEqual({ status: 'degraded' });
  });

  it('is degraded for an enabled account the engine never started', async () => {
    const { app, deps } = build();
    deps.accounts.ids.push('idle-less');
    expect((await jsonOf(await app.request('/api/health'))).status).toBe('degraded');
  });

  it('answers version and update to anyone, the build and a missing update only to someone who has an account or the token', async () => {
    const { app, deps } = build(TOKEN);
    deps.users.add('u1');
    const behind = {
      current: '0.1.0',
      latest: '0.2.0',
      url: 'https://example.org/r',
      updateAvailable: true,
      disabled: false,
    };
    deps.system.updateStatus = async () => behind;
    const read = async (path: string, headers: Record<string, string> = {}) =>
      jsonOf(await app.request(path, { headers }));
    for (const headers of [{}, { authorization: 'Bearer wrong' }] as Record<string, string>[]) {
      expect(await read('/api/version', headers)).toEqual({ version: '0.1.0', sha: '' });
      expect(await read('/api/update', headers)).toEqual({
        current: '0.1.0',
        latest: null,
        updateAvailable: false,
        disabled: true,
      });
    }
    const cookie = await loginCookie(deps, { userId: 'u1' });
    for (const headers of [{ cookie }, { authorization: `Bearer ${TOKEN}` }] as Record<string, string>[]) {
      expect(await read('/api/version', headers)).toEqual({ version: '0.1.0', sha: 'test' });
      expect(await read('/api/update', headers)).toEqual(behind);
    }
  });

  it('logs a degraded check when what is wrong changes and once a minute, however many ask', async () => {
    let t = 1_000_000;
    const deps = createTestDeps();
    const lines: string[] = [];
    deps.log.warn = ((_o: unknown, msg: string) => void lines.push(msg)) as never;
    const { app } = createTestApp(deps, { routes: [(api) => registerSystemRoutes(api, () => t)] });
    await twoAccounts(deps);
    const ask = async (times: number) => {
      for (let i = 0; i < times; i++) await app.request('/api/health');
      return lines.filter((l) => l === 'health check: degraded').length;
    };
    expect(await ask(50)).toBe(1);
    deps.engine.fail('acc-1', 'ETIMEDOUT');
    expect(await ask(50)).toBe(2);
    t += 60_000;
    expect(await ask(50)).toBe(3);
  });

  it('reads the accounts once for the checks that arrive together', async () => {
    const { app, deps } = build();
    let reads = 0;
    deps.accounts.listEnabledIds = async () => {
      reads++;
      await new Promise((r) => setTimeout(r, 20));
      return [];
    };
    await Promise.all(Array.from({ length: 30 }, () => app.request('/api/health')));
    expect(reads).toBe(1);
    await app.request('/api/health');
    expect(reads).toBe(2);
  });

  it('keeps health and version, not update, reachable by a locked session', async () => {
    const { app, deps } = build();
    deps.users.add('u1');
    const cookie = await loginCookie(deps, { userId: 'u1', locked: true });
    expect((await app.request('/api/health', { headers: { cookie } })).status).toBe(200);
    expect((await app.request('/api/version', { headers: { cookie } })).status).toBe(200);
    expect((await app.request('/api/update', { headers: { cookie } })).status).toBe(423);
  });
});
