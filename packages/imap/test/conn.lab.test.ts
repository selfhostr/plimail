import { lab, labUser, OtherClient, toxiproxy } from '@plimail/lab';
import { ImapFlow, type ImapFlowOptions } from 'imapflow';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type ConnEvent,
  ConnectionManager,
  type ImapCredentials,
  PoolExhaustedError,
  ServerUnreachableError,
  StallError,
  type Timings,
} from '../src/index.ts';

// A mailbox and a Toxiproxy proxy of this file's own: a test can cut or freeze the proxy without touching
// anyone else's connection.
const lease = labUser('conn');
const USER = lease.user;
const direct: ImapCredentials = {
  host: lab.host,
  port: lab.imap.port,
  secure: false,
  user: USER,
  pass: lab.password,
};
let proxy: toxiproxy.LabProxy;
let proxied: ImapCredentials = direct;

function manager(
  creds: ImapCredentials,
  timings: Partial<Timings> = {},
  tick?: (client: ImapFlow) => Promise<void>,
  logger?: unknown,
) {
  const events: ConnEvent[] = [];
  const clients: ImapFlow[] = [];
  const m = new ConnectionManager({
    credentials: async () => creds,
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    createClient: (o: ImapFlowOptions) => {
      const c = new ImapFlow(o);
      clients.push(c);
      return c;
    },
    tick: async ({ client }) => {
      await tick?.(client);
    },
    timings,
    ...(logger ? { logger: logger as never } : {}),
  });
  m.on((e) => events.push(e));
  return { m, events, clients };
}

