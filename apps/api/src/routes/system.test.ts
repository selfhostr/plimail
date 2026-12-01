import { describe, expect, it } from 'vitest';
import { createTestApp, createTestDeps, jsonOf, loginCookie } from '../testing.ts';
import { registerSystemRoutes } from './system.ts';

function build() {
  const deps = createTestDeps();
  const { app } = createTestApp(deps, { routes: [registerSystemRoutes] });
  return { app, deps };
}

describe('system routes', () => {
  it('answers health without a session, ok with no account', async () => {
    const { app } = build();
    const res = await app.request('/api/health?_=1');
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ status: 'ok', accounts: [] });
  });

  it('reports each enabled account and turns degraded when one fails (INV-12)', async () => {
    const { app, deps } = build();
    deps.accounts.ids.push('acc-1', 'acc-2');
    await deps.engine.start('acc-1');
    await deps.engine.start('acc-2');
    const ok = await jsonOf(await app.request('/api/health'));
    expect(ok.status).toBe('ok');
    expect(ok.accounts.map((a: { accountId: string }) => a.accountId)).toEqual(['acc-1', 'acc-2']);
    expect(ok.accounts[0]).toMatchObject({ connected: true, idling: true });
    deps.engine.fail('acc-2', 'AUTHENTICATIONFAILED');
    const bad = await jsonOf(await app.request('/api/health'));
    expect(bad.status).toBe('degraded');
    expect(bad.accounts[1].problem).toContain('AUTHENTICATIONFAILED');
    expect(bad.accounts[0].problem).toBeUndefined();
  });

  it('is degraded for an enabled account the engine never started', async () => {
    const { app, deps } = build();
    deps.accounts.ids.push('idle-less');
    expect((await jsonOf(await app.request('/api/health'))).status).toBe('degraded');
  });

  it('answers version and update without a session', async () => {
    const { app } = build();
    expect(await jsonOf(await app.request('/api/version'))).toEqual({ version: '0.1.0', sha: 'test' });
    expect(await jsonOf(await app.request('/api/update'))).toEqual({
      current: '0.1.0',
      latest: null,
      updateAvailable: false,
      disabled: true,
    });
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
