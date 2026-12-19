// The health invariants of the connection manager: bounded reconnects that end in a visible failure,
// and a per-account state whose last-sync age survives reconnects.
import type { Logger } from '@plimail/core';
import type { ImapFlow, ImapFlowOptions } from 'imapflow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeImap } from './fakeImap.ts';
import { ConnectionManager } from './manager.ts';
import type { ConnEvent, ImapCredentials } from './types.ts';

const MIN = 60_000;
const T0 = 1_000_000;
const creds: ImapCredentials = { host: 'imap.example.org', port: 993, secure: true, user: 'u', pass: 'p' };

function setup() {
  const control = { refuse: false };
  const created: FakeImap[] = [];
  const errors: string[] = [];
  const events: ConnEvent[] = [];
  const log = {
    error: (_o: unknown, msg: string) => errors.push(msg),
    warn: () => {},
    info: () => {},
    debug: () => {},
    child: () => log,
  } as unknown as Logger;
  const m = new ConnectionManager({
    credentials: async () => creds,
    createClient: (o: ImapFlowOptions) => {
      const c = new FakeImap(o, control.refuse ? new Error('connect ECONNREFUSED 93.184.216.10:993') : 'ok');
      created.push(c);
      return c as unknown as ImapFlow;
    },
    lookup: async () => [{ address: '93.184.216.10', family: 4 }],
    tick: async () => {},
    logger: log,
  });
  m.on((e) => events.push(e));
  const persistent = () => created.filter((c) => c.options.disableAutoIdle === false);
  const warnings = (kind: string) => events.filter((e) => e.type === 'warning' && e.kind === kind);
  return { m, control, persistent, errors, events, warnings };
}

