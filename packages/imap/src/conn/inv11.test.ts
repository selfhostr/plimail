// INV-11 (specs/invariants.md): an account in error is visible. Every path that gives up on an
// account (connect, reconnect, persistent tick, poll-only tick) goes through one recorder that
// classifies the failure, emits `account_error { accountId, error, code }` once, and logs it. The
// engine writes the database before it announces (engine/engine.test.ts, INV-11).
import { readFileSync } from 'node:fs';
import type { Logger } from '@plimail/core';
import type { ImapFlow, ImapFlowOptions } from 'imapflow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeImap, serverError } from './fakeImap.ts';
import { ConnectionManager } from './manager.ts';
import type { ConnEvent, ImapCredentials, TickHandler } from './types.ts';

const MIN = 60_000;
const creds: ImapCredentials = { host: 'imap.example.org', port: 993, secure: true, user: 'u', pass: 'p' };

function setup(
  opts: { connect?: () => Error | 'ok'; tick?: TickHandler; maxPersistentPerHost?: number } = {},
) {
  const events: ConnEvent[] = [];
  const logged: Array<{ level: string; accountId: unknown; msg: string }> = [];
  const logger = (level: string) => (obj: unknown, msg?: string) =>
    void logged.push({
      level,
      accountId: (obj as { accountId?: unknown } | null)?.accountId,
      msg: msg ?? '',
    });
  const log = {
    error: logger('error'),
    warn: logger('warn'),
    info: logger('info'),
    debug: logger('debug'),
    child: () => log,
  } as unknown as Logger;
  const m = new ConnectionManager({
    credentials: async () => creds,
    createClient: (o: ImapFlowOptions) => new FakeImap(o, opts.connect?.() ?? 'ok') as unknown as ImapFlow,
    lookup: async () => [{ address: '93.184.216.10', family: 4 }],
    tick: opts.tick ?? (async () => {}),
    ...(opts.maxPersistentPerHost ? { maxPersistentPerHost: opts.maxPersistentPerHost } : {}),
    logger: log,
  });
  m.on((e) => events.push(e));
  const errors = (id: string) =>
    events.filter(
      (e): e is Extract<ConnEvent, { type: 'account_error' }> =>
        e.type === 'account_error' && e.accountId === id,
    );
  /** Shown errors and clears of one account, in order: an error is never repeated without a clear between. */
  const shownThenCleared = (id: string) =>
    events
      .filter((e) => (e.type === 'account_error' || e.type === 'account_connected') && e.accountId === id)
      .map((e) => e.type);
  const connected = (id: string) =>
    events.filter((e) => e.type === 'account_connected' && e.accountId === id);
  const logsFor = (id: string) =>
    logged.filter((l) => l.accountId === id && ['warn', 'error'].includes(l.level));
  return { m, events, errors, connected, logsFor, shownThenCleared };
}

