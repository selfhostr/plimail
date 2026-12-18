import type { ImapFlow } from 'imapflow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PoolExhaustedError, ProviderRefusingError, StallError } from './errors.ts';
import { asFake, type ConnectBehaviour, type FakeImap, fakeFactory } from './fakeImap.ts';
import { AccountPool, type PoolDeps } from './pool.ts';

function pool(over: Partial<PoolDeps> = {}, plan: ConnectBehaviour[] = []) {
  const f = fakeFactory(plan);
  let blockedUntil = 0;
  const growErrors: unknown[] = [];
  const p = new AccountPool({
    open: async () => {
      const c = f.factory({});
      await c.connect();
      return c;
    },
    cap: () => 2,
    blockedUntil: () => blockedUntil,
    onGrowError: (e) => growErrors.push(e),
    onGrowOk: () => {},
    acquireTimeoutMs: 35_000,
    refreshTimeoutMs: 10_000,
    stallTimeoutMs: 45_000,
    idleTtlMs: 240_000,
    ...over,
  });
  return { p, created: f.created, growErrors, block: (until: number) => (blockedUntil = until) };
}

/** A lease that holds its client until released. */
function hold(p: AccountPool, opts = {}) {
  let done!: () => void;
  let client!: ImapFlow;
  const gate = new Promise<void>((r) => (done = r));
  const lease = p.lease(async (c) => {
    client = c;
    await gate;
    return c;
  }, opts);
  return { lease, release: () => done(), client: () => client };
}