async function until(cond: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const mail = (subject: string) =>
  `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@lab.test>\r\nFrom: a@lab.test\r\nTo: ${USER}@lab.test\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;

let other: OtherClient;
let current: ConnectionManager | null = null;
beforeAll(async () => {
  other = await OtherClient.open({ user: USER });
  proxy = await toxiproxy.createProxy('conn');
  proxied = { ...direct, port: proxy.port };
});
afterAll(async () => {
  await other.close();
  await proxy?.remove();
  await lease.dispose();
});
afterEach(async () => {
  await current?.shutdown();
  current = null;
  await proxy.heal();
});

describe('ConnectionManager on Dovecot', () => {
  it('IDLE sees a new message in under 2 s', async () => {
    const { m, events } = manager(direct);
    current = m;
    expect(await m.start(USER)).toBe(true);
    await until(() => m.health(USER).idling, 10_000, 'IDLE to start');
    expect(m.health(USER)).toMatchObject({ idleExpected: true, idling: true, mode: 'persistent' });

    const sentAt = Date.now();
    await other.add('INBOX', mail('idle push'));
    await until(() => events.some((e) => e.type === 'exists_hint'), 2_000, 'exists_hint');
    expect(Date.now() - sentAt).toBeLessThan(2_000);
  });

  it('reconnects after Toxiproxy cuts the connection', async () => {
    // a reconnect refused during the cut waits reconnectBaseMs before the next one
    const { m, events, clients } = manager(proxied, { healthCheckMs: 500, reconnectBaseMs: 500 });
    current = m;
    expect(await m.start(USER)).toBe(true);
    await until(() => m.health(USER).idling, 10_000, 'IDLE to start');
    const first = clients[0];

    await proxy.cut();
    await until(() => events.some((e) => e.type === 'disconnected'), 5_000, 'the cut to be seen');
    expect(m.health(USER).connected).toBe(false);

    await proxy.heal();
    await until(() => m.health(USER).idling, 15_000, 'reconnect and IDLE');
    expect(m.health(USER).connected).toBe(true);
    expect(first?.usable).toBe(false);
    expect(events.filter((e) => e.type === 'account_connected').length).toBeGreaterThanOrEqual(2);

    // and the new session really receives pushes
    const before = events.filter((e) => e.type === 'exists_hint').length;
    await other.add('INBOX', mail('after reconnect'));
    await until(
      () => events.filter((e) => e.type === 'exists_hint').length > before,
      3_000,
      'push after reconnect',
    );
  });

  it('on-demand paths throw ServerUnreachableError while Toxiproxy cuts the connection', async () => {
    const { m } = manager(proxied, { connectTimeoutMs: 3_000 });
    current = m;
    expect(await m.start(USER)).toBe(true);
    await proxy.cut();
    // a fresh login and a pool grow both have to open a new connection through the cut proxy
    const fresh = await m.withFreshLogin(USER, async () => {}).catch((e: unknown) => e);
    expect(fresh).toBeInstanceOf(ServerUnreachableError);
    expect(fresh).toMatchObject({ unreachable: true });
    expect((fresh as ServerUnreachableError).cause).toBeInstanceOf(Error);
    const pooled = await m.withClient(USER, async (c) => c.noop()).catch((e: unknown) => e);
    expect(pooled).toBeInstanceOf(ServerUnreachableError);
    await proxy.heal();
  });

  it('a frozen transport is force-closed (no LOGOUT wait) and the account recovers', async () => {
    let probe = false;
    const timings = {
      healthCheckMs: 500,
      reconnectBaseMs: 500,
      tickTimeoutMs: 2_000,
      connectTimeoutMs: 2_000,
      poolStallTimeoutMs: 1_500,
    };
    const { m, events } = manager(proxied, timings, async (client) => {
      if (probe) await client.noop();
    });
    current = m;
    expect(await m.start(USER)).toBe(true);
    await until(() => m.health(USER).idling, 10_000, 'IDLE to start');
    // a pooled session, before the freeze
    await m.withClient(USER, async (c) => c.noop());

    await proxy.hang();
    probe = true;

    // the pooled command gets nothing back: cut by the stall timer, not left hanging
    const t0 = Date.now();
    await expect(m.withClient(USER, async (c) => c.noop())).rejects.toBeInstanceOf(StallError);
    expect(Date.now() - t0).toBeLessThan(4_000);

    // the persistent tick hits the wall clock; the session is force-closed at once. The interval tick's
    // first run is jittered over up to 30 s and may start after the freeze: syncNow then finds it running
    // and returns at once, and that tick, started no later than t1, is the one cut.
    const cutBy = timings.tickTimeoutMs + 1_500;
    const t1 = Date.now();
    await m.syncNow(USER);
    await until(
      () => events.some((e) => e.type === 'warning' && /wall-clock/.test(e.message)),
      cutBy,
      'the wall-clock cut',
    );
    expect(Date.now() - t1).toBeLessThan(cutBy);
    expect(m.health(USER).connected).toBe(false);

    await proxy.heal();
    probe = false;
    await until(() => m.health(USER).idling, 15_000, 'recovery');
    const status = await m.withClient(USER, (c) => c.status('INBOX', { messages: true }));
    expect(status ? status.messages : 0).toBeGreaterThan(0);
  });

  it('pool exhaustion queues instead of opening extra connections, then fails busy', async () => {
    const { m, clients } = manager(direct, { poolSize: 2, acquireTimeoutMs: 1_500 });
    current = m;
    await m.start(USER);
    const poolClients = () =>
      clients.filter((c) => (c as unknown as { options: ImapFlowOptions }).options.disableAutoIdle);
    // each held lease, in the order it got its session
    const held: Array<{ client: ImapFlow; release: () => void }> = [];
    const hold = () =>
      m.withClient(USER, async (c) => {
        await c.noop();
        await new Promise<void>((release) => held.push({ client: c, release }));
      });
    const leases = [hold(), hold()];
    await until(() => held.length === 2, 5_000, 'two leases');
    const opened = poolClients().length;
    expect(opened).toBe(2);

    let servedAt = 0;
    const queued = m.withClient(USER, async (c) => {
      servedAt = Date.now();
      return c;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(servedAt).toBe(0);
    expect(m.health(USER).pool).toMatchObject({ size: 2, waiting: 1 });
    const first = held.shift();
    first?.release();
    expect(await queued).toBe(first?.client);
    expect(poolClients()).toHaveLength(opened);

    // still at the ceiling: the next caller waits for the acquire timeout and is told busy
    leases.push(hold());
    await until(() => held.length === 2, 5_000, 'a third lease');
    await expect(m.withClient(USER, async () => 1)).rejects.toBeInstanceOf(PoolExhaustedError);
    expect(poolClients()).toHaveLength(opened);
    for (const h of held.splice(0)) h.release();
    await Promise.all(leases);
  });

  describe('idle pooled sessions', () => {
    const warns: string[] = [];
    const logger = {
      warn: (o: { err?: unknown }, msg?: string) => warns.push(`${msg ?? ''} ${JSON.stringify(o.err ?? '')}`),
      info: () => {},
      debug: () => {},
      error: () => {},
      child: () => logger,
    };
    const socketTimeouts = () => warns.filter((w) => /socket timeout/i.test(w));

    it('an idle pooled session is closed cleanly before the socket timeout, with no warning', async () => {
      warns.length = 0;
      const { m } = manager(direct, { socketTimeoutMs: 2_000, poolIdleTtlMs: 800 }, undefined, logger);
      current = m;
      await m.start(USER);
      await m.withClient(USER, async (c) => c.noop());
      expect(m.health(USER).pool.size).toBe(1);
      await until(() => m.health(USER).pool.size === 0, 3_000, 'the idle session to be retired');
      await new Promise((r) => setTimeout(r, 2_500));
      expect(socketTimeouts()).toEqual([]);
      // the next command simply logs in again
      expect(await m.withClient(USER, async (c) => c.usable)).toBe(true);
    });

    it('a genuine socket timeout is still logged loudly', async () => {
      warns.length = 0;
      // TTL off: the session outlives the socket timeout, as before the fix
      const { m } = manager(direct, { socketTimeoutMs: 1_000, poolIdleTtlMs: 0 }, undefined, logger);
      current = m;
      await m.start(USER);
      await m.withClient(USER, async (c) => c.noop());
      await until(() => socketTimeouts().length > 0, 4_000, 'the socket timeout warning');
      // the warning comes with the client's 'error'; the pool lets the session go on its 'close', just after
      await until(() => m.health(USER).pool.size === 0, 2_000, 'the timed-out session to leave the pool');
    });
  });
});
