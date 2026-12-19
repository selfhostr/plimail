import type { ImapFlow } from 'imapflow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WithClient } from '../status/index.ts';
import { PoolExhaustedError, ProviderRefusingError } from './errors.ts';
import { asFake, type ConnectBehaviour, fakeFactory, serverError } from './fakeImap.ts';
import {
  ConnectionManager,
  type ConnectionManagerOptions,
  parseMaxPersistentPerHost,
  parseSyncIntervalFloorSeconds,
} from './manager.ts';
import type { ConnEvent, ImapCredentials, TickHandler } from './types.ts';

const MIN = 60_000;

function creds(over: Partial<ImapCredentials> = {}): ImapCredentials {
  return { host: 'imap.example.org', port: 993, secure: true, user: 'u', pass: 'p', ...over };
}

function setup(
  opts: {
    plan?: ConnectBehaviour[];
    accounts?: Record<string, ImapCredentials | null>;
    tick?: TickHandler;
  } & Partial<ConnectionManagerOptions> = {},
) {
  const f = fakeFactory(opts.plan ?? []);
  const accounts: Record<string, ImapCredentials | null> = opts.accounts ?? { a1: creds() };
  const events: ConnEvent[] = [];
  const ticks: Array<{ accountId: string; reason: string; mode: string; client: ImapFlow }> = [];
  const tick: TickHandler =
    opts.tick ??
    (async (ctx) => {
      ticks.push(ctx);
    });
  const m = new ConnectionManager({
    credentials: opts.credentials ?? (async (id) => accounts[id] ?? null),
    createClient: f.factory,
    lookup: async () => [{ address: '93.184.216.10', family: 4 }],
    tick,
    ...(opts.maxPersistentPerHost !== undefined ? { maxPersistentPerHost: opts.maxPersistentPerHost } : {}),
    ...(opts.syncIntervalFloorMs !== undefined ? { syncIntervalFloorMs: opts.syncIntervalFloorMs } : {}),
    // the IDLE deafness probe opens pooled sessions: only the tests about it turn it on
    timings: { idleProbeMs: 0, ...opts.timings },
    ...(opts.logger ? { logger: opts.logger } : {}),
    ...(opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
  });
  m.on((e) => events.push(e));
  const ofType = <K extends ConnEvent['type']>(type: K) =>
    events.filter((e): e is Extract<ConnEvent, { type: K }> => e.type === type);
  return { m, created: f.created, plan: f.plan, inbox: f.inbox, accounts, events, ofType, ticks };
}

const persistent = (created: ReturnType<typeof setup>['created']) =>
  created.filter((c) => c.options.disableAutoIdle === false);

describe('ConnectionManager', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    // tick jitter = half the window: 15 s for the 60 s default, 7.5 s for 15 s
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('hands out withClient as the WithClient the sync and action layers take', async () => {
    const { m } = setup();
    await m.start('a1');
    const w: WithClient = m.withClient;
    await expect(w('a1', async (c) => asFake(c).options.disableAutoIdle)).resolves.toBe(true);
    await m.shutdown();
  });

  it('start: one persistent IDLE connection on INBOX, an initial tick, account_connected', async () => {
    const { m, created, ticks, ofType } = setup();
    await expect(m.start('a1')).resolves.toBe(true);
    const [c] = persistent(created);
    expect(c?.options.autoIdleDelay).toBe(3_000);
    expect(c?.mailbox).toEqual({ path: 'INBOX' });
    expect(ticks).toMatchObject([{ accountId: 'a1', reason: 'initial', mode: 'persistent' }]);
    expect(ofType('account_connected')).toHaveLength(1);
    expect(m.health('a1')).toMatchObject({
      mode: 'persistent',
      connected: true,
      idling: true,
      idleExpected: true,
    });
    await m.shutdown();
  });

  it('opens INBOX with SELECT by default: the persistent session also writes INBOX flags', async () => {
    const { m, created } = setup();
    await m.start('a1');
    expect(persistent(created)[0]?.opens).toEqual([{ path: 'INBOX', readOnly: false }]);
    await m.shutdown();
  });

  it('readOnly: the IDLE session opens INBOX with EXAMINE, on every reconnect too', async () => {
    const { m, created } = setup({ readOnly: true });
    await m.start('a1');
    persistent(created)[0]?.close();
    await vi.advanceTimersByTimeAsync(80_000);
    const sessions = persistent(created);
    expect(sessions).toHaveLength(2);
    for (const c of sessions) {
      expect(c.opens).toEqual([{ path: 'INBOX', readOnly: true }]);
    }
    expect(m.health('a1')).toMatchObject({ connected: true, idling: true });
    await m.shutdown();
  });

  it('readOnly: withPersistent hands out a client that refuses writes and EXAMINEs', async () => {
    const { m, created } = setup({ readOnly: true });
    await m.start('a1');
    const store = vi.fn();
    Object.assign(persistent(created)[0] as object, { messageFlagsAdd: store });
    await expect(
      m.withPersistent('a1', (c) => c.messageFlagsAdd('1', ['\\Seen'], { uid: true })),
    ).rejects.toMatchObject({ name: 'ReadOnlyError' });
    expect(store).not.toHaveBeenCalled();
    await m.withPersistent('a1', (c) => c.mailboxOpen('Archive'));
    expect(persistent(created)[0]?.opens.at(-1)).toEqual({
      path: 'Archive',
      readOnly: true,
    });
    await m.shutdown();
  });

  it('a tick that reconnects a dropped persistent session announces account_connected', async () => {
    const { m, created, ofType } = setup();
    await m.start('a1');
    expect(ofType('account_connected')).toHaveLength(1);
    persistent(created)[0]?.close();
    expect(m.health('a1').connected).toBe(false);
    // the first interval tick (60 s + jitter) comes before the 90 s health check
    await vi.advanceTimersByTimeAsync(80_000);
    expect(persistent(created)).toHaveLength(2);
    expect(m.health('a1').connected).toBe(true);
    expect(ofType('account_connected')).toHaveLength(2);
    await m.shutdown();
  });

  it('joinableConnect covers a connect from login to the end of its first tick, and says how it ended', async () => {
    let release = () => {};
    let seen: Promise<boolean> | null = null;
    const { m } = setup({
      tick: async () => {
        seen = m.joinableConnect('a1');
        await new Promise<void>((r) => {
          release = r;
        });
      },
    });
    expect(m.joinableConnect('a1')).toBeNull();
    const started = m.start('a1');
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).not.toBeNull();
    expect(m.health('a1').connected).toBe(true);
    const joined = m.joinableConnect('a1');
    expect(joined).not.toBeNull();
    release();
    await expect(started).resolves.toBe(true);
    await expect(joined).resolves.toBe(true);
    expect(m.joinableConnect('a1')).toBeNull();
    await m.shutdown();
  });

  it('a first tick going on over a dropped connection is not worth joining', async () => {
    let release = () => {};
    const { m, created } = setup({
      tick: () =>
        new Promise<void>((r) => {
          release = r;
        }),
    });
    const started = m.start('a1');
    await vi.advanceTimersByTimeAsync(0);
    expect(m.joinableConnect('a1')).not.toBeNull();
    persistent(created)[0]?.close();
    // the tick still runs (until its timeout): a retry must not wait for it
    expect(m.joinableConnect('a1')).toBeNull();
    release();
    await started;
    await m.shutdown();
  });

  it('start is idempotent on a live account', async () => {
    const { m, created } = setup();
    await m.start('a1');
    await m.start('a1');
    expect(persistent(created)).toHaveLength(1);
    expect(persistent(created)[0]?.closed).toBe(false);
    await m.shutdown();
  });

  it('a tick runs on the interval after a jitter, and on new mail pushed through IDLE', async () => {
    const { m, created, ticks, ofType } = setup();
    await m.start('a1');
    await vi.advanceTimersByTimeAsync(30_000 + 60_000);
    expect(ticks.filter((t) => t.reason === 'interval').length).toBeGreaterThanOrEqual(1);
    const c = persistent(created)[0];
    c?.emit('exists', { path: 'INBOX', count: 3, prevCount: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(ofType('exists_hint')).toEqual([{ type: 'exists_hint', accountId: 'a1', delta: 2 }]);
    expect(ticks.at(-1)?.reason).toBe('new_mail');
    await m.shutdown();
  });

  it('mail that arrives during a tick runs exactly one more tick afterwards', async () => {
    let release!: () => void;
    const reasons: string[] = [];
    const { m, created } = setup({
      tick: async ({ reason }) => {
        reasons.push(reason);
        if (reason === 'manual') await new Promise<void>((r) => (release = r));
      },
    });
    await m.start('a1');
    const sync = m.syncNow('a1');
    await vi.advanceTimersByTimeAsync(0);
    const c = persistent(created)[0];
    c?.emit('exists', { path: 'INBOX', count: 2, prevCount: 1 });
    c?.emit('exists', { path: 'INBOX', count: 3, prevCount: 2 });
    release();
    await sync;
    await vi.advanceTimersByTimeAsync(0);
    expect(reasons).toEqual(['initial', 'manual', 'new_mail']);
    await m.shutdown();
  });

  it('hands the flag changes heard over the debounce window to the engine', async () => {
    const { m, created, ofType } = setup();
    await m.start('a1');
    const c = persistent(created)[0];
    c?.emit('flags', { path: 'INBOX', seq: 4, uid: 40, flags: new Set(['\\Seen']) });
    c?.emit('flags', { path: 'INBOX', seq: 5, flags: new Set(['\\Flagged', '$Work']) });
    await vi.advanceTimersByTimeAsync(500);
    expect(ofType('flags_changed')).toEqual([
      {
        type: 'flags_changed',
        accountId: 'a1',
        push: {
          path: 'INBOX',
          uidValidity: null,
          changes: [
            { seq: 4, uid: 40, flags: ['\\Seen'] },
            { seq: 5, flags: ['\\Flagged', '$Work'] },
          ],
          overflow: false,
        },
      },
    ]);
    await m.shutdown();
  });

  it('debounces flag and expunge pushes', async () => {
    const { m, created, ofType } = setup();
    await m.start('a1');
    const c = persistent(created)[0];
    for (let i = 0; i < 5; i++) c?.emit('flags', {});
    c?.emit('expunge', {});
    await vi.advanceTimersByTimeAsync(499);
    expect(ofType('flags_changed')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(ofType('flags_changed')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(ofType('expunged')).toHaveLength(1);
    await m.shutdown();
  });

  it('a tick that hangs on a wedged session is cut at 55 s, the session force-closed without LOGOUT, then reconnected', async () => {
    let hang = false;
    const { m, created, ofType } = setup({
      tick: async ({ client }) => {
        if (hang) await asFake(client).hang();
      },
    });
    await m.start('a1');
    hang = true;
    const first = persistent(created)[0];
    // wedged: the NOOP that checks it queues behind the hung command, as imapflow's would
    if (first) first.noopBehaviour = 'hang';
    const sync = m.syncNow('a1');
    await vi.advanceTimersByTimeAsync(55_000);
    expect(first?.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    await sync;
    expect(first?.closed).toBe(true);
    expect(first?.logoutCalls).toBe(0);
    expect(ofType('warning').map((w) => w.message)).toContain('Sync wall-clock timeout (55s)');
    expect(m.health('a1').connected).toBe(false);
    hang = false;
    await vi.advanceTimersByTimeAsync(90_000);
    expect(persistent(created)).toHaveLength(2);
    expect(m.health('a1').connected).toBe(true);
    await m.shutdown();
  });

  it('a tick failure unrelated to the IDLE session leaves it idling: no reconnect, no reconnect_failing', async () => {
    let fail: Error | null = null;
    const { m, created, ofType } = setup({
      tick: async () => {
        if (fail) throw fail;
      },
    });
    await m.start('a1');
    const failures = [
      new PoolExhaustedError(),
      new ProviderRefusingError(Date.now() + 1_000),
      new Error('Sync wall-clock timeout (55s)'),
    ];
    for (let i = 0; i < 6; i++) {
      fail = failures[i % failures.length] ?? null;
      await m.syncNow('a1');
    }
    expect(ofType('warning').filter((w) => w.kind === 'tick_failed')).toHaveLength(6);
    expect(ofType('disconnected')).toHaveLength(0);
    expect(ofType('warning').filter((w) => w.kind === 'reconnect_failing')).toHaveLength(0);
    expect(persistent(created)).toHaveLength(1);
    expect(persistent(created)[0]?.noopCalls).toBe(6);
    expect(m.health('a1')).toMatchObject({ connected: true, idling: true, reconnectAttempts: 1 });
    // a session the IMAP server refused is dropped as before
    fail = Object.assign(serverError('Authentication failed.', 'AUTHENTICATIONFAILED'), {
      authenticationFailed: true,
    });
    await m.syncNow('a1');
    expect(persistent(created)[0]?.closed).toBe(true);
    await m.shutdown();
  });

  it('probeState says which connection is current and how long its tick has run', async () => {
    let hang = false;
    const { m, created } = setup({
      tick: async ({ client }) => {
        if (hang) await asFake(client).hang();
      },
    });
    await m.start('a1');
    const first = persistent(created)[0];
    expect(m.probeState('a1')).toEqual({ connection: first, syncRunningMs: null });
    hang = true;
    void m.syncNow('a1');
    await vi.advanceTimersByTimeAsync(31_000);
    expect(m.probeState('a1').syncRunningMs).toBe(31_000);
    expect(m.probeState('nobody')).toEqual({ connection: null, syncRunningMs: null });
    await m.shutdown();
  });

  it('recycleStale closes the observed connection and the pool, then ticks into a new one', async () => {
    const { m, created, ticks } = setup();
    await m.start('a1');
    const first = persistent(created)[0];
    await m.withClient('a1', async () => {});
    const pooled = created.filter((c) => c.options.disableAutoIdle !== false);
    expect(pooled.length).toBeGreaterThan(0);
    expect(m.recycleStale('a1', {}, 0)).toBe(false); // not the current connection: left alone
    expect(first?.closed).toBe(false);
    expect(m.recycleStale('a1', first as object, 3_000)).toBe(true);
    expect(first?.closed).toBe(true);
    expect(first?.logoutCalls).toBe(0);
    expect(pooled.every((c) => c.closed)).toBe(true);
    ticks.length = 0;
    await vi.advanceTimersByTimeAsync(2_999);
    expect(persistent(created)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(persistent(created)).toHaveLength(2);
    expect(ticks).toMatchObject([{ accountId: 'a1', reason: 'manual', mode: 'persistent' }]);
    expect(m.probeState('a1').connection).toBe(persistent(created)[1]);
    await m.shutdown();
  });

  it('recycleStale cuts the pooled session a hung sync holds, so the sync ends and the account reconnects', async () => {
    let hang = false;
    const { m, created } = setup({
      tick: async ({ accountId }) => {
        if (hang) await m.withClient(accountId, async (c) => asFake(c).hang());
      },
    });
    await m.start('a1');
    hang = true;
    const hung = m.syncNow('a1');
    await vi.advanceTimersByTimeAsync(0);
    hang = false;
    expect(created).toHaveLength(2);
    expect(m.recycleStale('a1', persistent(created)[0] as object, 3_000)).toBe(true);
    expect(created.every((c) => c.closed)).toBe(true);
    await hung;
    // the cut counts as a refusal (30 s): the interval tick at 75 s is the first one past it
    await vi.advanceTimersByTimeAsync(75_000);
    expect(persistent(created)).toHaveLength(2);
    expect(m.health('a1').connected).toBe(true);
    await m.shutdown();
  });

  it('a connection closed by the server is reconnected by the health check', async () => {
    const { m, created, ofType } = setup();
    await m.start('a1');
    persistent(created)[0]?.drop();
    expect(ofType('disconnected')).toHaveLength(1);
    expect(m.health('a1').connected).toBe(false);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(m.health('a1')).toMatchObject({ connected: true, idling: true });
    await m.shutdown();
  });

  it('a refused connect arms the 30 s ladder, and is shown only from the second refusal', async () => {
    const refusal = serverError('Too many simultaneous connections', 'UNAVAILABLE');
    const { m, created, ofType } = setup({ plan: [refusal, refusal, refusal] });
    await expect(m.start('a1')).resolves.toBe(false);
    expect(ofType('account_error')).toHaveLength(0);
    expect(m.health('a1').cooldownUntil).toBe(new Date(30_000).toISOString());
    // the ladder outlasts nothing here: the first health check at 90 s is past it
    await vi.advanceTimersByTimeAsync(90_000);
    expect(created).toHaveLength(2);
    expect(ofType('account_error')).toMatchObject([{ code: 'connection' }]);
    // second refusal: 60 s, armed until 150 s; the check at 180 s retries
    await vi.advanceTimersByTimeAsync(90_000);
    expect(created).toHaveLength(3);
    // the fourth connect is accepted; the error is cleared with account_connected
    await vi.advanceTimersByTimeAsync(4 * MIN);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(m.health('a1')).toMatchObject({ connected: true, lastError: null, cooldownUntil: null });
    expect(ofType('account_connected').length).toBeGreaterThanOrEqual(1);
    await m.shutdown();
  });

  it('the health check skips an account while its ladder is armed', async () => {
    const auth = serverError('Authentication failed.', 'AUTHENTICATIONFAILED');
    const { m, created, ofType } = setup({ plan: [auth] });
    await m.start('a1');
    expect(ofType('account_error')).toMatchObject([{ code: 'auth_failed' }]);
    expect(m.health('a1').cooldownUntil).toBe(new Date(5 * MIN).toISOString());
    await vi.advanceTimersByTimeAsync(3 * 90_000);
    expect(created).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(created).toHaveLength(2);
    expect(m.health('a1').connected).toBe(true);
    await m.shutdown();
  });

  it('asserts the IDLE invariant: warns once after three checks find an IDLE-capable account not idling', async () => {
    const { m, created, ofType } = setup();
    await m.start('a1');
    const c = persistent(created)[0];
    if (c) c.idling = false;
    await vi.advanceTimersByTimeAsync(2 * 90_000);
    expect(ofType('warning').filter((w) => w.kind === 'idle_not_running')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2 * 90_000);
    expect(ofType('warning').filter((w) => w.kind === 'idle_not_running')).toHaveLength(1);
    expect(m.health('a1')).toMatchObject({ idleExpected: true, idling: false, idleMissStreak: 4 });
    if (c) c.idling = true;
    await vi.advanceTimersByTimeAsync(90_000);
    expect(m.health('a1').idleMissStreak).toBe(0);
    await m.shutdown();
  });

  it('a server without IDLE is not expected to idle', async () => {
    const { m, created } = setup();
    await m.start('a1');
    persistent(created)[0]?.capabilities.delete('IDLE');
    expect(m.health('a1').idleExpected).toBe(false);
    await m.shutdown();
  });

  it('past IMAP_MAX_PERSISTENT_PER_HOST the newest accounts poll: open, sync, close', async () => {
    const { m, created, ticks, ofType } = setup({
      maxPersistentPerHost: 1,
      accounts: {
        old: creds({ createdAt: '2020-01-01' }),
        new: creds({ createdAt: '2024-01-01' }),
        other: creds({ host: 'imap.other.org' }),
      },
    });
    await m.start('new');
    await m.start('old');
    await m.start('other');
    await vi.advanceTimersByTimeAsync(0);
    expect(m.health('old').mode).toBe('persistent');
    expect(m.health('new').mode).toBe('poll-only');
    expect(m.health('other').mode).toBe('persistent');
    // 'new' was persistent until 'old' arrived, then switched
    const polls = ticks.filter((t) => t.accountId === 'new' && t.mode === 'poll-only');
    expect(polls.length).toBeGreaterThanOrEqual(1);
    const pollClient = asFake(polls[0]?.client as ImapFlow);
    expect(pollClient.options.disableAutoIdle).toBe(true);
    expect(pollClient.closed).toBe(true);
    expect(ofType('account_connected').filter((e) => e.accountId === 'new').length).toBeGreaterThanOrEqual(1);
    expect(persistent(created).filter((c) => !c.closed)).toHaveLength(2);
    // stopping the persistent one promotes the poller
    await m.stop('old');
    await vi.advanceTimersByTimeAsync(0);
    expect(m.health('new').mode).toBe('persistent');
    expect(m.health('old').mode).toBe('stopped');
    await m.shutdown();
  });

  it('a newer account switched to poll-only at boot keeps the pooled sessions its work holds until released', async () => {
    // At a restart the clients reconnect at once and start every account of their user, so a newer account
    // of a host can connect before the older one the boot order reaches later: the older one takes the
    // persistent slot, the newer one switches to poll-only, and its pool was cut under its running work
    // (the first STATUS cycle and the initial tick's folder list: "connection lost", "IMAP pool evicted").
    let held!: ImapFlow;
    let unblock!: () => void;
    const gate = new Promise<void>((r) => (unblock = r));
    let leased = false;
    const { m, ofType } = setup({
      maxPersistentPerHost: 1,
      accounts: {
        old: creds({ createdAt: '2020-01-01' }),
        new: creds({ createdAt: '2024-01-01' }),
      },
      tick: async (ctx) => {
        if (ctx.accountId !== 'new' || ctx.reason !== 'initial' || leased) return;
        leased = true;
        await m.withClient('new', async (c) => {
          held = c;
          await gate;
        });
      },
    });
    void m.start('new');
    await vi.advanceTimersByTimeAsync(0);
    expect(held).toBeDefined();
    await m.start('old');
    await vi.advanceTimersByTimeAsync(0);
    expect(m.health('new').mode).toBe('poll-only');
    expect(ofType('disconnected')).toMatchObject([{ accountId: 'new', reason: 'switching to poll-only' }]);
    // the command in flight finishes on its session; the session is closed when it is handed back
    expect(asFake(held).closed).toBe(false);
    unblock();
    await vi.advanceTimersByTimeAsync(0);
    expect(asFake(held).closed).toBe(true);
    expect(m.health('new').pool.size).toBe(0);
    await m.shutdown();
  });

  it('stopping an account cuts the pooled sessions it holds at once', async () => {
    const { m } = setup();
    await m.start('a1');
    let held!: ImapFlow;
    const lease = m.withClient('a1', async (c) => {
      held = c;
      await asFake(c).hang();
    });
    lease.catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    await m.stop('a1');
    expect(asFake(held).closed).toBe(true);
    await expect(lease).rejects.toThrow('Connection not available');
    await m.shutdown();
  });

  it('a start applies the whole per-host plan at once: no stale plan after its own connect', async () => {
    // Boot: the clients reconnect and start their accounts in any order. A start used to apply the plan to
    // the accounts after its own only once its connect had ended, from the plan of its start: starts that
    // ran meanwhile had changed it, so 'd' went persistent -> poll-only -> persistent and the host ended
    // with three persistent connections over a cap of two.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { m, ticks } = setup({
      maxPersistentPerHost: 2,
      accounts: {
        a: creds({ createdAt: '2020-01-01' }),
        b: creds({ createdAt: '2021-01-01' }),
        c: creds({ createdAt: '2022-01-01' }),
        d: creds({ createdAt: '2023-01-01' }),
      },
      tick: async (ctx) => {
        ticks.push(ctx);
        if (ctx.accountId === 'c' && ctx.reason === 'initial') await gate;
      },
    });
    const modes: string[] = [];
    m.on((e) => {
      if (e.accountId === 'd' && e.type === 'disconnected') modes.push(e.reason);
    });
    await m.start('d');
    const slow = m.start('c');
    await vi.advanceTimersByTimeAsync(0);
    await m.start('b');
    await m.start('a');
    await vi.advanceTimersByTimeAsync(0);
    release();
    await slow;
    await vi.advanceTimersByTimeAsync(0);
    expect(['a', 'b', 'c', 'd'].map((id) => m.health(id).mode)).toEqual([
      'persistent',
      'persistent',
      'poll-only',
      'poll-only',
    ]);
    expect(modes).toEqual(['switching to poll-only']);
    await m.shutdown();
  });

  it('a switch back to persistent connects at once: plan switches are no reconnect attempts', async () => {
    // 'new' holds the slot until 'old' starts, gets it back when 'old' stops, and so on. Each switch used to
    // count as a reconnect attempt, so the third persistent connect within 30 s was refused by the ladder
    // and the account stayed unconnected until the health check, 90 s later.
    const { m } = setup({
      maxPersistentPerHost: 1,
      // the first persistent connect of 'new' is still logging in when 'old' takes its slot
      plan: ['hang'],
      accounts: { old: creds({ createdAt: '2020-01-01' }), new: creds({ createdAt: '2024-01-01' }) },
    });
    void m.start('new');
    await vi.advanceTimersByTimeAsync(0);
    for (let round = 0; round < 3; round++) {
      await m.start('old');
      await vi.advanceTimersByTimeAsync(0);
      expect(m.health('new').mode).toBe('poll-only');
      await m.stop('old');
      await vi.advanceTimersByTimeAsync(0);
      // not held off by the abandoned connect of the first round, nor by the ladder
      expect(m.health('new')).toMatchObject({ mode: 'persistent', connected: true });
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(m.health('new').problem).toBeNull();
    await m.shutdown();
  });

  it.each(['tick', 'health check'])(
    'a %s reconnecting while the plan or a stop changes the account opens no connection',
    async (via) => {
      // the account row is read before the connect: what happened meanwhile wins over the reconnect
      const rows: Record<string, ImapCredentials> = {
        old: creds({ createdAt: '2020-01-01' }),
        new: creds({ createdAt: '2024-01-01' }),
      };
      for (const change of ['demoted', 'stopped']) {
        let gate: Promise<void> | null = null;
        const { m, created } = setup({
          maxPersistentPerHost: 1,
          credentials: async (id) => {
            if (id === 'new') await gate;
            return rows[id] ?? null;
          },
        });
        await m.start('new');
        let open = () => {};
        gate = new Promise<void>((r) => {
          open = r;
        });
        persistent(created)[0]?.close();
        if (via === 'tick') void m['runTick'](m['account']('new'), 'manual');
        else m.checkHealth();
        await vi.advanceTimersByTimeAsync(0);
        if (change === 'demoted') await m.start('old');
        else await m.stop('new');
        open();
        await vi.advanceTimersByTimeAsync(0);
        const usable = persistent(created).filter((c) => c.usable);
        expect(usable).toHaveLength(change === 'demoted' ? 1 : 0);
        if (change === 'demoted') expect(m.health('new').mode).toBe('poll-only');
        await m.shutdown();
      }
    },
  );

  it('a poll-only account logs in once when it starts, then once per interval', async () => {
    const { m, ticks } = setup({
      maxPersistentPerHost: 1,
      syncIntervalFloorMs: 300_000,
      accounts: {
        idle: creds({ createdAt: '2020-01-01' }),
        poll: creds({ createdAt: '2024-01-01' }),
      },
    });
    await m.start('idle');
    await m.start('poll');
    const polls = () => ticks.filter((t) => t.accountId === 'poll' && t.mode === 'poll-only').length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(polls()).toBe(1);
    // the next one an interval after the first, give or take the jitter (15 s here)
    await vi.advanceTimersByTimeAsync(300_000 - 60_000 + 15_000 - 1);
    expect(polls()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(polls()).toBe(2);
    await m.shutdown();
  });

  it('a manual sync of a poll-only account joins its last poll for a minute: no login per press', async () => {
    const { m, created } = setup({
      maxPersistentPerHost: 1,
      syncIntervalFloorMs: 300_000,
      accounts: {
        idle: creds({ createdAt: '2020-01-01' }),
        poll: creds({ createdAt: '2024-01-01' }),
      },
    });
    await m.start('idle');
    await m.start('poll');
    await vi.advanceTimersByTimeAsync(0);
    expect(m.health('poll').mode).toBe('poll-only');
    // the poll of the start is over; the next scheduled one is 300 s away
    await vi.advanceTimersByTimeAsync(20_000);
    const logins = () => created.filter((c) => c.options.disableAutoIdle === true).length;
    const before = logins();
    for (let i = 0; i < 6; i++) {
      await m.syncNow('poll');
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(logins()).toBe(before);
    await vi.advanceTimersByTimeAsync(30_000);
    await m.syncNow('poll');
    expect(logins()).toBe(before + 1);
    await m.syncNow('poll');
    expect(logins()).toBe(before + 1);
    await m.shutdown();
  });

  it('IMAP_SYNC_INTERVAL_FLOOR_SECONDS spaces the ticks past the 120 s ceiling, and the stale warning with them', async () => {
    const { m, ticks } = setup({
      maxPersistentPerHost: 1,
      syncIntervalFloorMs: 400_000,
      accounts: {
        idle: creds({ createdAt: '2020-01-01', syncIntervalMs: 15_000 }),
        poll: creds({ createdAt: '2024-01-01', syncIntervalMs: 15_000 }),
      },
    });
    await m.start('idle');
    await m.start('poll');
    await vi.advanceTimersByTimeAsync(0);
    expect(m.health('poll').mode).toBe('poll-only');
    const count = (id: string) => ticks.filter((t) => t.accountId === id && t.reason !== 'initial').length;
    const before = { idle: count('idle'), poll: count('poll') };
    // first tick after the 15 s jitter (half of min(400 s, 30 s)), then every 400 s, not every 15 s; the
    // poller already polled when it started, so its next poll is 400 s after that, plus the jitter
    await vi.advanceTimersByTimeAsync(15_000 + 390_000);
    expect(count('idle') - before.idle).toBe(1);
    expect(count('poll') - before.poll).toBe(0);
    // 405 s after the last sync: past the 5 min warning, inside twice the floor
    expect(m.health('poll').state).toBe('polling');
    expect(m.health('poll').problem).toBeNull();
    expect(m.health('idle').problem).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(count('poll') - before.poll).toBe(1);
    await m.shutdown();
  });

  it('poll ticks of one host share the background budget of 2', async () => {
    const gates: Array<() => void> = [];
    let inFlight = 0;
    let peak = 0;
    const ids = ['p0', 'p1', 'p2', 'p3', 'p4'];
    const { m } = setup({
      maxPersistentPerHost: 1,
      accounts: Object.fromEntries(ids.map((id, i) => [id, creds({ createdAt: new Date(i * 1000) })])),
      tick: async ({ mode }) => {
        if (mode !== 'poll-only') return;
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise<void>((r) => gates.push(r));
        inFlight--;
      },
    });
    for (const id of ids) await m.start(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(peak).toBe(2);
    while (gates.length) {
      gates.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(peak).toBe(2);
    await m.shutdown();
  });

  it('a throttled tick skips the next four interval ticks', async () => {
    let throttle = false;
    const reasons: string[] = [];
    const { m } = setup({
      accounts: { a1: creds({ syncIntervalMs: 15_000 }) },
      tick: async ({ reason }) => {
        reasons.push(reason);
        if (throttle) throw serverError('Request is throttled. Suggested Backoff Time: 1000 milliseconds');
      },
    });
    await m.start('a1');
    throttle = true;
    await m.syncNow('a1').catch(() => {});
    throttle = false;
    reasons.length = 0;
    // interval ticks at 7.5 s, 22.5 s, ...: four skipped, the fifth (67.5 s) reconnects and syncs
    await vi.advanceTimersByTimeAsync(75_000);
    expect(reasons.filter((r) => r === 'interval').length).toBe(1);
    await m.shutdown();
  });

  it('withFreshLogin always closes its client, never by LOGOUT, and never idles', async () => {
    const { m, created } = setup();
    await m.start('a1');
    await expect(m.withFreshLogin('a1', async () => Promise.reject(new Error('boom')))).rejects.toThrow(
      'boom',
    );
    const fresh = created.at(-1);
    expect(fresh?.options.disableAutoIdle).toBe(true);
    expect(fresh?.closed).toBe(true);
    expect(fresh?.logoutCalls).toBe(0);
    await m.shutdown();
  });

  it('a background fresh login fails fast while the provider refuses', async () => {
    const refusal = serverError('[LIMIT] too many logins');
    const { m, created } = setup({ plan: ['ok', refusal] });
    await m.start('a1');
    await expect(m.withFreshLogin('a1', async () => 1, { background: true })).rejects.toBe(refusal);
    const before = created.length;
    await expect(m.withFreshLogin('a1', async () => 1, { background: true })).rejects.toMatchObject({
      providerRefusing: true,
    });
    expect(created).toHaveLength(before);
    await m.shutdown();
  });

  it('a disabled account is stopped', async () => {
    const { m, accounts, created } = setup();
    await m.start('a1');
    accounts.a1 = null;
    await m.syncNow('a1');
    await vi.advanceTimersByTimeAsync(0);
    expect(m.health('a1').mode).toBe('stopped');
    expect(created.every((c) => c.closed)).toBe(true);
  });

  it('refuses timings that would cancel IDLE forever', () => {
    expect(
      () => new ConnectionManager({ credentials: async () => null, timings: { autoIdleDelayMs: 15_000 } }),
    ).toThrow(/IDLE never starts/);
  });
});

describe('parseSyncIntervalFloorSeconds', () => {
  it('is no floor unless a positive number of seconds', () => {
    for (const raw of [undefined, '', ' ', '0', '-3', 'abc']) {
      expect(parseSyncIntervalFloorSeconds(raw)).toBe(0);
    }
    expect(parseSyncIntervalFloorSeconds('300')).toBe(300_000);
    expect(parseSyncIntervalFloorSeconds('0.5')).toBe(500);
  });
});

describe('parseMaxPersistentPerHost', () => {
  it('is unlimited unless a positive number', () => {
    for (const raw of [undefined, '', ' ', '0', '-3', 'abc']) {
      expect(parseMaxPersistentPerHost(raw)).toBe(Number.POSITIVE_INFINITY);
    }
    expect(parseMaxPersistentPerHost('2')).toBe(2);
  });
});