describe('AccountPool', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('closes an unused session cleanly after the idle TTL, and opens a new one after', async () => {
    const { p, created } = pool({ idleTtlMs: 240_000 });
    await p.lease(async () => {});
    const first = created[0];
    expect(p.stats().idle).toBe(1);
    await vi.advanceTimersByTimeAsync(239_000);
    expect(p.stats().size).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(p.stats().size).toBe(0);
    expect(first?.logoutCalls).toBe(1);
    // the fake never answers LOGOUT: the socket is cut after the grace period
    await vi.advanceTimersByTimeAsync(2_500);
    expect(first?.closeCalls).toBeGreaterThan(0);
    await p.lease(async () => {});
    expect(created).toHaveLength(2);
  });

  it('does not expire a session that is in use or was reused', async () => {
    const { p, created } = pool({ idleTtlMs: 1_000 });
    await p.lease(async () => {});
    await vi.advanceTimersByTimeAsync(900);
    const h = hold(p);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(p.stats().size).toBe(1);
    expect(created[0]?.logoutCalls).toBe(0);
    h.release();
    await h.lease;
    await vi.advanceTimersByTimeAsync(1_100);
    expect(p.stats().size).toBe(0);
  });

  it('grows up to the cap and reuses idle sessions', async () => {
    const { p, created } = pool();
    await p.lease(async () => {});
    await p.lease(async () => {});
    expect(created).toHaveLength(1);
    const a = hold(p);
    const b = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    expect(created).toHaveLength(2);
    a.release();
    b.release();
    await Promise.all([a.lease, b.lease]);
    expect(p.stats()).toEqual({ size: 2, idle: 2, waiting: 0 });
  });

  it('queues at the ceiling instead of opening an extra connection, FIFO', async () => {
    const { p, created } = pool();
    const a = hold(p);
    const b = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    const order: string[] = [];
    const c = p.lease(async () => order.push('c'));
    const d = p.lease(async () => order.push('d'));
    await vi.advanceTimersByTimeAsync(0);
    expect(p.stats().waiting).toBe(2);
    expect(created).toHaveLength(2);
    a.release();
    await Promise.all([a.lease, c, d]);
    expect(order).toEqual(['c', 'd']);
    expect(created).toHaveLength(2);
    b.release();
    await b.lease;
  });

  it('fails a waiter with poolExhausted after the acquire timeout', async () => {
    const { p } = pool({ cap: () => 1 });
    const a = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    const waiting = p.lease(async () => 'never');
    const check = expect(waiting).rejects.toBeInstanceOf(PoolExhaustedError);
    await vi.advanceTimersByTimeAsync(34_999);
    expect(p.stats().waiting).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await check;
    expect(p.stats().waiting).toBe(0);
    a.release();
    await a.lease;
  });

  it('a session whose command failed is closed, not reused, and a waiter is served', async () => {
    const { p, created } = pool({ cap: () => 1 });
    const failing = p.lease(async () => {
      await Promise.resolve();
      throw new Error('NO bad');
    });
    const next = p.lease(async (c) => c);
    await expect(failing).rejects.toThrow('NO bad');
    const c = await next;
    expect(created[0]?.closed).toBe(true);
    expect(asFake(c)).toBe(created[1]);
  });

  it('refreshes a selected session with NOOP before handing it out, and drops one that does not answer', async () => {
    const { p, created } = pool();
    await p.lease(async (c) => asFake(c).mailboxOpen('INBOX'));
    const first = created[0] as FakeImap;
    await p.lease(async () => {});
    expect(first.noopCalls).toBe(1);
    first.noopBehaviour = 'hang';
    const lease = p.lease(async (c) => c);
    await vi.advanceTimersByTimeAsync(10_000);
    const c = await lease;
    expect(first.closed).toBe(true);
    expect(asFake(c)).toBe(created[1]);
  });

  it('never hands out a session the server closed in answer to the refresh NOOP', async () => {
    // Dovecot, to a session whose selected mailbox another session renamed or deleted:
    //   C: 7 NOOP
    //   S: * BYE IMAP session state is inconsistent, please relogin.
    // and the socket closes. imapflow's noop() swallows that and resolves: only `usable` tells.
    const { p, created } = pool();
    await p.lease(async (c) => asFake(c).mailboxOpen('INBOX'));
    const first = created[0] as FakeImap;
    first.noop = async () => {
      first.noopCalls++;
      first.close();
    };
    const c = await p.lease(async (c) => c);
    expect(first.noopCalls).toBe(1);
    expect(asFake(c)).toBe(created[1]);
    expect(asFake(c).usable).toBe(true);
    expect(p.stats().size).toBe(1);
  });

  it('cuts a lease after 45 s of silence and force-closes the session', async () => {
    const { p, created } = pool();
    const lease = p.lease((c) => asFake(c).hang());
    const check = expect(lease).rejects.toBeInstanceOf(StallError);
    await vi.advanceTimersByTimeAsync(44_000);
    expect(created[0]?.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await check;
    await expect(lease).rejects.toThrow('nothing received for 45s');
    expect(created[0]?.closeCalls).toBeGreaterThan(0);
    expect(created[0]?.logoutCalls).toBe(0);
    expect(p.stats().size).toBe(0);
  });

  it('never cuts a long command that keeps receiving data', async () => {
    const { p } = pool();
    const lease = p.lease(async (c) => {
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 20_000));
        asFake(c).received += 100;
      }
      return 'done';
    });
    await vi.advanceTimersByTimeAsync(200_000);
    await expect(lease).resolves.toBe('done');
  });

  it('APPEND opts out of the stall timer', async () => {
    const { p } = pool();
    const lease = p.lease(() => new Promise((r) => setTimeout(() => r('ok'), 120_000)), {
      stallTimeout: false,
    });
    await vi.advanceTimersByTimeAsync(120_000);
    await expect(lease).resolves.toBe('ok');
  });

  it('background work leaves the last idle session to the user', async () => {
    const { p, created } = pool();
    await p.lease(async () => {});
    expect(created).toHaveLength(1);
    // one idle session, room to grow: background opens a second one
    await p.lease(async () => {}, { background: true });
    expect(created).toHaveLength(2);
    // two idle: background takes one
    await p.lease(async () => {}, { background: true });
    expect(created).toHaveLength(2);
  });

  it('while the provider refuses: reuse an idle session, fail fast instead of a new login', async () => {
    const { p, created, block } = pool();
    await p.lease(async () => {});
    block(Date.now() + 60_000);
    const a = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    expect(asFake(a.client())).toBe(created[0]);
    await expect(p.lease(async () => {})).rejects.toBeInstanceOf(ProviderRefusingError);
    expect(created).toHaveLength(1);
    a.release();
    await a.lease;
  });

  it('a failed grow is reported and frees its slot', async () => {
    const { p, growErrors, created } = pool({ cap: () => 1 }, [new Error('Too many connections')]);
    await expect(p.lease(async () => {})).rejects.toThrow('Too many connections');
    expect(growErrors).toHaveLength(1);
    await p.lease(async () => {});
    expect(created).toHaveLength(2);
  });

  it('a pooled session closed by the server leaves the pool and wakes a waiter', async () => {
    const { p, created } = pool({ cap: () => 1 });
    const a = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    const waiting = p.lease(async (c) => c);
    await vi.advanceTimersByTimeAsync(0);
    created[0]?.drop();
    a.release();
    await expect(a.lease).resolves.toBeDefined();
    expect(asFake(await waiting)).toBe(created[1]);
  });

  it('prewarm opens one idle session into an empty pool only, and never queues', async () => {
    const { p, created } = pool({ cap: () => 1 });
    await p.prewarm();
    expect(p.stats()).toEqual({ size: 1, idle: 1, waiting: 0 });
    const a = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    await p.prewarm();
    expect(p.stats()).toEqual({ size: 1, idle: 0, waiting: 0 });
    expect(created).toHaveLength(1);
    a.release();
    await a.lease;
  });

  it('evict closes idle sessions at once and rejects waiters', async () => {
    const { p, created } = pool({ cap: () => 2 });
    await p.prewarm();
    const a = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    const b = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    const waiting = p.lease(async () => {});
    p.evict();
    await expect(waiting).rejects.toThrow('IMAP pool evicted');
    a.release();
    b.release();
    await Promise.all([a.lease, b.lease]);
    expect(created.every((c) => c.closed)).toBe(true);
    expect(p.stats()).toEqual({ size: 0, idle: 0, waiting: 0 });
  });

  it('evict lets a leased session finish its command, then closes it on release', async () => {
    const { p } = pool({ cap: () => 2 });
    const a = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    const b = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    b.release();
    await b.lease;
    p.evict();
    // the idle one goes now; the one in use is not cut under its command
    expect(asFake(b.client()).closed).toBe(true);
    expect(asFake(a.client()).closed).toBe(false);
    expect(p.stats()).toEqual({ size: 1, idle: 0, waiting: 0 });
    a.release();
    await expect(a.lease).resolves.toBe(a.client());
    expect(asFake(a.client()).closed).toBe(true);
    expect(p.stats()).toEqual({ size: 0, idle: 0, waiting: 0 });
    // the next lease gets a session of the new generation
    await p.lease(async (c) => expect(c).not.toBe(a.client()));
  });

  it('an evicted session in use still counts against the cap until released, and its slot goes to a waiter', async () => {
    const { p, created } = pool({ cap: () => 1 });
    const a = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    p.evict();
    const next = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    // no second login while the evicted one is open
    expect(created).toHaveLength(1);
    expect(p.stats()).toEqual({ size: 1, idle: 0, waiting: 1 });
    a.release();
    await a.lease;
    await vi.advanceTimersByTimeAsync(0);
    expect(created).toHaveLength(2);
    expect(next.client()).toBe(created[1]);
    next.release();
    await next.lease;
  });

  it('an evicted session whose command hangs is cut after the stall timeout, even with the watchdog off', async () => {
    const { p, created } = pool({ cap: () => 1, stallTimeoutMs: 45_000 });
    const hung = p.lease(async (c) => asFake(c).hang(), { stallTimeout: false });
    hung.catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    p.evict();
    await vi.advanceTimersByTimeAsync(44_000);
    expect(created[0]?.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(created[0]?.closed).toBe(true);
    await expect(hung).rejects.toThrow('Connection not available');
    expect(p.stats()).toEqual({ size: 0, idle: 0, waiting: 0 });
  });

  it('an evicted session that the server drops frees its slot at once', async () => {
    const { p, created } = pool({ cap: () => 1 });
    const a = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    p.evict();
    created[0]?.drop();
    expect(p.stats()).toEqual({ size: 0, idle: 0, waiting: 0 });
    a.release();
    await a.lease;
  });

  it('evict with now cuts the sessions in use too, and those an earlier evict left draining', async () => {
    const { p, created } = pool({ cap: () => 2 });
    const a = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    p.evict();
    const b = hold(p);
    await vi.advanceTimersByTimeAsync(0);
    p.evict('IMAP pool evicted', { now: true });
    expect(created.map((c) => c.closed)).toEqual([true, true]);
    expect(p.stats()).toEqual({ size: 0, idle: 0, waiting: 0 });
    a.release();
    b.release();
    await Promise.all([a.lease, b.lease].map((l) => l.catch(() => {})));
  });

  it('an acquire refreshing a session when the pool is evicted gets an error and the session is closed', async () => {
    const { p, created } = pool({ cap: () => 1 });
    await p.lease(async (c) => {
      // a selected mailbox: the next acquire refreshes with a NOOP first
      asFake(c).mailbox = { path: 'INBOX' };
    });
    const fake = created[0] as FakeImap;
    fake.noopBehaviour = 'hang';
    const taking = p.lease(async () => {});
    taking.catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    p.evict();
    fake.noopBehaviour = 'ok';
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(taking).rejects.toThrow();
    expect(fake.closed).toBe(true);
    expect(p.stats()).toEqual({ size: 0, idle: 0, waiting: 0 });
  });
});