describe('INV-11: an account in error is visible', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('INV-11: a failed connect shows with its code and raw text, and is logged', async () => {
    const t = setup({ connect: () => serverError('Authentication failed.', 'AUTHENTICATIONFAILED') });
    await t.m.start('a1');
    expect(t.errors('a1')).toMatchObject([{ code: 'auth_failed' }]);
    expect(t.errors('a1')[0]?.error).toMatch(/Authentication failed/);
    expect(t.logsFor('a1').length).toBeGreaterThan(0);
    expect(t.m.health('a1').lastError).toMatch(/Authentication failed/);
    await t.m.shutdown();
  });

  it('INV-11: a persistent tick that fails to authenticate shows, once, and is logged', async () => {
    let fail = false;
    const t = setup({
      tick: async ({ reason }) => {
        if (fail && reason !== 'initial') throw new Error('Authentication failed.');
      },
    });
    await t.m.start('a1');
    expect(t.errors('a1')).toHaveLength(0);
    fail = true;
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(t.errors('a1')).toMatchObject([{ code: 'auth_failed' }]);
    expect(t.logsFor('a1').length).toBeGreaterThan(0);
    // many failing ticks and reconnects: one error, and no account_connected between failures
    expect(t.shownThenCleared('a1')).toEqual(['account_connected', 'account_error']);
    await t.m.shutdown();
  });

  // The other reconnect path (runConnect): the health check or a manual sync reconnects before the
  // interval tick does. A login is still not a success: the shown error stays until a tick succeeds.
  for (const via of ['checkHealth', 'syncNow'] as const) {
    it(`INV-11: a reconnect through ${via} after a failing tick keeps the error shown`, async () => {
      let fail = false;
      const t = setup({
        tick: async () => {
          if (fail) throw new Error('Authentication failed.');
        },
      });
      await t.m.start('a1');
      fail = true;
      await vi.advanceTimersByTimeAsync(3 * MIN);
      expect(t.shownThenCleared('a1')).toEqual(['account_connected', 'account_error']);
      // the auth cooldown ends before the next interval tick
      vi.setSystemTime(Date.now() + 7 * MIN);
      if (via === 'checkHealth') t.m.checkHealth();
      else await t.m.syncNow('a1');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.shownThenCleared('a1')).toEqual(['account_connected', 'account_error']);
      expect(t.m.health('a1').lastError).toMatch(/Authentication failed/);
      // once a tick succeeds, the error clears with one account_connected
      fail = false;
      await vi.advanceTimersByTimeAsync(20 * MIN);
      expect(t.shownThenCleared('a1')).toEqual(['account_connected', 'account_error', 'account_connected']);
      expect(t.m.health('a1').lastError).toBeNull();
      await t.m.shutdown();
    });
  }

  // The third path that (re)enters an account: a persistent account in error moved to poll-only by the
  // host budget (an older account on the same host starts). Entering poll-only is not a success either.
  it('INV-11: a persistent account in error moved to poll-only keeps the error shown', async () => {
    let fail = false;
    const t = setup({
      maxPersistentPerHost: 1,
      tick: async ({ accountId }) => {
        if (fail && accountId === 'b') throw new Error('Authentication failed.');
      },
    });
    await t.m.start('b');
    fail = true;
    await vi.advanceTimersByTimeAsync(3 * MIN);
    expect(t.shownThenCleared('b')).toEqual(['account_connected', 'account_error']);
    // 'a' sorts first on the host: it takes the one persistent slot and 'b' polls
    await t.m.start('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.m.health('b').mode).toBe('poll-only');
    expect(t.shownThenCleared('b')).toEqual(['account_connected', 'account_error']);
    expect(t.m.health('b').lastError).toMatch(/Authentication failed/);
    // a poll that succeeds clears it, with one account_connected
    fail = false;
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(t.shownThenCleared('b')).toEqual(['account_connected', 'account_error', 'account_connected']);
    expect(t.m.health('b').lastError).toBeNull();
    await t.m.shutdown();
  });

  // After a restart the error lives only in the database (AccountErrors is in memory): a login must not
  // announce the account, or the engine clears the stored error although no tick succeeded.
  it('INV-11: a fresh manager whose ticks all fail never announces the account, then once on success', async () => {
    let fail = true;
    const t = setup({
      tick: async () => {
        if (fail) throw new Error('Authentication failed.');
      },
    });
    await t.m.start('a1');
    expect(t.connected('a1')).toHaveLength(0);
    expect(t.m.health('a1').lastSyncAt).toBeNull();
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(t.shownThenCleared('a1')).toEqual(['account_error']);
    fail = false;
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(t.shownThenCleared('a1')).toEqual(['account_error', 'account_connected']);
    await t.m.shutdown();
  });

  it('INV-11: a fresh poll-only account whose polls all fail never announces it, then once on success', async () => {
    let fail = true;
    const t = setup({
      maxPersistentPerHost: 1,
      tick: async ({ mode }) => {
        if (fail && mode === 'poll-only') throw new Error('Authentication failed.');
      },
    });
    await t.m.start('first');
    await t.m.start('polled');
    expect(t.m.health('polled').mode).toBe('poll-only');
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(t.shownThenCleared('polled')).toEqual(['account_error']);
    fail = false;
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(t.shownThenCleared('polled')).toEqual(['account_error', 'account_connected']);
    await t.m.shutdown();
  });

  it('INV-11: a poll-only tick that fails to authenticate shows too', async () => {
    let fail = false;
    const t = setup({
      maxPersistentPerHost: 1,
      tick: async ({ mode }) => {
        if (fail && mode === 'poll-only') throw new Error('Authentication failed.');
      },
    });
    // the host budget holds one persistent connection: the second account polls
    await t.m.start('first');
    await t.m.start('polled');
    fail = true;
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(t.errors('polled')).toMatchObject([{ code: 'auth_failed' }]);
    expect(t.logsFor('polled').length).toBeGreaterThan(0);
    expect(t.errors('first')).toHaveLength(0);
    await t.m.shutdown();
  });

  it('INV-11: a reconnect that never succeeds ends in an error log and an account_error', async () => {
    let refuse = false;
    const created: FakeImap[] = [];
    const events: ConnEvent[] = [];
    const errorLogs: string[] = [];
    const log = {
      error: (_o: unknown, msg: string) => void errorLogs.push(msg),
      warn: () => {},
      info: () => {},
      debug: () => {},
      child: () => log,
    } as unknown as Logger;
    const m = new ConnectionManager({
      credentials: async () => creds,
      createClient: (o: ImapFlowOptions) => {
        const c = new FakeImap(o, refuse ? new Error('connect ECONNREFUSED 93.184.216.10:993') : 'ok');
        created.push(c);
        return c as unknown as ImapFlow;
      },
      lookup: async () => [{ address: '93.184.216.10', family: 4 }],
      tick: async () => {},
      logger: log,
    });
    m.on((e) => events.push(e));
    await m.start('a1');
    refuse = true;
    created.at(-1)?.drop();
    await vi.advanceTimersByTimeAsync(30 * MIN);
    const shown = events.filter((e) => e.type === 'account_error');
    expect(shown.length).toBeGreaterThan(0);
    expect(shown[0]).toMatchObject({ accountId: 'a1', code: 'connection' });
    expect(errorLogs.some((l) => /keeps failing/.test(l))).toBe(true);
    await m.shutdown();
  });

  it('INV-11: an unchanged error is not repeated, and a success clears it only if one was shown', async () => {
    let fail = true;
    const t = setup({
      tick: async ({ reason }) => {
        if (fail && reason !== 'initial') throw new Error('Authentication failed.');
      },
    });
    await t.m.start('a1');
    expect(t.shownThenCleared('a1')).toEqual(['account_connected']); // first connect: nothing to clear
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(t.shownThenCleared('a1')).toEqual(['account_connected', 'account_error']);
    fail = false;
    await vi.advanceTimersByTimeAsync(20 * MIN);
    const settled = t.shownThenCleared('a1');
    expect(settled).toEqual(['account_connected', 'account_error', 'account_connected']);
    // healthy from here: no error to clear, so no further account_connected
    const count = settled.length;
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(t.shownThenCleared('a1')).toHaveLength(count);
    await t.m.shutdown();
  });

  it('INV-11: account_error is emitted from the one recorder only', () => {
    const src = readFileSync(new URL('./manager.ts', import.meta.url), 'utf8');
    const emits = [...src.matchAll(/type:\s*'account_error'/g)];
    expect(emits).toHaveLength(1);
    const at = emits[0]?.index ?? 0;
    const recorder = src.indexOf('private recordError(');
    const nextMember = src.indexOf('\n  private ', recorder + 1);
    expect(at).toBeGreaterThan(recorder);
    expect(at).toBeLessThan(nextMember);
  });
});
