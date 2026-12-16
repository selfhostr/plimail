import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFactory } from './fakeImap.ts';
import { ConnectionManager } from './manager.ts';
import type { ConnEvent, TickHandler } from './types.ts';

// SPEC rule 37a: STATUS INBOX on a pooled session while the persistent one idles, compared with what IDLE said.
function setup(timings: Record<string, number> = {}) {
  const f = fakeFactory();
  const events: ConnEvent[] = [];
  const ticks: string[] = [];
  const warned: Record<string, unknown>[] = [];
  const tick: TickHandler = async (ctx) => {
    ticks.push(ctx.reason);
  };
  const logger = {
    debug() {},
    info() {},
    warn(o: Record<string, unknown>) {
      warned.push(o);
    },
    error() {},
    fatal() {},
    trace() {},
    child: () => logger,
  } as never;
  const m = new ConnectionManager({
    credentials: async () => ({ host: 'imap.example.org', port: 993, secure: true, user: 'u', pass: 'p' }),
    createClient: f.factory,
    lookup: async () => [{ address: '93.184.216.10', family: 4 }],
    tick,
    logger,
    timings: { idleProbeMs: 30_000, idleProbeGraceMs: 5_000, ...timings },
  });
  m.on((e) => events.push(e));
  const deaf = () => events.filter((e) => e.type === 'warning' && e.kind === 'idle_deaf');
  const live = () => f.created.find((c) => c.options.disableAutoIdle === false && !c.closed);
  const pooled = () => f.created.filter((c) => c.options.disableAutoIdle !== false);
  return { m, inbox: f.inbox, created: f.created, events, ticks, warned, deaf, live, pooled };
}

