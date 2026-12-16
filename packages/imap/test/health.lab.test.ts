// The connection health invariants on Dovecot, through Toxiproxy: IDLE really runs, an endless reconnect
// is bounded and ends in a visible failure, and the health state keeps the age of the last good sync.
import { lab, labUser, toxiproxy } from '@plimail/lab';
import { ImapFlow, type ImapFlowOptions } from 'imapflow';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type ConnEvent, ConnectionManager, type ImapCredentials, type Timings } from '../src/index.ts';

// u1, read only: nothing here writes to the mailbox.
const lease = labUser('health');
const USER = lease.user;
afterAll(() => lease.dispose());
const direct: ImapCredentials = {
  host: lab.host,
  port: lab.imap.port,
  secure: false,
  user: USER,
  pass: lab.password,
};
let proxy: toxiproxy.LabProxy;
let proxied: ImapCredentials = direct;
beforeAll(async () => {
  proxy = await toxiproxy.createProxy('health');
  proxied = { ...direct, port: proxy.port };
});
afterAll(() => proxy?.remove());

function manager(
  creds: ImapCredentials,
  timings: Partial<Timings>,
  tick: (m: ConnectionManager) => Promise<void> = async () => {},
) {
  const events: ConnEvent[] = [];
  const errors: string[] = [];
  const clients: ImapFlow[] = [];
  const logger = {
    error: (_o: unknown, msg: string) => errors.push(msg),
    warn: () => {},
    info: () => {},
    debug: () => {},
    child: () => logger,
  };
  const m: ConnectionManager = new ConnectionManager({
    credentials: async () => creds,
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    createClient: (o: ImapFlowOptions) => {
      const c = new ImapFlow(o);
      clients.push(c);
      return c;
    },
    tick: () => tick(m),
    timings: { connectTimeoutMs: 2_000, ...timings },
    logger: logger as never,
  });
  m.on((e) => events.push(e));
  const persistent = () =>
    clients.filter((c) => (c as unknown as { options: ImapFlowOptions }).options.disableAutoIdle === false);
  return { m, events, errors, persistent };
}

async function until(cond: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Toxiproxy resets every connection `afterMs` after it opens: logins succeed, then the session dies. */
async function resetPeer(afterMs: number): Promise<void> {
  const res = await fetch(`${lab.toxiproxyApi}/proxies/${proxy.name}/toxics`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'reset_after',
      type: 'reset_peer',
      stream: 'downstream',
      attributes: { timeout: afterMs },
    }),
  });
  if (!res.ok) throw new Error(`toxiproxy reset_peer: ${res.status} ${await res.text()}`);
}

let current: ConnectionManager | null = null;
afterEach(async () => {
  await current?.shutdown();
  current = null;
  await proxy.heal();
});