describe('ConnectionManager health invariants', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: T0 });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reconnects after transport failures back off, then report the account failed', async () => {
    const t = setup();
    await t.m.start('a1');
    expect(t.m.health('a1')).toMatchObject({ state: 'idle', problem: null, reconnectAttempts: 1 });

    t.control.refuse = true;
    t.persistent()[0]?.drop();
    expect(t.m.health('a1').state).toBe('reconnecting');
    // 21 min of health checks every 90 s: 14 connects without a ladder
    await vi.advanceTimersByTimeAsync(21 * MIN);
    // the second attempt at once, then 30 s doubling: 6 more by the health check and the interval tick
    expect(t.persistent()).toHaveLength(7);
    expect(t.warnings('reconnect_failing')).toHaveLength(1);
    expect(t.errors.filter((e) => /keeps failing/.test(e))).toHaveLength(1);
    const h = t.m.health('a1');
    expect(h).toMatchObject({ state: 'failed', connected: false, reconnectAttempts: 7 });
    expect(h.problem).toMatch(/reconnects keep failing/);
    // the ladder tops out at 15 min between attempts
    const wait = Date.parse(h.reconnectAfter ?? '') - Date.now();
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(15 * MIN);

    // the server comes back: connected, but still reported failed until the session proves stable
    t.control.refuse = false;
    await vi.advanceTimersByTimeAsync(16 * MIN);
    expect(t.m.health('a1')).toMatchObject({ connected: true, idling: true, state: 'failed' });
    await vi.advanceTimersByTimeAsync(6 * MIN);
    expect(t.m.health('a1')).toMatchObject({
      state: 'idle',
      problem: null,
      lastError: null,
      reconnectAttempts: 0,
    });
    await t.m.shutdown();
  });

  it('a connection that drops right after every login is bounded and reported too', async () => {
    const t = setup();
    await t.m.start('a1');
    for (let i = 0; i < 14; i++) {
      await vi.advanceTimersByTimeAsync(90_000);
      const last = t.persistent().at(-1);
      if (last?.usable) last.drop();
    }
    // every login succeeds, so no other error shows; without the ladder: 15 connects
    expect(t.persistent().length).toBeLessThanOrEqual(8);
    expect(t.warnings('reconnect_failing')).toHaveLength(1);
    expect(t.m.health('a1')).toMatchObject({ state: 'failed' });
    expect(t.m.health('a1').lastError).toMatch(/keeps failing/);
    await t.m.shutdown();
  });

  it('keeps the last good sync across reconnects and warns when a disconnected account goes stale', async () => {
    const t = setup();
    await t.m.start('a1');
    const synced = t.m.health('a1').lastSyncAt;
    expect(synced).toBe(new Date(T0).toISOString());

    t.control.refuse = true;
    t.persistent()[0]?.drop();
    await vi.advanceTimersByTimeAsync(6 * MIN);
    const h = t.m.health('a1');
    expect(h.lastSyncAt).toBe(synced);
    expect(h.lastSyncAgeMs).toBe(6 * MIN);
    expect(h.state).toBe('failed');
    expect(t.warnings('sync_stale')).toHaveLength(1);
    await t.m.shutdown();
  });

  it('a poll-only account is polling; one that never synced is stale from its start', async () => {
    const t = setup();
    const m = new ConnectionManager({
      credentials: async () => creds,
      createClient: (o) => new FakeImap(o, 'ok') as unknown as ImapFlow,
      lookup: async () => [{ address: '93.184.216.10', family: 4 }],
      tick: async () => {
        throw new Error('Socket timeout');
      },
      maxPersistentPerHost: 1,
    });
    await t.m.start('a1');
    await m.start('first');
    await m.start('polled');
    expect(m.health('polled')).toMatchObject({ mode: 'poll-only', state: 'polling' });
    await vi.advanceTimersByTimeAsync(6 * MIN);
    expect(m.health('polled')).toMatchObject({ state: 'failed', lastSyncAt: null, lastSyncAgeMs: 6 * MIN });
    // five failed polls in a row come before the 5 min of staleness, and say more
    expect(m.health('polled').problem).toMatch(/keeps failing: 5 polls in a row/);
    await m.shutdown();
    await t.m.shutdown();
  });

  it('a poll-only account whose polls keep failing is reported failed with an account error, then clears', async () => {
    const control = { fail: true };
    const errors: string[] = [];
    const events: ConnEvent[] = [];
    const log = {
      error: (_o: unknown, msg: string) => errors.push(msg),
      warn: () => {},
      info: () => {},
      debug: () => {},
      child: () => log,
    } as unknown as Logger;
    const m = new ConnectionManager({
      credentials: async () => creds,
      createClient: (o) => new FakeImap(o, 'ok') as unknown as ImapFlow,
      lookup: async () => [{ address: '93.184.216.10', family: 4 }],
      // neither an auth failure nor a refusal: the class that used to fail every minute in silence
      tick: async ({ mode }) => {
        if (mode === 'poll-only' && control.fail) throw new Error('Poll-only sync timed out');
      },
      maxPersistentPerHost: 1,
      logger: log,
    });
    m.on((e) => events.push(e));
    await m.start('first');
    await m.start('polled');
    const errorsOf = () => events.filter((e) => e.type === 'account_error' && e.accountId === 'polled');
    const failing = () =>
      events.filter(
        (e) => e.type === 'warning' && e.kind === 'reconnect_failing' && e.accountId === 'polled',
      );

    // one failed poll is not a failure to show
    await vi.advanceTimersByTimeAsync(0);
    expect(errorsOf()).toHaveLength(0);
    expect(m.health('polled').lastError).toBeNull();

    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(errorsOf()).toHaveLength(1);
    expect(failing()).toHaveLength(1);
    expect(errors.filter((e) => /keeps failing/.test(e))).toHaveLength(1);
    expect(m.health('polled')).toMatchObject({ state: 'failed' });
    expect(m.health('polled').lastError).toMatch(/keeps failing.*Poll-only sync timed out/);

    // said once, not on every further poll
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(errorsOf()).toHaveLength(1);
    expect(failing()).toHaveLength(1);

    control.fail = false;
    await vi.advanceTimersByTimeAsync(MIN);
    expect(m.health('polled')).toMatchObject({ state: 'polling', lastError: null, problem: null });
    // the shown error is cleared for the client
    const shownAt = events.findIndex((e) => e.type === 'account_error' && e.accountId === 'polled');
    const cleared = events
      .slice(shownAt)
      .filter((e) => e.type === 'account_connected' && e.accountId === 'polled');
    expect(cleared).toHaveLength(1);
    await m.shutdown();
  });

  it('an account that failed to reconnect and was then moved to polling clears once its polls succeed', async () => {
    const control = { refuse: true };
    const events: ConnEvent[] = [];
    const log = {
      error: () => {},
      warn: () => {},
      info: () => {},
      debug: () => {},
      child: () => log,
    } as unknown as Logger;
    const m = new ConnectionManager({
      credentials: async () => creds,
      createClient: (o) =>
        new FakeImap(
          o,
          control.refuse ? new Error('connect ECONNREFUSED 93.184.216.10:993') : 'ok',
        ) as unknown as ImapFlow,
      lookup: async () => [{ address: '93.184.216.10', family: 4 }],
      tick: async () => {},
      maxPersistentPerHost: 1,
      logger: log,
    });
    m.on((e) => events.push(e));
    // 'z' holds the only persistent slot and cannot connect: the ladder ends in "keeps failing"
    await m.start('z');
    await vi.advanceTimersByTimeAsync(21 * MIN);
    expect(m.health('z')).toMatchObject({ state: 'failed' });
    expect(m.health('z').problem).toMatch(/reconnects keep failing/);

    // an older account of the host takes the slot: 'z' now polls, and its polls work
    control.refuse = false;
    await m.start('a');
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(m.health('z')).toMatchObject({ state: 'polling', lastError: null, problem: null });
    const cleared = events.filter((e) => e.type === 'account_connected' && e.accountId === 'z');
    expect(cleared.length).toBeGreaterThan(0);
    await m.shutdown();
  });

  it('an IDLE-capable connection that stops idling is reported polling once the check has seen it', async () => {
    const t = setup();
    await t.m.start('a1');
    const c = t.persistent()[0] as FakeImap;
    c.idling = false;
    expect(t.m.health('a1').state).toBe('syncing');
    await vi.advanceTimersByTimeAsync(3 * 90_000);
    expect(t.m.health('a1').state).toBe('polling');
    expect(t.m.health('a1').problem).toMatch(/not idling for 3 health checks/);
    await t.m.shutdown();
  });
});