describe('ConnectionManager IDLE deafness probe', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function started(timings: Record<string, number> = {}) {
    const s = setup(timings);
    await s.m.start('a1');
    await vi.advanceTimersByTimeAsync(0); // the pool's prewarmed session
    const c = s.live();
    if (!c?.mailbox) throw new Error('no persistent session');
    c.mailbox.exists = 3;
    s.inbox.messages = 3;
    s.inbox.uidNext = 4;
    return { ...s, c };
  }

  it('new mail IDLE never announced is reported, counted in health, and fetched at once', async () => {
    const { m, inbox, ticks, warned, deaf } = await started();
    await m.probeIdle(); // baseline
    expect(deaf()).toHaveLength(0);
    inbox.messages = 4;
    inbox.uidNext = 5;
    const before = ticks.length;
    const run = m.probeIdle();
    await vi.advanceTimersByTimeAsync(5_000);
    await run;
    expect(deaf()).toHaveLength(1);
    expect(warned).toContainEqual(
      expect.objectContaining({ accountId: 'a1', signal: 'idle_deaf', serverMessages: 4, idleExists: 3 }),
    );
    expect(m.health('a1').idleProbe).toMatchObject({ misses: 1, lastError: null });
    expect(m.health('a1').idleProbe.lastMissAt).not.toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(ticks.slice(before)).toContain('new_mail');
    await m.shutdown();
  });

  it('an EXISTS that arrives within the grace is a working IDLE', async () => {
    const { m, inbox, c, deaf } = await started();
    await m.probeIdle();
    inbox.messages = 4;
    inbox.uidNext = 5;
    const run = m.probeIdle();
    await vi.advanceTimersByTimeAsync(1_000);
    c.announce(4);
    await vi.advanceTimersByTimeAsync(5_000);
    await run;
    expect(deaf()).toHaveLength(0);
    expect(m.health('a1').idleProbe.misses).toBe(0);
    await m.shutdown();
  });

  it('a delivery an expunge hid from the count is caught by UIDNEXT', async () => {
    const { m, inbox, deaf } = await started();
    await m.probeIdle();
    inbox.uidNext = 5; // one in, one out: MESSAGES still 3
    const run = m.probeIdle();
    await vi.advanceTimersByTimeAsync(5_000);
    await run;
    expect(deaf()).toHaveLength(1);
    await m.shutdown();
  });

  it('runs on its own timer, and not at all with idleProbeMs 0', async () => {
    const on = await started();
    on.inbox.messages = 4;
    await vi.advanceTimersByTimeAsync(36_000);
    expect(on.deaf()).toHaveLength(1);
    await on.m.shutdown();

    const off = await started({ idleProbeMs: 0 });
    off.inbox.messages = 4;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(off.deaf()).toHaveLength(0);
    expect(off.created.every((c) => c.statusCalls === 0)).toBe(true);
    await off.m.shutdown();
  });

  it('a failed STATUS says nothing about IDLE: recorded in health, no warning', async () => {
    const { m, inbox, deaf } = await started();
    inbox.fail = new Error('server went away');
    await m.probeIdle();
    expect(deaf()).toHaveLength(0);
    expect(m.health('a1').idleProbe.lastError).toContain('server went away');
    inbox.fail = undefined;
    // the failed session was closed, and the probe does not open another
    await m.probeIdle();
    expect(m.health('a1').idleProbe).toMatchObject({ skippedNoSession: 1 });
    expect(m.health('a1').idleProbe.lastError).toContain('server went away');
    // real work opens one; the next probe uses it
    await m.withClient('a1', async () => {});
    await m.probeIdle();
    expect(m.health('a1').idleProbe).toMatchObject({ lastError: null });
    expect(m.health('a1').idleProbe.lastProbeAt).not.toBeNull();
    await m.shutdown();
  });

  it('never logs in to probe: with no idle pooled session every cycle is skipped and counted', async () => {
    const { m, inbox, pooled, deaf } = await started();
    m.evictPool('a1');
    const before = pooled().length;
    inbox.messages = 9;
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(30_000);
    expect(pooled()).toHaveLength(before);
    expect(deaf()).toHaveLength(0);
    expect(m.health('a1').idleProbe).toMatchObject({ lastProbeAt: null, skippedNoSession: 10 });
    await m.shutdown();
  });

  it('reuses the idle pooled session, opens none, and never keeps it open by itself', async () => {
    const { m, pooled } = await started();
    expect(pooled()).toHaveLength(1);
    const [session] = pooled();
    // 20 probes over 10 minutes, the pool's idle TTL is 4 minutes
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(30_000);
    expect(pooled()).toHaveLength(1);
    expect(session?.statusCalls).toBeGreaterThanOrEqual(7);
    // retired at its TTL from the last real use, whatever the probes did meanwhile
    expect(session?.logoutCalls).toBe(1);
    const h = m.health('a1').idleProbe;
    expect(h.skippedNoSession).toBeGreaterThanOrEqual(10);
    expect(h.lastError).toBeNull();
    await m.shutdown();
  });

  it('a session that is not idling is not probed', async () => {
    const { m, inbox, c, created, deaf } = await started();
    c.idling = false;
    inbox.messages = 9;
    await m.probeIdle();
    expect(deaf()).toHaveLength(0);
    expect(created.every((x) => x.statusCalls === 0)).toBe(true);
    await m.shutdown();
  });

  it('an expired probe closes its pooled session: a pool of one is not held for minutes', async () => {
    const { m, inbox, pooled } = await started();
    const [session] = pooled();
    inbox.hang = true;
    const run = m.probeIdle();
    await vi.advanceTimersByTimeAsync(10_000);
    await run;
    expect(m.health('a1').idleProbe.lastError).toContain('IDLE probe STATUS timed out');
    expect(session?.closed).toBe(true);
    expect(m.health('a1').pool).toMatchObject({ size: 0, idle: 0 });
    inbox.hang = false;
    await expect(m.withClient('a1', async () => 'ok')).resolves.toBe('ok');
    await m.shutdown();
  });

  it('a session that keeps missing mail is replaced, at most once per period', async () => {
    const { m, inbox, c, events, live, ticks } = await started();
    const probe = async () => {
      // the probe needs an idle pooled session, as real work leaves one
      await m.withClient('a1', async () => {});
      const run = m.probeIdle();
      await vi.advanceTimersByTimeAsync(5_000);
      await run;
      await vi.advanceTimersByTimeAsync(0);
    };
    inbox.messages = 4;
    inbox.uidNext = 5;
    await probe();
    expect(c.closed).toBe(false);
    await probe();
    expect(c.closed).toBe(true);
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'disconnected', reason: 'IDLE session deaf to new mail' }),
    );
    expect(ticks.at(-1)).toBe('new_mail');
    const next = live();
    expect(next).toBeDefined();
    expect(next).not.toBe(c);
    expect(m.health('a1')).toMatchObject({ connected: true, state: 'idle', problem: null });
    // the new one is deaf too: within the period it is kept, reported, and the probe still fetches
    if (next?.mailbox) next.mailbox.exists = 3;
    await probe();
    await probe();
    expect(next?.closed).toBe(false);
    expect(m.health('a1')).toMatchObject({ state: 'polling', idleProbe: { misses: 4 } });
    expect(m.health('a1').problem).toBe('IDLE missed new mail 2 times on this session');
    await m.shutdown();
  });

  it('a session imapflow polls with NOOP after the server refused IDLE is not idling', async () => {
    const { m, inbox, c, created, events } = await started();
    (c as unknown as { skipIdle: boolean }).skipIdle = true;
    expect(c.idling).toBe(true);
    expect(m.health('a1')).toMatchObject({ idling: false, idleExpected: true });
    expect(m.health('a1').state).not.toBe('idle');
    inbox.messages = 9;
    await m.probeIdle();
    expect(created.every((x) => x.statusCalls === 0)).toBe(true);
    for (let i = 0; i < 3; i++) m.checkHealth();
    expect(events).toContainEqual(expect.objectContaining({ type: 'warning', kind: 'idle_not_running' }));
    await m.shutdown();
  });
});