describe('connection health on Dovecot', () => {
  it('IDLE runs most of the time while the interval ticks keep the pool busy', async () => {
    const { m } = manager(
      { ...direct, syncIntervalMs: 1_000 },
      { autoIdleDelayMs: 300, minSyncIntervalMs: 1_000, maxTickJitterMs: 1 },
      async (mm) => {
        await mm.withClient(USER, (c) => c.noop());
      },
    );
    current = m;
    expect(await m.start(USER)).toBe(true);
    await until(() => m.health(USER).state === 'idle', 5_000, 'IDLE');
    let idle = 0;
    let samples = 0;
    for (const end = Date.now() + 4_000; Date.now() < end; samples++) {
      if (m.health(USER).state === 'idle') idle++;
      await sleep(50);
    }
    expect(idle / samples).toBeGreaterThan(0.9);
  });

  it('an IDLE-capable account that never arms IDLE is detected and reported', async () => {
    // the arming delay outlasts the test: IDLE never starts, as when a tick cancels it every time
    const { m, events } = manager(direct, {
      autoIdleDelayMs: 60_000,
      minSyncIntervalMs: 120_000,
      healthCheckMs: 200,
    });
    current = m;
    expect(await m.start(USER)).toBe(true);
    await until(
      () => events.some((e) => e.type === 'warning' && e.kind === 'idle_not_running'),
      3_000,
      'the IDLE warning',
    );
    expect(m.health(USER)).toMatchObject({ idleExpected: true, idling: false, state: 'polling' });
    expect(m.health(USER).problem).toMatch(/not idling/);
  });

  it('a refused server is retried on a backoff, then reported failed loudly, and recovers', async () => {
    const { m, events, errors, persistent } = manager(proxied, {
      healthCheckMs: 100,
      reconnectBaseMs: 400,
      reconnectMaxMs: 5_000,
      reconnectFailAfter: 4,
      stableConnectionMs: 1_000,
    });
    current = m;
    expect(await m.start(USER)).toBe(true);
    await until(() => m.health(USER).idling, 5_000, 'IDLE');
    const synced = m.health(USER).lastSyncAt;

    await proxy.cut();
    const before = persistent().length;
    await sleep(4_000);
    // a health check every 100 ms: 40 connects in 4 s without the ladder; with it 0, 400, 800, 1600 ms apart
    const attempts = persistent().length - before;
    expect(attempts).toBeGreaterThanOrEqual(3);
    expect(attempts).toBeLessThanOrEqual(5);
    const h = m.health(USER);
    expect(h).toMatchObject({ state: 'failed', connected: false, lastSyncAt: synced });
    expect(h.problem).toMatch(/reconnects keep failing/);
    expect(h.lastSyncAgeMs).toBeGreaterThanOrEqual(4_000);
    expect(errors.filter((e) => /keeps failing/.test(e))).toHaveLength(1);
    expect(events.some((e) => e.type === 'account_error')).toBe(true);

    await proxy.heal();
    await until(() => m.health(USER).connected, 8_000, 'the reconnect');
    // failed until the session has held stableConnectionMs with a good sync
    expect(m.health(USER).state).toBe('failed');
    await until(() => m.health(USER).state === 'idle', 5_000, 'a stable session');
    expect(m.health(USER)).toMatchObject({ problem: null, lastError: null, reconnectAttempts: 0 });
  });

  it('a session dropped right after every login is bounded and reported, though each login succeeds', async () => {
    const { m, events, errors, persistent } = manager(proxied, {
      healthCheckMs: 100,
      reconnectBaseMs: 300,
      reconnectMaxMs: 5_000,
      reconnectFailAfter: 4,
      stableConnectionMs: 3_000,
    });
    current = m;
    await resetPeer(700);
    await m.start(USER);
    await sleep(5_000);
    // without the ladder: a new login about every 800 ms, forever, with nothing shown
    expect(persistent().length).toBeLessThanOrEqual(6);
    expect(events.filter((e) => e.type === 'warning' && e.kind === 'reconnect_failing')).toHaveLength(1);
    expect(errors.filter((e) => /keeps failing/.test(e))).toHaveLength(1);
    expect(m.health(USER).state).toBe('failed');
    expect(m.health(USER).lastError).not.toBeNull();
    expect(m.health(USER).problem).toMatch(/reconnects keep failing/);
  });

  it('a frozen persistent transport is force-closed and the account shows reconnecting, not idle', async () => {
    const { m } = manager(
      proxied,
      {
        healthCheckMs: 200,
        tickTimeoutMs: 1_500,
        poolStallTimeoutMs: 1_000,
        persistentCommandTimeoutMs: 1_000,
      },
      async (mm) => {
        await mm.withClient(USER, (c) => c.noop());
      },
    );
    current = m;
    expect(await m.start(USER)).toBe(true);
    await until(() => m.health(USER).state === 'idle', 5_000, 'IDLE');
    await proxy.hang();
    const t0 = Date.now();
    await m.syncNow(USER).catch(() => {});
    await until(() => !m.health(USER).connected, 4_000, 'the force-close');
    expect(Date.now() - t0).toBeLessThan(4_000);
    expect(['reconnecting', 'failed']).toContain(m.health(USER).state);
  });

  it('a poll-only account reports polling', async () => {
    const m = new ConnectionManager({
      credentials: async () => direct,
      policy: { allowInsecureTls: true, allowPrivateHosts: true },
      maxPersistentPerHost: 1,
    });
    current = m;
    expect(await m.start('a')).toBe(true);
    expect(await m.start('b')).toBe(true);
    expect(m.health('a').mode).toBe('persistent');
    expect(m.health('b')).toMatchObject({ mode: 'poll-only', state: 'polling' });
  });
});
