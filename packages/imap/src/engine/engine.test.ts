import type { EngineEvent, MessageRef } from '@plimail/contract';
import { type Database, EventBus, type Logger } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeClient } from '../actions/fakeClient.ts';
import { LOCAL_WINS_WINDOW_MS } from '../actions/index.ts';
import type { BodyRef, BodyService } from '../body/index.ts';
import { BodyUidValidityError } from '../body/index.ts';
import type { BodyIndexer } from '../body/indexer.ts';
import type { InboxReader } from '../conn/staleness.ts';
import type { ConnEvent, ConnHealth, CredentialsProvider, TickHandler } from '../conn/types.ts';
import { type WsEvent, ws } from '../events/index.ts';
import { ReadOnlyError } from '../readonly.ts';
import type { StatusStore, WithClient } from '../status/index.ts';
import type { FolderState } from '../status/rules.ts';
import type { FolderSyncOptions, FolderSyncResult, SyncDeps } from '../sync/index.ts';
import { type ConnLike, ImapMailEngine, type ImapMailEngineDeps, type SyncOps } from './engine.ts';
import { MessageMismatchError, NotFoundError } from './errors.ts';
import type { EngineStore, MessageAt } from './store.ts';

const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as unknown as Logger;

const health = (over: Partial<ConnHealth> = {}): ConnHealth => ({
  state: 'idle',
  problem: null,
  mode: 'persistent',
  connected: true,
  idling: true,
  idleExpected: true,
  idleMissStreak: 0,
  idleProbe: { lastProbeAt: null, skippedNoSession: 0, lastMissAt: null, misses: 0, lastError: null },
  lastSyncAt: null,
  lastSyncAgeMs: 0,
  reconnectAttempts: 0,
  reconnectAfter: null,
  lastError: null,
  lastErrorCode: null,
  lastErrorAt: null,
  cooldownUntil: null,
  pool: { size: 0, idle: 0, waiting: 0 },
  ...over,
});

const result = (folder: string, inserted = 0): FolderSyncResult => ({
  folder,
  complete: true,
  incompleteReason: null,
  mode: 'incremental',
  resetReason: null,
  inserted,
  insertedIds: [],
  deleted: 0,
  flagsChanged: 0,
  omitted: 0,
  membershipVerified: false,
  uidValidity: 1,
  uidNext: 1,
  highestModSeq: null,
});

function setup(
  opts: {
    client?: ImapFlow;
    readOnly?: boolean;
    folders?: Array<{ path: string; noSelect?: boolean }>;
    onSync?: (
      deps: SyncDeps,
      accountId: string,
      folder: string,
      options?: FolderSyncOptions,
    ) => Promise<void> | void;
    snippets?: ImapMailEngineDeps['snippets'];
    /** What each folder sync answers; incremental when left out. */
    syncResult?: (folder: string) => Partial<FolderSyncResult>;
    bodies?: BodyService;
    inboxReader?: InboxReader;
    statusStore?: StatusStore;
    prefetchBodies?: boolean;
    bodyBackfill?: boolean;
    bodyIndex?: boolean;
    logger?: Logger;
    lease?: <T>(run: () => Promise<T>) => Promise<T>;
    shutdownSettleMs?: number;
    applyPushedFlags?: SyncOps['applyPushedFlags'];
  } = {},
) {
  const log: string[] = [];
  // account rows that do not exist (deleted, or never there)
  const gone = new Set(['gone']);
  const errors = new Map<string, { error: string; code: string } | null>();
  const rows = new Map<string, MessageAt>();
  const markers: string[] = [];
  const ceilings = new Map<string, { uidCeiling: number; uidValidity: number | null }>();
  const unread = new Map<string, number[]>();
  const store: EngineStore = {
    account: async (id) =>
      gone.has(id)
        ? null
        : { userId: `user-of-${id}`, creds: { host: 'imap.lab.test', port: 143, secure: false, user: id } },
    setAccountError: async (id, error, code) => {
      log.push(`store error ${id}`);
      errors.set(id, { error, code });
    },
    clearAccountError: async (id) => {
      log.push(`store clear ${id}`);
      errors.set(id, null);
    },
    messageAt: async (accountId, folder, uid) => rows.get(`${accountId}/${folder}/${uid}`) ?? null,
    refOf: async () => null,
    setFlagMarker: async (id, flag, at) => {
      markers.push(`${id}:${flag}:${at ? 'set' : 'clear'}`);
    },
    folderCeiling: async (accountId, folder) => {
      log.push(`ceiling ${accountId}/${folder}`);
      return ceilings.get(`${accountId}/${folder}`) ?? { uidCeiling: 0, uidValidity: null };
    },
    unreadUids: async (accountId, folder, upTo) => {
      log.push(`unread ${accountId}/${folder} <= ${upTo}`);
      return (unread.get(`${accountId}/${folder}`) ?? []).filter((uid) => uid <= upTo);
    },
    holdRead: async (accountId, folder, upTo) => {
      log.push(`hold read ${accountId}/${folder} <= ${upTo}`);
      return 0;
    },
  };
  const listeners = new Set<(e: ConnEvent) => void>();
  const healthOf = new Map<string, ConnHealth>();
  const probeOf = new Map<string, { connection: object | null; syncRunningMs: number | null }>();
  let credentials: CredentialsProvider = async () => null;
  let tick: TickHandler = async () => {};
  const client = opts.client ?? fakeClient({ folders: {} }).client;
  const running = new Set<string>();
  /** Accounts whose connect is under way, with how it will end. */
  const connecting = new Map<string, Promise<boolean>>();
  const conn: ConnLike & { emit(e: ConnEvent): void; calls: string[] } = {
    calls: [],
    emit: (e) => {
      for (const fn of listeners) fn(e);
    },
    async start(id) {
      this.calls.push(`start ${id}`);
      const ok = (await credentials(id)) !== null;
      if (ok) running.add(id);
      return ok;
    },
    async stop(id) {
      this.calls.push(`stop ${id}`);
      running.delete(id);
    },
    async shutdown() {},
    // as the real manager: an account it does not run has no pool
    withClient: (async (id: string, fn: (c: ImapFlow) => Promise<unknown>) => {
      if (!running.has(id)) throw new Error(`IMAP account ${id} is not started`);
      return opts.lease ? opts.lease(() => fn(client)) : fn(client);
    }) as ConnLike['withClient'],
    withFreshLogin: (async (id: string, fn: (c: ImapFlow) => Promise<unknown>) => {
      if (!running.has(id)) throw new Error(`IMAP account ${id} is not started`);
      conn.calls.push(`fresh ${id}`);
      return fn(client);
    }) as ConnLike['withFreshLogin'],
    probeState: (id) => probeOf.get(id) ?? { connection: null, syncRunningMs: null },
    recycleStale(id, connection, tickAfterMs) {
      this.calls.push(`recycle ${id} after ${tickAfterMs}`);
      return probeOf.get(id)?.connection === connection;
    },
    health: (id) => healthOf.get(id) ?? health({ mode: 'stopped', connected: false, idling: false }),
    on: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    forgetAccountError(id) {
      this.calls.push(`forget ${id}`);
      this.emit({ type: 'account_connected', accountId: id });
    },
    joinableConnect: (id) => connecting.get(id) ?? null,
  };
  const syncs: string[] = [];
  const sync: SyncOps = {
    syncFolder: async (deps, accountId, folder, options) => {
      syncs.push(`${accountId}:${folder}${options?.reportBackfill ? ' (walk)' : ''}`);
      await opts.onSync?.(deps, accountId, folder, options);
      return { ...result(folder), ...opts.syncResult?.(folder) };
    },
    syncFolderList: async (_deps, accountId) => {
      syncs.push(`${accountId}:LIST`);
      return {
        folders: (opts.folders ?? []).map((f) => ({
          path: f.path,
          name: f.path,
          delimiter: '/',
          specialUse: null,
          noSelect: f.noSelect ?? false,
        })),
        pruned: [],
        changed: false,
        roles: {} as never,
      };
    },
    ...(opts.applyPushedFlags ? { applyPushedFlags: opts.applyPushedFlags } : {}),
  };
  const statusStore = opts.statusStore ?? ({} as StatusStore);
  /** `folder_sync_exclusions` by account. */
  const exclusions = new Map<string, string[]>();
  const bus = new EventBus();
  const engine = new ImapMailEngine({
    db: {} as Database,
    log: opts.logger ?? silent,
    store,
    bus,
    sync,
    statusStore,
    syncSelection: { excluded: async (id) => exclusions.get(id) ?? [] },
    readOnly: opts.readOnly ?? false,
    prefetchBodies: opts.prefetchBodies ?? false,
    ...(opts.bodyBackfill ? { bodyBackfill: true } : {}),
    ...(opts.bodyIndex ? { bodyIndex: {} } : {}),
    ...(opts.shutdownSettleMs !== undefined ? { shutdownSettleMs: opts.shutdownSettleMs } : {}),
    ...(opts.snippets ? { snippets: opts.snippets } : {}),
    ...(opts.bodies ? { bodies: opts.bodies } : {}),
    ...(opts.inboxReader ? { inboxReader: opts.inboxReader } : {}),
    connect: (o) => {
      credentials = o.credentials;
      tick = o.tick;
      return conn;
    },
  });
  const events: EngineEvent[] = [];
  return {
    engine,
    conn,
    exclusions,
    gone,
    store,
    errors,
    rows,
    markers,
    ceilings,
    unread,
    log,
    syncs,
    bus,
    events,
    healthOf,
    probeOf,
    connecting,
    client,
    tick: (
      accountId: string,
      reason: Parameters<TickHandler>[0]['reason'],
      mode: 'persistent' | 'poll-only' = 'persistent',
    ) => tick({ accountId, client, reason, mode }),
    listen(...types: EngineEvent['type'][]) {
      for (const t of types) engine.on(t, (e) => events.push(e));
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const until = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i++) await flush();
};

describe('ImapMailEngine wiring', () => {
  it('syncs the folder list and INBOX on connect, INBOX alone on later ticks, everything in poll-only mode', async () => {
    const t = setup();
    await t.engine.start('a');
    await t.tick('a', 'initial');
    await t.tick('a', 'interval');
    await t.tick('a', 'new_mail');
    expect(t.syncs).toEqual(['a:LIST', 'a:INBOX', 'a:INBOX', 'a:INBOX']);
    t.syncs.length = 0;
    await t.tick('a', 'poll', 'poll-only');
    await t.tick('a', 'poll', 'poll-only');
    expect(t.syncs).toEqual(['a:LIST', 'a:INBOX', 'a:LIST', 'a:INBOX']);
    await t.engine.shutdown();
  });

  it('asks the counts of every folder once a persistent connection is up, never in poll-only mode', async () => {
    const t = setup();
    const fullPass = vi.fn();
    (t.engine as unknown as { scheduler: { fullPass: typeof fullPass } }).scheduler.fullPass = fullPass;
    await t.engine.start('a');
    await t.tick('a', 'initial');
    expect(fullPass).toHaveBeenCalledWith('a');
    await t.tick('a', 'interval');
    await t.tick('a', 'initial', 'poll-only');
    await t.tick('a', 'poll', 'poll-only');
    expect(fullPass).toHaveBeenCalledTimes(1);
    await t.engine.shutdown();
  });

  it('walks every folder once when a first INBOX fill shows a new account, reporting it as a backfill', async () => {
    let inboxMode: 'initial' | 'incremental' = 'initial';
    const t = setup({
      folders: [{ path: 'INBOX' }, { path: 'Archive' }],
      syncResult: (folder) => (folder === 'INBOX' ? { mode: inboxMode } : {}),
    });
    t.listen('backfill_all_start', 'backfill_all_complete');
    await t.engine.start('a');
    await t.tick('a', 'initial');
    await until(() => t.events.length === 2);
    expect(t.events.map((e) => e.type)).toEqual(['backfill_all_start', 'backfill_all_complete']);
    expect(t.syncs).toEqual(['a:LIST', 'a:INBOX', 'a:LIST', 'a:INBOX (walk)', 'a:Archive (walk)']);

    // an INBOX still filling on the next tick does not start another walk
    await t.tick('a', 'interval');
    inboxMode = 'incremental';
    await t.tick('a', 'interval');
    await flush();
    expect(t.events).toHaveLength(2);
    await t.engine.shutdown();
  });

  it('starts no walk for a filled INBOX, after a reset, or in poll-only mode', async () => {
    const t = setup({
      syncResult: (folder) =>
        folder === 'INBOX' ? { mode: 'initial', resetReason: 'uidvalidity-changed' } : {},
    });
    t.listen('backfill_all_start');
    await t.engine.start('a');
    await t.tick('a', 'initial');
    const u = setup();
    u.listen('backfill_all_start');
    await u.engine.start('a');
    await u.tick('a', 'initial');
    // poll-only: the walk would borrow pool clients past the account's budget
    const p = setup({ syncResult: (folder) => (folder === 'INBOX' ? { mode: 'initial' } : {}) });
    p.listen('backfill_all_start');
    await p.engine.start('a');
    await p.tick('a', 'poll', 'poll-only');
    await flush();
    expect([...t.events, ...u.events, ...p.events]).toEqual([]);
    await t.engine.shutdown();
    await u.engine.shutdown();
    await p.engine.shutdown();
  });

  it('a poll-only tick syncs on the tick client, never on the pool', async () => {
    const pooled = fakeClient({ folders: {} }).client;
    const tickClient = fakeClient({ folders: {} }).client;
    const seen: ImapFlow[] = [];
    const t = setup({
      client: pooled,
      onSync: (deps, accountId) => deps.withClient(accountId, async (c) => void seen.push(c)),
    });
    await t.engine.start('a');
    t.healthOf.set('a', health({ mode: 'poll-only' }));
    // the fake hands the pooled client to ticks: give the tick its own
    await (t.engine as unknown as { tick: TickHandler }).tick({
      accountId: 'a',
      client: tickClient,
      reason: 'poll',
      mode: 'poll-only',
    });
    expect(seen).toEqual([tickClient]);
    await t.engine.shutdown();
  });

  it('a poll-only tick runs the inbox rules on its own client, on the pool once that client broke', async () => {
    const pooled = fakeClient({ folders: {} }).client;
    const live = fakeClient({ folders: {} }).client;
    const dead = fakeClient({ folders: {} }).client;
    Object.assign(live, { usable: true });
    // the error path of a failed sync: its rows are screened after the connection dropped
    Object.assign(dead, { usable: false });
    const t = setup({
      client: pooled,
      onSync: async (_deps, _accountId, folder, options) => {
        if (folder === 'INBOX') await options?.screenNewMail?.(['r1']);
      },
    });
    const seen: ImapFlow[] = [];
    const engine = t.engine as unknown as {
      tick: TickHandler;
      applyRules(withClient: WithClient, accountId: string, ids: string[]): Promise<unknown>;
    };
    vi.spyOn(engine, 'applyRules').mockImplementation(async (withClient, accountId, ids) => {
      await withClient(accountId, async (c) => void seen.push(c));
      return { remaining: ids, muted: [], notify: [] };
    });
    await t.engine.start('a');
    t.healthOf.set('a', health({ mode: 'poll-only' }));
    for (const client of [live, dead])
      await engine.tick({ accountId: 'a', client, reason: 'poll', mode: 'poll-only' });
    expect(seen).toEqual([live, pooled]);
    await t.engine.shutdown();
  });

  it('drains the folders the status scheduler asked for, after INBOX', async () => {
    const t = setup();
    await t.engine.start('a');
    const requestSync = (
      t.engine as unknown as { requestSync(a: string, f: string): boolean }
    ).requestSync.bind(t.engine);
    t.healthOf.set('a', health({ mode: 'poll-only' }));
    expect(requestSync('a', 'Archive')).toBe(true);
    expect(requestSync('a', 'Sent')).toBe(true);
    await flush();
    expect(t.syncs).toEqual([]); // poll-only: waits for its tick
    await t.tick('a', 'poll', 'poll-only');
    expect(t.syncs).toEqual(['a:LIST', 'a:INBOX', 'a:Archive', 'a:Sent']);
    t.syncs.length = 0;
    t.healthOf.set('a', health());
    expect(requestSync('a', 'Junk')).toBe(true);
    await flush();
    expect(t.syncs).toEqual(['a:Junk']); // persistent: right away
    expect(requestSync('stopped', 'X')).toBe(false);
    await t.engine.shutdown();
  });

  it('stores an account error before announcing it, and clears it on reconnect', async () => {
    const t = setup();
    await t.engine.start('a');
    t.engine.on('account_error', () => t.log.push('event error'));
    t.engine.on('account_connected', () => t.log.push('event connected'));
    t.conn.emit({
      type: 'account_error',
      accountId: 'a',
      error: 'Authentication failed',
      code: 'auth_failed',
    });
    t.conn.emit({ type: 'account_connected', accountId: 'a' });
    await flush();
    await flush();
    expect(t.log).toEqual(['store error a', 'event error', 'store clear a', 'event connected']);
    expect(t.errors.get('a')).toBeNull();
    t.log.length = 0;
    await t.engine.reconnect('a');
    await flush();
    expect(t.conn.calls.slice(-3)).toEqual(['stop a', 'forget a', 'start a']);
    expect(t.log).toEqual(['store clear a', 'event connected']);
    await t.engine.shutdown();
  });

  it('INV-11: the account_error frame waits for the database write, and a failed write is logged', async () => {
    const errorLogs: string[] = [];
    const logger = { ...silent, error: (_o: unknown, msg: string) => void errorLogs.push(msg) } as never;
    const t = setup({ logger });
    await t.engine.start('a');
    const frames = () => t.events.filter((e) => e.type === 'account_error');
    t.bus.subscribe((_user, e) => void t.events.push(e));
    let finish = () => {};
    t.store.setAccountError = async (id, error, code) => {
      await new Promise<void>((r) => {
        finish = r;
      });
      t.errors.set(id, { error, code });
    };
    t.conn.emit({
      type: 'account_error',
      accountId: 'a',
      error: 'Authentication failed',
      code: 'auth_failed',
    });
    await flush();
    expect(frames()).toHaveLength(0); // still writing
    expect(t.errors.get('a')).toBeUndefined();
    finish();
    await flush();
    await flush();
    expect(t.errors.get('a')).toEqual({ error: 'Authentication failed', code: 'auth_failed' });
    expect(frames()).toMatchObject([{ type: 'account_error', accountId: 'a', code: 'auth_failed' }]);

    t.store.setAccountError = async () => {
      throw new Error('db down');
    };
    t.conn.emit({ type: 'account_error', accountId: 'a', error: 'Connection refused', code: 'connection' });
    await flush();
    await flush();
    expect(errorLogs).toContain('could not store the account error');
    await t.engine.shutdown();
  });

  it('a reconnect joins a connect under way instead of restarting it', async () => {
    const t = setup();
    await t.engine.start('a');
    t.connecting.set('a', Promise.resolve(true));
    t.conn.calls.length = 0;
    await t.engine.reconnect('a');
    expect(t.conn.calls).toEqual(['forget a']);
    t.connecting.delete('a');
    await t.engine.reconnect('a');
    expect(t.conn.calls).toEqual(['forget a', 'stop a', 'forget a', 'start a']);
    await t.engine.shutdown();
  });

  it('a reconnect that joined a connect which then failed connects again', async () => {
    const t = setup();
    await t.engine.start('a');
    let fail = (_connected: boolean) => {};
    t.connecting.set(
      'a',
      new Promise<boolean>((r) => {
        fail = r;
      }),
    );
    t.conn.calls.length = 0;
    const retry = t.engine.reconnect('a');
    await flush();
    expect(t.conn.calls).toEqual(['forget a']);
    t.connecting.delete('a');
    fail(false);
    await retry;
    expect(t.conn.calls).toEqual(['forget a', 'stop a', 'forget a', 'start a']);
    await t.engine.shutdown();
  });

  it('a reconnect joined to a connect does not restart an account stopped meanwhile', async () => {
    const t = setup();
    await t.engine.start('a');
    let end = (_connected: boolean) => {};
    t.connecting.set(
      'a',
      new Promise<boolean>((r) => {
        end = r;
      }),
    );
    t.conn.calls.length = 0;
    const retry = t.engine.reconnect('a');
    await t.engine.stop('a');
    end(false);
    await retry;
    expect(t.conn.calls).toEqual(['forget a', 'stop a']);
    await t.engine.shutdown();
  });

  it("publishes each event for the account's owner, in the contract's shape", async () => {
    const t = setup({
      onSync: (deps, accountId) => {
        deps.emit(accountId, {
          type: 'new_messages',
          accountId,
          folder: 'INBOX',
          messages: [{ id: 'm1', accountId, folder: 'INBOX', subject: 'hi', snippet: 'extra field' }],
          count: 1,
          alertMessages: [],
          alertCount: 0,
        } as WsEvent);
        deps.emit(accountId, { type: 'sync_complete', accountId: null });
        deps.emit(accountId, { type: 'snooze_wakeup', accountId });
      },
    });
    const mine: EngineEvent[] = [];
    const others: EngineEvent[] = [];
    t.bus.subscribe((_u, e) => mine.push(e), 'user-of-a');
    t.bus.subscribe((_u, e) => others.push(e), 'user-of-b');
    t.listen('new_messages', 'sync_complete', 'exists_hint');
    await t.engine.start('a');
    await t.tick('a', 'interval');
    t.conn.emit({ type: 'exists_hint', accountId: 'a', delta: 2 });
    expect(t.events).toEqual([
      {
        type: 'new_messages',
        accountId: 'a',
        folder: 'INBOX',
        messages: [
          { id: 'm1', accountId: 'a', folder: 'INBOX', subject: 'hi', fromName: null, fromEmail: null },
        ],
        count: 1,
        alertMessages: [],
        alertCount: 0,
      },
      { type: 'exists_hint', accountId: 'a', delta: 2 },
    ]);
    expect(mine).toEqual(t.events);
    expect(others).toEqual([]);
    await t.engine.shutdown();
  });

  it('a flag or expunge push on INBOX syncs INBOX', async () => {
    const t = setup();
    await t.engine.start('a');
    t.conn.emit({ type: 'flags_changed', accountId: 'a' });
    t.conn.emit({ type: 'expunged', accountId: 'a' });
    await flush();
    expect(t.syncs).toEqual(['a:INBOX', 'a:INBOX']);
    await t.engine.shutdown();
  });

  it('applies the changes a flag push carries, and syncs only when they cannot be applied', async () => {
    const pushes: string[] = [];
    let answer: { updates: number; flagsChanged: number } | null = { updates: 1, flagsChanged: 1 };
    const t = setup({
      applyPushedFlags: async (_deps, accountId, push) => {
        pushes.push(`${accountId}:${push.path}:${push.changes.map((c) => c.uid ?? `#${c.seq}`).join(',')}`);
        return answer;
      },
    });
    await t.engine.start('a');
    const push = (over: object = {}) => ({
      path: 'INBOX',
      uidValidity: 9,
      changes: [{ seq: 1, uid: 42, flags: ['\\Flagged'] }],
      overflow: false,
      ...over,
    });
    t.conn.emit({ type: 'flags_changed', accountId: 'a', push: push() });
    await flush();
    expect(pushes).toEqual(['a:INBOX:42']);
    expect(t.syncs).toEqual([]);
    // the folder changed epoch, or the push was cut short: a sync instead
    answer = null;
    t.conn.emit({ type: 'flags_changed', accountId: 'a', push: push({ changes: [{ seq: 3, flags: [] }] }) });
    t.conn.emit({ type: 'flags_changed', accountId: 'a', push: push({ overflow: true }) });
    t.conn.emit({ type: 'flags_changed', accountId: 'a' });
    await flush();
    expect(pushes).toEqual(['a:INBOX:42', 'a:INBOX:#3']);
    expect(t.syncs).toEqual(['a:INBOX', 'a:INBOX', 'a:INBOX']);
    await t.engine.shutdown();
  });

  it('maps the connection health onto the contract', async () => {
    const t = setup();
    t.healthOf.set('p', health({ mode: 'poll-only', idling: false }));
    t.healthOf.set('down', health({ connected: false, idling: false, lastError: 'refused' }));
    expect(t.engine.health('a')).toMatchObject({ connected: false, mode: null });
    expect(t.engine.health('p')).toMatchObject({ connected: true, mode: 'poll', idling: false });
    t.healthOf.set('i', health());
    expect(t.engine.health('i')).toMatchObject({ connected: true, mode: 'idle', idling: true });
    expect(t.engine.health('down')).toMatchObject({ connected: false, mode: null, lastError: 'refused' });
  });

  it('a persistent connection to a server without IDLE is reported polled, not idle', async () => {
    const t = setup();
    t.healthOf.set('n', health({ idling: false, idleExpected: false, state: 'polling' }));
    expect(t.engine.health('n')).toMatchObject({ connected: true, mode: 'poll', state: 'polling' });
  });

  it('shows the parse-warning counters of the account in its health', () => {
    const bodies = {
      parseWarningCounts: (id: string) => (id === 'a' ? { 'unknown-charset': 2 } : {}),
      parseWarningsSuppressed: () => 5,
    } as unknown as BodyService;
    const t = setup({ bodies });
    expect(t.engine.health('a')).toMatchObject({
      parseWarnings: { 'unknown-charset': 2 },
      parseWarningLogsSuppressed: 5,
    });
    expect(t.engine.health('b')).toMatchObject({ parseWarnings: {} });
  });

  it('reindexes every selectable folder once, INBOX first, between start and complete', async () => {
    const t = setup({
      folders: [{ path: 'Sent' }, { path: 'INBOX' }, { path: '[Root]', noSelect: true }, { path: 'Archive' }],
    });
    t.listen('backfill_all_start', 'backfill_all_complete');
    await t.engine.start('a');
    const run = t.engine.reindex('a');
    expect(t.engine.reindexRunning('a')).toBe(true);
    expect(t.engine.reindex('a')).toBe(run);
    const requestSync = (
      t.engine as unknown as { requestSync(a: string, f: string): boolean }
    ).requestSync.bind(t.engine);
    expect(requestSync('a', 'Sent')).toBe(false);
    await run;
    expect(t.syncs).toEqual(['a:LIST', 'a:INBOX (walk)', 'a:Archive (walk)', 'a:Sent (walk)']);
    expect(t.events.map((e) => e.type)).toEqual(['backfill_all_start', 'backfill_all_complete']);
    expect(t.engine.reindexRunning('a')).toBe(false);
    await t.engine.shutdown();
  });
});

const ref = (uid: number, messageId: string | null, uidValidity?: number): MessageRef => ({
  accountId: 'a',
  folder: 'INBOX',
  uid,
  messageId,
  ...(uidValidity === undefined ? {} : { uidValidity }),
});

describe('ImapMailEngine on-demand sync', () => {
  it('marks MailEngine.syncFolder as on demand, never the ticks', async () => {
    const onDemand: string[] = [];
    const t = setup({
      onSync: (_deps, _accountId, folder, options) => {
        onDemand.push(`${folder}:${options?.onDemand === true}`);
      },
    });
    await t.engine.start('a');
    await t.tick('a', 'initial');
    await t.engine.syncFolder('a', 'Sent');
    expect(onDemand).toEqual(['INBOX:false', 'Sent:true']);
    await t.engine.shutdown();
  });
});

describe('ImapMailEngine supportsUidExpunge', () => {
  it('answers from the capabilities of a pool session', async () => {
    for (const [capabilities, expected] of [
      [['IMAP4rev1', 'UIDPLUS'], true],
      [['IMAP4rev1', 'MOVE'], false],
    ] as const) {
      const t = setup({ client: fakeClient({ folders: {}, capabilities: [...capabilities] }).client });
      await t.engine.start('a');
      await expect(t.engine.supportsUidExpunge('a')).resolves.toBe(expected);
      await t.engine.shutdown();
    }
  });
});

describe('ImapMailEngine syncNow (the sync button)', () => {
  it('wakes the cycle of a connected account, and opens nothing for one that is not connected', async () => {
    const t = setup();
    const woken: string[] = [];
    t.conn.syncNow = async (id) => {
      woken.push(id);
    };
    await t.engine.syncNow('a'); // not started
    await t.engine.start('a');
    t.healthOf.set('a', health({ connected: false, idling: false }));
    await t.engine.syncNow('a'); // its reconnect ladder owns it
    expect(woken).toEqual([]);
    t.healthOf.set('a', health());
    await t.engine.syncNow('a');
    t.healthOf.set('a', health({ mode: 'poll-only', connected: false }));
    await t.engine.syncNow('a'); // a poll-only tick opens its own connection, inside the host's budget
    expect(woken).toEqual(['a', 'a']);
    expect(t.syncs).toEqual([]); // never a sync of its own, never the pool
    await t.engine.shutdown();
  });
});

describe('ImapMailEngine inbox rules', () => {
  it('hands the inbox rules to INBOX syncs only, and a rules failure leaves the new mail in INBOX', async () => {
    const screens = new Map<string, FolderSyncOptions['screenNewMail']>();
    const t = setup({
      folders: [{ path: 'Archive' }],
      onSync: (_deps, _accountId, folder, options) => {
        screens.set(folder, options?.screenNewMail);
      },
    });
    await t.engine.start('a');
    await t.engine.syncFolder('a', 'Archive');
    await t.engine.syncFolder('a', 'INBOX');
    expect(screens.get('Archive')).toBeUndefined();
    const screen = screens.get('INBOX');
    expect(screen).toBeTypeOf('function');
    // The fake database cannot answer, so the rules give up and every row stays, announced as usual.
    await expect(screen?.(['r1', 'r2'])).resolves.toMatchObject({
      remaining: ['r1', 'r2'],
      muted: [],
      notify: [],
    });
    await t.engine.shutdown();
  });
});

describe('ImapMailEngine guarantees', () => {
  it('moves a matching ref and reports the others per ref, never touching them', async () => {
    const { client, folders } = fakeClient({
      capabilities: ['MOVE', 'UIDPLUS'],
      folders: {
        INBOX: [
          { uid: 1, messageId: '<a@x>' },
          { uid: 2, messageId: '<other@x>' },
          { uid: 3, messageId: '<c@x>' },
        ],
      },
      uidValidity: { INBOX: 7 },
      onMove: (uids) => ({
        path: 'INBOX',
        destination: 'Archive',
        uidMap: new Map(uids.map((u) => [u, u + 100])),
      }),
    });
    const t = setup({ client });
    await t.engine.start('a');
    const ok = ref(1, '<a@x>', 7);
    const wrongId = ref(2, '<b@x>', 7);
    const renumbered = ref(3, '<c@x>', 6);
    const res = await t.engine.move([ok, wrongId, renumbered], 'Archive');
    expect(res.moved).toEqual([{ from: ok, newUid: 101 }]);
    expect(res.failed).toEqual(
      expect.arrayContaining([
        { ref: wrongId, reason: 'mismatch' },
        { ref: renumbered, reason: 'uidvalidity_changed' },
      ]),
    );
    expect(folders.INBOX).toBeDefined();
    await t.engine.shutdown();
  });

  it("a caller's move guard keeps the source and the new UID from the sync until it is released (I6)", async () => {
    const { client } = fakeClient({
      capabilities: ['MOVE', 'UIDPLUS'],
      folders: { INBOX: [{ uid: 1, messageId: '<a@x>' }] },
      uidValidity: { INBOX: 7 },
      onMove: (uids) => ({
        path: 'INBOX',
        destination: 'Archive',
        uidMap: new Map(uids.map((u) => [u, u + 100])),
      }),
    });
    let syncDeps: SyncDeps | null = null;
    const t = setup({
      client,
      onSync: (deps) => {
        syncDeps = deps;
      },
    });
    await t.engine.start('a');
    await t.tick('a', 'initial');
    const guard = (syncDeps as SyncDeps | null)?.moveGuard;
    if (!guard) throw new Error('the sync was given no move guard');

    const moving = ref(1, '<a@x>', 7);
    const hold = t.engine.guardMove([moving]);
    const res = await t.engine.move([moving], 'Archive');
    expect(res.moved).toEqual([{ from: moving, newUid: 101 }]);
    expect(guard.isHeld('a', 'INBOX', 1)).toBe(true);
    expect(guard.isHeld('a', 'Archive', 101)).toBe(true);
    hold.release();
    expect(guard.isHeld('a', 'INBOX', 1)).toBe(false);
    expect(guard.isHeld('a', 'Archive', 101)).toBe(false);
    await t.engine.shutdown();
  });

  it('a burst of moves on a poll-only account holds one connection, and resyncs on the next tick', async () => {
    const { client } = fakeClient({
      // no UIDPLUS: every move leaves its new UID to a sync of Archive
      capabilities: ['MOVE'],
      folders: { INBOX: [1, 2, 3, 4, 5].map((uid) => ({ uid, messageId: `<${uid}@x>` })) },
      uidValidity: { INBOX: 7 },
    });
    // a sync that takes a while, as a real one does, so anything run beside the next move overlaps it
    let open = 0;
    let peak = 0;
    const t = setup({
      client,
      onSync: (deps, id) => deps.withClient(id, () => new Promise((r) => setTimeout(r, 5))),
      lease: async (run) => {
        peak = Math.max(peak, ++open);
        try {
          return await run();
        } finally {
          open--;
        }
      },
    });
    await t.engine.start('a');
    t.healthOf.set('a', health({ mode: 'poll-only', idling: false }));
    for (const uid of [1, 2, 3, 4, 5]) await t.engine.move([ref(uid, `<${uid}@x>`, 7)], 'Archive');
    Object.assign(client, {
      list: async () => [{ path: 'INBOX', delimiter: '/' }],
      mailboxCreate: async (path: string) => ({ path, created: true }),
    });
    await t.engine.createFolder('a', 'Later');
    await new Promise((r) => setTimeout(r, 30));
    expect(peak).toBe(1);
    expect(t.syncs).toEqual([]);
    await t.tick('a', 'poll', 'poll-only');
    expect(t.syncs).toEqual(['a:LIST', 'a:INBOX', 'a:Archive']);
    await t.engine.shutdown();
  });

  it('tells removed from gone and refuses a mismatched ref', async () => {
    const { client, folders } = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: {
        INBOX: [
          { uid: 1, messageId: '<a@x>' },
          { uid: 2, messageId: '<other@x>' },
        ],
      },
      uidValidity: { INBOX: 7 },
    });
    const t = setup({ client });
    await t.engine.start('a');
    const res = await t.engine.remove([
      ref(1, '<a@x>', 7),
      ref(2, '<b@x>', 7),
      ref(9, '<z@x>', 7),
      ref(1, '<a@x>', 5),
    ]);
    expect(res.map((r) => r.outcome)).toEqual(['removed', 'mismatch', 'gone', 'uidvalidity_changed']);
    expect(folders.INBOX?.map((m) => m.uid)).toEqual([2]);
    await t.engine.shutdown();
  });

  it('reads refuse a ref that no longer names the message', async () => {
    const { client } = fakeClient({
      folders: { INBOX: [{ uid: 1, messageId: '<a@x>' }] },
      uidValidity: { INBOX: 7 },
    });
    const raw = Buffer.from('Subject: x\r\n\r\nbody');
    Object.assign(client, { fetchOne: async () => ({ uid: 1, source: raw }) });
    const t = setup({ client });
    await t.engine.start('a');
    expect(Buffer.from(await t.engine.fetchRaw(ref(1, '<a@x>', 7)))).toEqual(raw);
    await expect(t.engine.fetchRaw(ref(1, '<b@x>', 7))).rejects.toMatchObject({
      name: 'MessageMismatchError',
      code: 'mismatch',
    });
    await expect(t.engine.fetchRaw(ref(1, '<a@x>', 6))).rejects.toMatchObject({
      code: 'uidvalidity_changed',
    });
    await expect(t.engine.fetchParts(ref(2, '<a@x>', 7), ['1'])).rejects.toBeInstanceOf(NotFoundError);
    await t.engine.shutdown();
  });

  it('fetchParts reads the parts of one mail up to 150 MB together, whatever the server says of their size', async () => {
    const { client } = fakeClient({
      folders: { INBOX: [{ uid: 1, messageId: '<a@x>' }] },
      uidValidity: { INBOX: 7 },
    });
    const MB = 1024 * 1024;
    const piece = Buffer.alloc(MB);
    let sizes: Record<string, number> = {};
    let sent = 0;
    const node = (part: string) => ({ part, type: 'application/pdf', size: 1 });
    Object.assign(client, {
      fetchOne: async () => ({ uid: 1, bodyStructure: { childNodes: [node('1'), node('2')] } }),
      download: async (_uid: string, part: string) => ({
        content: (async function* () {
          for (let i = 0; i < (sizes[part] ?? 0); i++) {
            sent++;
            yield piece;
          }
        })(),
      }),
    });
    const t = setup({ client });
    await t.engine.start('a');
    sizes = { '1': 50, '2': 50 };
    const parts = await t.engine.fetchParts(ref(1, '<a@x>', 7), ['1', '2']);
    expect(parts.map((p) => p.data.byteLength)).toEqual([50 * MB, 50 * MB]);
    sent = 0;
    sizes = { '1': 100, '2': 10_000 };
    await expect(t.engine.fetchParts(ref(1, '<a@x>', 7), ['1', '2'])).rejects.toThrow(/larger than a mail/);
    expect(sent).toBe(151);
    await t.engine.shutdown();
  });

  it('readPartWindow reads one window of a part, BINARY when asked, with the part meta and the ref checks', async () => {
    const { client } = fakeClient({
      folders: { INBOX: [{ uid: 1, messageId: '<a@x>' }] },
      uidValidity: { INBOX: 7 },
    });
    const structure = {
      type: 'multipart/mixed',
      childNodes: [
        { part: '1', type: 'text/plain', encoding: '7bit', size: 4 },
        { part: '2', type: 'image/png', encoding: 'BASE64', size: 1000 },
      ],
    };
    const asked: Array<{ query: unknown; options: unknown }> = [];
    Object.assign(client, {
      fetchOne: async (
        _uid: string,
        query: { bodyParts?: Array<{ key: string; start: number }> },
        options: { binary?: boolean },
      ) => {
        asked.push({ query, options });
        const req = query.bodyParts?.[0];
        return {
          uid: 1,
          bodyStructure: structure,
          bodyParts: new Map([[req?.key ?? '', Buffer.from(`at ${req?.start}`)]]),
          ...(options.binary ? { binaryParts: new Set([req?.key]) } : {}),
        };
      },
    });
    const t = setup({ client });
    await t.engine.start('a');
    const w = await t.engine.readPartWindow(ref(1, '<a@x>', 7), '2', {
      start: 10,
      length: 5,
      binary: true,
      meta: true,
    });
    expect(Buffer.from(w?.bytes ?? []).toString()).toBe('at 10');
    expect(w).toMatchObject({ binary: true, meta: { type: 'image/png', encoding: 'base64', size: 1000 } });
    expect(asked.at(-1)).toEqual({
      query: { uid: true, bodyStructure: true, bodyParts: [{ key: '2', start: 10, maxLength: 5 }] },
      options: { uid: true, binary: true },
    });
    const plain = await t.engine.readPartWindow(ref(1, '<a@x>', 7), '2', { start: 0, length: 5 });
    expect(plain).toMatchObject({ binary: false });
    expect(plain?.meta).toBeUndefined();
    expect(await t.engine.readPartWindow(ref(1, '<a@x>', 7), '9', { start: 0, length: 5 })).toBeNull();
    await expect(
      t.engine.readPartWindow(ref(1, '<b@x>', 7), '2', { start: 0, length: 5 }),
    ).rejects.toMatchObject({ code: 'mismatch' });
    await t.engine.shutdown();
  });

  it('a read whose pooled session dropped under it is tried once more on a fresh login', async () => {
    const { client } = fakeClient({
      folders: { INBOX: [{ uid: 1, messageId: '<a@x>' }] },
      uidValidity: { INBOX: 7 },
    });
    const raw = Buffer.from('Subject: x\r\n\r\nbody');
    Object.assign(client, { fetchOne: async () => ({ uid: 1, source: raw }) });
    let fail: Error | null = null;
    const t = setup({
      client,
      lease: async (run) => {
        if (fail) throw fail;
        return run();
      },
    });
    await t.engine.start('a');
    fail = Object.assign(new Error('Connection not available'), { code: 'NoConnection' });
    expect(Buffer.from(await t.engine.fetchRaw(ref(1, '<a@x>', 7)))).toEqual(raw);
    expect(t.conn.calls).toContain('fresh a');
    // anything else is not a dropped session: no second login
    t.conn.calls.length = 0;
    fail = new Error('Mailbox does not exist');
    await expect(t.engine.fetchRaw(ref(1, '<a@x>', 7))).rejects.toThrow('Mailbox does not exist');
    expect(t.conn.calls).not.toContain('fresh a');
    await t.engine.shutdown();
  });

  it('fetchBody checks the ref against the cached row before reading anything', async () => {
    const t = setup();
    t.rows.set('a/INBOX/1', { id: 'row1', messageId: '<a@x>', uidValidity: 7 });
    await expect(t.engine.fetchBody(ref(1, '<b@x>', 7))).rejects.toBeInstanceOf(MessageMismatchError);
    await expect(t.engine.fetchBody(ref(1, '<a@x>', 8))).rejects.toMatchObject({
      code: 'uidvalidity_changed',
    });
    await expect(t.engine.fetchBody(ref(2, '<a@x>', 7))).rejects.toBeInstanceOf(NotFoundError);
  });

  it('queues a flag change the server did not take, and still reports the failure', async () => {
    const { client } = fakeClient({ folders: { INBOX: [{ uid: 1, messageId: '<a@x>' }] } });
    Object.assign(client, { messageFlagsAdd: async () => false });
    const t = setup({ client });
    t.rows.set('a/INBOX/1', { id: 'row1', messageId: '<a@x>', uidValidity: 7 });
    await t.engine.start('a');
    await expect(t.engine.setFlags([ref(1, '<a@x>')], ['\\Seen', '\\Flagged'], 'add')).rejects.toThrow();
    const queue = (t.engine as unknown as { flagQueue: { size: number } }).flagQueue;
    expect(queue.size).toBe(2);
    await t.engine.shutdown();
  });

  it('createFolder of a subfolder ("INBOX/Name" from the API) sends its levels on a "/" and a "." server', async () => {
    for (const delimiter of ['/', '.']) {
      const { client } = fakeClient({ folders: { INBOX: [] } });
      const sent: unknown[] = [];
      Object.assign(client, {
        list: async () => [{ path: 'INBOX', delimiter }],
        mailboxCreate: async (path: string[]) => {
          sent.push(path);
          return { path: path.join(delimiter), created: true };
        },
      });
      const t = setup({ client });
      await t.engine.start('a');
      expect(await t.engine.createFolder('a', 'INBOX/Name')).toBe(`INBOX${delimiter}Name`);
      expect(sent).toEqual([['INBOX', 'Name']]);
      await t.engine.shutdown();
    }
  });

  it('in read-only mode refuses every change before it reaches the server', async () => {
    const { client, calls } = fakeClient({
      capabilities: ['MOVE', 'UIDPLUS'],
      folders: { INBOX: [{ uid: 1, messageId: '<a@x>' }] },
    });
    const t = setup({ client, readOnly: true });
    await t.engine.start('a');
    const r = ref(1, '<a@x>');
    expect(await t.engine.move([r], 'Archive')).toEqual({
      moved: [],
      failed: [{ ref: r, reason: 'not_moved' }],
    });
    expect(await t.engine.remove([r])).toEqual([{ ref: r, outcome: 'failed' }]);
    await expect(t.engine.setFlags([r], ['\\Seen'], 'add')).rejects.toBeInstanceOf(ReadOnlyError);
    await expect(t.engine.append('a', 'INBOX', new Uint8Array(1), [])).rejects.toBeInstanceOf(ReadOnlyError);
    await expect(t.engine.emptyFolder('a', 'INBOX')).rejects.toBeInstanceOf(ReadOnlyError);
    await expect(t.engine.removeDraft('a', 'Drafts', 1)).rejects.toBeInstanceOf(ReadOnlyError);
    await expect(t.engine.createFolder('a', 'X')).rejects.toBeInstanceOf(ReadOnlyError);
    await expect(t.engine.markAllRead('a', 'INBOX')).rejects.toBeInstanceOf(ReadOnlyError);
    expect(calls).toEqual([]);
    await t.engine.shutdown();
  });

  it('in read-only mode hands the sync a client that cannot change mail', async () => {
    const { client } = fakeClient({ folders: { INBOX: [] } });
    let attempt: Promise<unknown> | null = null;
    const t = setup({
      client,
      readOnly: true,
      onSync: (deps, accountId) =>
        deps.withClient(accountId, async (c) => {
          attempt = c.messageDelete('1', { uid: true });
        }),
    });
    await t.engine.start('a');
    await t.engine.syncFolder('a', 'INBOX');
    await expect(attempt).rejects.toBeInstanceOf(ReadOnlyError);
    await t.engine.shutdown();
  });
});

describe('ImapMailEngine snippet indexer', () => {
  const run = (stopped = 'done') => ({ indexed: 0, attempted: 0, batches: 0, stopped }) as never;

  it('sweeps a started account every 10 minutes and stops on stop and shutdown', async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      const t = setup({
        snippets: {
          backlog: async () => true,
          index: (async (_d: unknown, id: string) => {
            calls.push(id);
            return run();
          }) as never,
        },
      });
      await t.engine.start('a');
      await t.engine.start('b');
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(calls.sort()).toEqual(['a', 'b']);
      await t.engine.stop('a');
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(calls.filter((c) => c === 'a')).toHaveLength(1);
      expect(calls.filter((c) => c === 'b')).toHaveLength(2);
      await t.engine.shutdown();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs after a backfill (first sync of a folder that inserted rows), not after a plain new-mail sync', async () => {
    const calls: string[] = [];
    const snippets = {
      backlog: async () => true,
      index: (async (_d: unknown, id: string) => {
        calls.push(id);
        return run();
      }) as never,
    };
    // a reset, not a new account: no folder walk, which kicks the indexer once more when it ends
    const backfill = setup({
      snippets,
      syncResult: () => ({ mode: 'initial', inserted: 5, resetReason: 'uidvalidity-changed' }),
    });
    await backfill.engine.start('a');
    await backfill.tick('a', 'initial');
    await flush();
    expect(calls).toEqual(['a']);
    await backfill.engine.shutdown();

    calls.length = 0;
    const incremental = setup({ snippets, syncResult: () => ({ mode: 'incremental', inserted: 5 }) });
    await incremental.engine.start('a');
    await incremental.tick('a', 'new_mail');
    await flush();
    expect(calls).toEqual([]);
    await incremental.engine.shutdown();
  });

  it('reads through the read-only wrapper in read-only mode', async () => {
    let seen: ImapFlow | undefined;
    const raw = fakeClient({ folders: {} }).client;
    const t = setup({
      client: raw,
      readOnly: true,
      syncResult: () => ({ mode: 'initial', inserted: 1 }),
      snippets: {
        backlog: async () => true,
        index: (async (deps: {
          withClient: (id: string, fn: (c: ImapFlow) => Promise<void>) => Promise<void>;
        }) => {
          await deps.withClient('a', async (c) => {
            seen = c;
          });
          return run();
        }) as never,
      },
    });
    await t.engine.start('a');
    await t.tick('a', 'initial');
    await flush();
    expect(seen).toBeDefined();
    expect(seen).not.toBe(raw);
    await t.engine.shutdown();
  });
});

describe('ImapMailEngine hardening', () => {
  it('copy refuses a ref that no longer names its message and never copies it', async () => {
    const { client, calls } = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: { INBOX: [1, 2].map((uid) => ({ uid, messageId: `<m${uid}@x>` })) },
      uidValidity: { INBOX: 7 },
      onCopy: (uids) => ({
        path: 'INBOX',
        destination: 'Label',
        uidMap: new Map(uids.map((u) => [u, u + 50])),
      }),
    });
    const t = setup({ client });
    await t.engine.start('a');
    const copies = () => calls.filter((c) => c.name === 'messageCopy').map((c) => c.args[0]);

    await expect(t.engine.copy([ref(1, '<m1@x>', 6)], 'Label')).rejects.toMatchObject({
      name: 'MessageMismatchError',
      code: 'uidvalidity_changed',
    });
    await expect(t.engine.copy([ref(2, '<someone-else@x>', 7)], 'Label')).rejects.toMatchObject({
      name: 'MessageMismatchError',
      code: 'mismatch',
    });
    await expect(t.engine.copy([ref(9, '<m9@x>', 7)], 'Label')).rejects.toBeInstanceOf(NotFoundError);
    expect(copies()).toEqual([]);

    expect(await t.engine.copy([ref(2, '<m2@x>', 7)], 'Label')).toEqual([
      { from: ref(2, '<m2@x>', 7), newUid: 52 },
    ]);
    const report = await t.engine.copyReport([ref(1, '<m1@x>', 7), ref(2, '<x@x>', 7)], 'Label');
    expect(report.failed).toEqual([{ ref: ref(2, '<x@x>', 7), reason: 'mismatch' }]);
    expect(copies()).toEqual(['2', '1']);
    await t.engine.shutdown();
  });

  it('append hands the internal date to the server, and none when not given', async () => {
    const { client } = fakeClient({ capabilities: ['UIDPLUS'], folders: { Archive: [] } });
    const dates: unknown[] = [];
    Object.assign(client, {
      append: async (_path: string, _raw: Buffer, _flags: string[], idate?: Date) => {
        dates.push(idate);
        return { destination: 'Archive', uid: 9, uidValidity: 7n };
      },
    });
    const t = setup({ client });
    await t.engine.start('a');
    const when = new Date('2014-03-05T10:00:00Z');
    expect(await t.engine.append('a', 'Archive', new Uint8Array(1), ['\\Seen'], when)).toBe(9);
    await t.engine.append('a', 'Archive', new Uint8Array(1), []);
    expect(dates).toEqual([when, undefined]);
    await t.engine.shutdown();
  });

  it('removeDraft refuses a UID it handed out once Drafts was renumbered', async () => {
    const uidValidity: Record<string, number> = { Drafts: 7 };
    const { client, calls } = fakeClient({
      capabilities: ['UIDPLUS'],
      folders: { Drafts: [{ uid: 4, messageId: '<d@x>' }] },
      uidValidity,
    });
    Object.assign(client, {
      append: async () => ({ destination: 'Drafts', uid: 4, uidValidity: 7n }),
      fetchOne: async () => ({ uid: 4, flags: new Set(['\\Draft']) }),
    });
    const t = setup({ client });
    await t.engine.start('a');
    expect(await t.engine.append('a', 'Drafts', new Uint8Array(1), ['\\Draft'])).toBe(4);
    uidValidity.Drafts = 8;
    await expect(t.engine.removeDraft('a', 'Drafts', 4)).rejects.toMatchObject({
      name: 'MessageMismatchError',
      code: 'uidvalidity_changed',
    });
    expect(calls.some((c) => c.name === 'flagsAdd' || c.name === 'messageDelete')).toBe(false);
    // under the epoch it was handed out in, the draft goes
    uidValidity.Drafts = 7;
    await t.engine.append('a', 'Drafts', new Uint8Array(1), ['\\Draft']);
    expect(await t.engine.removeDraft('a', 'Drafts', 4)).toBe('removed');
    await t.engine.shutdown();
  });

  it('setFlags refuses a ref read under another UIDVALIDITY or holding another Message-ID, and stores the rest', async () => {
    const { client, calls } = fakeClient({
      folders: { INBOX: [1, 2, 3].map((uid) => ({ uid, messageId: `<m${uid}@x>` })) },
      uidValidity: { INBOX: 7 },
    });
    const t = setup({ client });
    await t.engine.start('a');
    const stores = () => calls.filter((c) => c.name === 'flagsAdd');

    const renumbered = ref(1, '<m1@x>', 6);
    await expect(t.engine.setFlags([renumbered], ['\\Seen'], 'add')).rejects.toMatchObject({
      name: 'MessageMismatchError',
      code: 'uidvalidity_changed',
    });
    expect(stores()).toEqual([]);

    const other = ref(2, '<someone-else@x>', 7);
    const report = await t.engine.setFlagsReport(
      [other, ref(3, '<m3@x>', 7), ref(9, '<m9@x>', 7)],
      ['\\Seen'],
      'add',
    );
    expect(report).toEqual({
      applied: [ref(3, '<m3@x>', 7)],
      gone: [ref(9, '<m9@x>', 7)],
      refused: [{ ref: other, reason: 'mismatch' }],
      skipped: [],
    });
    expect(stores()).toEqual([{ name: 'flagsAdd', args: ['3', ['\\Seen']] }]);
    // a vanished message is nothing left to flag, not a refusal
    await expect(t.engine.setFlags([ref(9, '<m9@x>', 7)], ['\\Seen'], 'add')).resolves.toBeUndefined();
    // a refusal is not a failure to retry: nothing is queued
    expect((t.engine as unknown as { flagQueue: { size: number } }).flagQueue.size).toBe(0);
    await t.engine.shutdown();
  });

  it('fetchBody hands the UIDVALIDITY to check at SELECT to the server read, and refuses a mismatch', async () => {
    const asked: BodyRef[] = [];
    const bodies = {
      fetchBody: async (r: BodyRef) => {
        asked.push(r);
        if (r.uidValidity !== 8) throw new BodyUidValidityError(r.folder, r.uidValidity ?? 0, 8);
        return { html: '<p>x</p>', text: null, attachments: [], snippet: null };
      },
    } as unknown as BodyService;
    const t = setup({ bodies });
    await t.engine.start('a');
    t.rows.set('a/INBOX/1', { id: 'row1', messageId: '<a@x>', uidValidity: 7 });
    // the cached folder says 7 and the ref says nothing: the server, now at 8, is not trusted to agree
    const noValidity: MessageRef = { accountId: 'a', folder: 'INBOX', uid: 1, messageId: '<a@x>' };
    await expect(t.engine.fetchBody(noValidity)).rejects.toMatchObject({
      name: 'MessageMismatchError',
      code: 'uidvalidity_changed',
    });
    expect(asked[0]).toMatchObject({ id: 'row1', uid: 1, uidValidity: 7 });
    t.rows.set('a/INBOX/1', { id: 'row1', messageId: '<a@x>', uidValidity: 8 });
    expect((await t.engine.fetchBody(ref(1, '<a@x>', 8))).html).toBe('<p>x</p>');
    expect(asked[1]).toMatchObject({ uidValidity: 8 });
    await t.engine.shutdown();
  });

  it('fetchBody({ background }) leaves the user-activity stamp to the body service, and a plain read stamps it', async () => {
    const asked: Array<{ background?: boolean }> = [];
    const bodies = {
      fetchBody: async (_r: BodyRef, o: { background?: boolean } = {}) => {
        asked.push(o);
        return { html: null, text: 'x', attachments: [], snippet: null };
      },
    } as unknown as BodyService;
    const t = setup({ bodies });
    t.rows.set('a/INBOX/1', { id: 'row1', messageId: '<a@x>', uidValidity: 7 });
    await t.engine.fetchBody(ref(1, '<a@x>', 7), { background: true });
    await t.engine.fetchBody(ref(1, '<a@x>', 7));
    expect(asked).toEqual([{ background: true }, { background: false }]);
  });

  it('fetchHeaders({ withFlags }) answers the header block and the flags of one FETCH, after the identity check', async () => {
    const { client } = fakeClient({
      folders: { INBOX: [{ uid: 1, messageId: '<a@x>' }] },
      uidValidity: { INBOX: 7 },
    });
    const queries: object[] = [];
    Object.assign(client, {
      fetchOne: async (_uid: string, query: { flags?: boolean }) => {
        queries.push(query);
        return {
          uid: 1,
          headers: Buffer.from('Subject: x\r\nDisposition-Notification-To: a@x\r\n\r\n'),
          ...(query.flags ? { flags: new Set(['\\Seen', '$MDNSent']) } : {}),
        };
      },
    });
    const t = setup({ client });
    await t.engine.start('a');
    expect(await t.engine.fetchHeaders(ref(1, '<a@x>', 7), { withFlags: true })).toEqual({
      headers: new Uint8Array(Buffer.from('Subject: x\r\nDisposition-Notification-To: a@x\r\n\r\n')),
      flags: ['$MDNSent', '\\Seen'],
    });
    expect(Buffer.from(await t.engine.fetchHeaders(ref(1, '<a@x>', 7))).toString()).toContain('Subject: x');
    expect(queries).toEqual([{ headers: true, flags: true }, { headers: true }]);
    await expect(t.engine.fetchHeaders(ref(1, '<b@x>', 7), { withFlags: true })).rejects.toMatchObject({
      name: 'MessageMismatchError',
      code: 'mismatch',
    });
    await expect(t.engine.fetchHeaders(ref(1, '<a@x>', 6), { withFlags: true })).rejects.toMatchObject({
      code: 'uidvalidity_changed',
    });
    // a FETCH answer without FLAGS is not "no flags": a receipt could go out twice
    Object.assign(client, { fetchOne: async () => ({ uid: 1, headers: Buffer.from('Subject: x\r\n\r\n') }) });
    await expect(t.engine.fetchHeaders(ref(1, '<a@x>', 7), { withFlags: true })).rejects.toThrow(/no FLAGS/);
    await t.engine.shutdown();
  });

  it('fetchHeaders returns the header bytes untouched, raw 8-bit latin-1 included', async () => {
    const raw = Buffer.concat([
      Buffer.from('Subject: caf'),
      Buffer.from([0xe9, 0xff, 0x80]),
      Buffer.from('\r\nFrom: a@x\r\n\r\n'),
    ]);
    const { client } = fakeClient({
      folders: { INBOX: [{ uid: 1, messageId: '<a@x>' }] },
      uidValidity: { INBOX: 7 },
    });
    Object.assign(client, {
      fetchOne: async (_uid: string, query: { flags?: boolean }) => ({
        uid: 1,
        headers: raw,
        ...(query.flags ? { flags: new Set(['\\Seen']) } : {}),
      }),
    });
    const t = setup({ client });
    await t.engine.start('a');
    const plain = await t.engine.fetchHeaders(ref(1, '<a@x>', 7));
    expect(plain).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(plain).equals(raw)).toBe(true);
    const withFlags = await t.engine.fetchHeaders(ref(1, '<a@x>', 7), { withFlags: true });
    expect(Buffer.from(withFlags.headers).equals(raw)).toBe(true);
    await t.engine.shutdown();
  });

  describe('markAllRead', () => {
    /** INBOX at UIDVALIDITY 7 whose UNSEEN search answers `unseen`, recording the order of events in `log`. */
    function inbox(log: string[], unseen: number[], uidValidity = 7) {
      const stored: number[][] = [];
      const client = {
        mailbox: false as false | { uidValidity: bigint },
        async getMailboxLock() {
          client.mailbox = { uidValidity: BigInt(uidValidity) };
          log.push('lock');
          return { release() {} };
        },
        async search(q: { uid?: string }) {
          log.push(`search ${q.uid}`);
          return unseen;
        },
        async messageFlagsAdd(set: string) {
          stored.push(set.split(',').map(Number));
          return true;
        },
      };
      return { client: client as unknown as ImapFlow, stored };
    }

    it('takes the ceiling from the cache before the server, skips rows unread in the cache, and counts', async () => {
      const order: string[] = [];
      // 12 arrived on the server after the cache's last row (10): the search must not reach it
      const { client, stored } = inbox(order, [3, 5, 8, 10, 12]);
      const t = setup({ client });
      await t.engine.start('a');
      t.ceilings.set('a/INBOX', { uidCeiling: 10, uidValidity: 7 });
      t.unread.set('a/INBOX', [5, 11]);
      const { folderCeiling, unreadUids } = t.store;
      t.store.folderCeiling = (a, f) => {
        order.push('ceiling');
        return folderCeiling(a, f);
      };
      t.store.unreadUids = (a, f, n) => {
        order.push(`unread <= ${n}`);
        return unreadUids(a, f, n);
      };
      const res = await t.engine.markAllRead('a', 'INBOX');
      expect(res).toEqual({ marked: 3, skipped: 1, uidCeiling: 10 });
      expect(stored).toEqual([[3, 8, 10]]);
      // the cache read after the search: a row marked unread again meanwhile is still left alone
      expect(order).toEqual(['ceiling', 'lock', 'search 1:10', 'unread <= 10']);
      await t.engine.shutdown();
    });

    it('takes a ceiling given by the caller as is, and marks nothing for an empty cache', async () => {
      const order: string[] = [];
      const { client, stored } = inbox(order, [3]);
      const t = setup({ client });
      await t.engine.start('a');
      expect(await t.engine.markAllRead('a', 'INBOX', { uidCeiling: 4, uidValidity: 7 })).toEqual({
        marked: 1,
        skipped: 0,
        uidCeiling: 4,
      });
      expect(t.log).not.toContain('ceiling a/INBOX');
      expect(order).toEqual(['lock', 'search 1:4']);
      order.length = 0;
      expect(await t.engine.markAllRead('a', 'Archive')).toEqual({ marked: 0, skipped: 0, uidCeiling: 0 });
      expect(order).toEqual([]);
      expect(stored).toEqual([[3]]);
      await t.engine.shutdown();
    });

    it('sends nothing without a UIDVALIDITY to check, and takes a ceiling only with its UIDVALIDITY', async () => {
      const order: string[] = [];
      const { client, stored } = inbox(order, [3]);
      const t = setup({ client });
      await t.engine.start('a');
      // a cache that never stored the folder's UIDVALIDITY: the UIDs could not be checked on the server
      t.ceilings.set('a/INBOX', { uidCeiling: 10, uidValidity: null });
      await expect(t.engine.markAllRead('a', 'INBOX')).rejects.toMatchObject({
        name: 'MessageMismatchError',
        code: 'unprovable',
      });
      // a ceiling alone would be checked against whatever the cache holds now: refused before any read
      await expect(t.engine.markAllRead('a', 'INBOX', { uidCeiling: 4 } as never)).rejects.toThrow(
        'uidCeiling and uidValidity go together',
      );
      expect(order).toEqual([]);
      expect(stored).toEqual([]);
      await t.engine.shutdown();
    });

    it('refuses a folder renumbered since the ceiling was taken, without retrying', async () => {
      const order: string[] = [];
      const { client, stored } = inbox(order, [3], 8);
      const t = setup({ client });
      await t.engine.start('a');
      t.ceilings.set('a/INBOX', { uidCeiling: 10, uidValidity: 7 });
      await expect(t.engine.markAllRead('a', 'INBOX')).rejects.toMatchObject({
        name: 'MessageMismatchError',
        code: 'uidvalidity_changed',
      });
      expect(order).toEqual(['lock']);
      expect(stored).toEqual([]);
      await t.engine.shutdown();
    });

    /** Makes the UNSEEN search throw while `down()` says so. */
    function failingSearch(client: ImapFlow, down: () => boolean) {
      const raw = client as unknown as { search: (q: { uid?: string }) => Promise<number[]> };
      const search = raw.search;
      raw.search = async (q) => {
        if (down()) throw new Error('connection not available');
        return search(q);
      };
    }

    it('when every retry fails, the operation is queued and goes out once the account is back', async () => {
      const { client, stored } = inbox([], [3, 5]);
      let down = true;
      failingSearch(client, () => down);
      const t = setup({ client });
      await t.engine.start('a');
      t.ceilings.set('a/INBOX', { uidCeiling: 10, uidValidity: 7 });
      const marker = { begun: 0, ended: 0, begin() {}, end() {} };
      marker.begin = () => void marker.begun++;
      marker.end = () => void marker.ended++;
      await expect(t.engine.markAllRead('a', 'INBOX', { retryDelaysMs: [0, 0], marker })).rejects.toThrow(
        'connection not available',
      );
      expect(stored).toEqual([]);
      // still open: the change has not reached the server
      expect(marker).toMatchObject({ begun: 1, ended: 0 });
      down = false;
      t.healthOf.set('a', health({ connected: true }));
      t.conn.emit({ type: 'account_connected', accountId: 'a' });
      await until(() => marker.ended > 0);
      expect(stored).toEqual([[3, 5]]);
      expect(marker).toMatchObject({ begun: 1, ended: 1 });
      await t.engine.shutdown();
    });

    it('keeps the rows read in the cache while the retries wait past the local-wins window', async () => {
      vi.useFakeTimers();
      try {
        const { client, stored } = inbox([], [3, 5]);
        let failures = 2;
        failingSearch(client, () => failures-- > 0);
        const t = setup({ client });
        await t.engine.start('a');
        t.ceilings.set('a/INBOX', { uidCeiling: 10, uidValidity: 7 });
        // the cache as a sync leaves it: the caller's read stamp (now) lapses after 30 s unless held,
        // and the sync then reverts the rows to the server's unread
        let stampedAt = Date.now();
        t.store.holdRead = async () => {
          stampedAt = Date.now();
          return 2;
        };
        t.store.unreadUids = async () => (Date.now() - stampedAt >= LOCAL_WINS_WINDOW_MS ? [3, 5] : []);
        // the default waits: 5 s, then 30 s, so the last attempt runs past the window
        const done = t.engine.markAllRead('a', 'INBOX');
        await vi.advanceTimersByTimeAsync(40_000);
        expect(await done).toEqual({ marked: 2, skipped: 0, uidCeiling: 10 });
        expect(stored).toEqual([[3, 5]]);
        // released once the server took it: the server's state wins again
        const held = stampedAt;
        await vi.advanceTimersByTimeAsync(40_000);
        expect(stampedAt).toBe(held);
        await t.engine.shutdown();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('a poll-only tick asks STATUS on its own client and syncs the folders found changed on the same tick', async () => {
    const pooled = fakeClient({ folders: {} }).client;
    const tickClient = fakeClient({ folders: {} }).client;
    const statusAsked: string[] = [];
    Object.assign(tickClient, {
      status: async (path: string) => {
        statusAsked.push(path);
        return path === 'Archive'
          ? { messages: 3, unseen: 0, uidNext: 9, uidValidity: 7 }
          : { messages: 10, unseen: 2, uidNext: 11, uidValidity: 7 };
      },
    });
    const pooledUse: string[] = [];
    Object.assign(pooled, {
      status: async (path: string) => {
        pooledUse.push(path);
        return false;
      },
    });
    const checkpoint = { uidNext: '11', uidValidity: '7', modseq: null, at: new Date() };
    const folder = (path: string): FolderState => ({
      id: path,
      path,
      cachedTotal: 10,
      cachedUnread: 2,
      attemptedAt: null,
      server: null,
      statusError: null,
      checkpoint,
    });
    let rev = 0;
    const statusStore: StatusStore = {
      listSelectable: async () => [folder('INBOX'), folder('Archive')],
      nextRevision: async () => String(++rev),
      recordSample: async () => true,
      recordError: async () => {},
      checkpoint: async () => true,
    };
    const t = setup({ client: pooled, statusStore });
    t.listen('folder_counts');
    await t.engine.start('a');
    t.healthOf.set('a', health({ mode: 'poll-only', idling: false }));
    await (t.engine as unknown as { tick: TickHandler }).tick({
      accountId: 'a',
      client: tickClient,
      reason: 'poll',
      mode: 'poll-only',
    });
    expect(statusAsked).toEqual(['INBOX', 'Archive']);
    expect(t.syncs).toEqual(['a:LIST', 'a:INBOX', 'a:Archive']);
    expect(t.events).toEqual([{ type: 'folder_counts', accountId: 'a' }]);

    // the scheduler's own loop and a forced refresh never open a client for it
    const scheduler = (
      t.engine as unknown as {
        scheduler: { tick(): Promise<void>; scheduleCountRefresh(a: string, f: string[]): void };
      }
    ).scheduler;
    await scheduler.tick();
    scheduler.scheduleCountRefresh('a', ['Archive']);
    await new Promise((r) => setTimeout(r, 5_100));
    expect(pooledUse).toEqual([]);
    await t.engine.shutdown();
  }, 10_000);

  it('the staleness probe recycles a persistent connection that missed INBOX mail, over a fresh login', async () => {
    const { client } = fakeClient({
      folders: { INBOX: [{ uid: 5 }, { uid: 6 }] },
      arrivals: { INBOX: [{ uid: 6 }] },
    });
    const inboxReader: InboxReader = { maxUid: async () => 5, cachedUids: async () => new Set() };
    const t = setup({ client, inboxReader });
    await t.engine.start('a');
    const live = {};
    t.healthOf.set('a', health({ lastSyncAt: new Date(0).toISOString() }));
    t.probeOf.set('a', { connection: live, syncRunningMs: null });
    const staleness = (t.engine as unknown as { staleness: { checkAll(): Promise<void> } }).staleness;

    await staleness.checkAll();
    expect(t.conn.calls).toContain('fresh a');
    expect(t.conn.calls).toContain('recycle a after 0');
    expect(t.engine.health('a').staleness).toMatchObject({ lastMissed: 1, recycled: 1, lastError: null });
    expect(t.engine.health('a').staleness.lastMissedAt).not.toBeNull();

    // a healthy sync in flight is left alone; a hung one is replaced after it had a moment to unwind
    t.conn.calls.length = 0;
    t.probeOf.set('a', { connection: live, syncRunningMs: 10_000 });
    await staleness.checkAll();
    expect(t.conn.calls.filter((c) => c.startsWith('recycle'))).toEqual([]);
    t.probeOf.set('a', { connection: live, syncRunningMs: 31_000 });
    await staleness.checkAll();
    expect(t.conn.calls).toContain('recycle a after 3000');
    expect(t.engine.health('a').staleness.recycled).toBe(2);

    // poll-only accounts log in afresh every tick: nothing to probe
    t.conn.calls.length = 0;
    t.healthOf.set('a', health({ mode: 'poll-only' }));
    await staleness.checkAll();
    expect(t.conn.calls).toEqual([]);
    await t.engine.shutdown();
  });

  it('a failed staleness probe is recorded and shown, and recycles nothing', async () => {
    const inboxReader: InboxReader = {
      maxUid: async () => 5,
      cachedUids: async () => {
        throw new Error('db down');
      },
    };
    const { client } = fakeClient({ folders: { INBOX: [{ uid: 6 }] }, arrivals: { INBOX: [{ uid: 6 }] } });
    const t = setup({ client, inboxReader });
    await t.engine.start('a');
    t.healthOf.set('a', health({ lastSyncAt: new Date(0).toISOString() }));
    t.probeOf.set('a', { connection: {}, syncRunningMs: null });
    await (t.engine as unknown as { staleness: { checkAll(): Promise<void> } }).staleness.checkAll();
    expect(t.engine.health('a').staleness).toMatchObject({ lastError: 'db down', recycled: 0 });
    expect(t.conn.calls.filter((c) => c.startsWith('recycle'))).toEqual([]);
    await t.engine.shutdown();
  });

  it('warms the bodies of new INBOX mail right after the sync that found it, but not for poll-only or bulk', async () => {
    const warmed: Array<{ ref: BodyRef; background: boolean | undefined }> = [];
    const bodies = {
      fetchBody: async (r: BodyRef, o: { background?: boolean } = {}) => {
        warmed.push({ ref: r, background: o.background });
        return { html: null, text: null, attachments: [], snippet: null };
      },
    } as unknown as BodyService;
    let count = 1;
    const t = setup({
      bodies,
      prefetchBodies: true,
      onSync: (deps, accountId, folder) => {
        if (folder !== 'INBOX') return;
        const messages = Array.from({ length: Math.min(count, 5) }, (_, i) => ({
          id: `row${i}`,
          accountId,
          folder,
          uid: 40 + i,
        }));
        deps.emit(
          accountId,
          ws.newMessages({ accountId, folder, messages, count, alertMessages: messages, alertCount: count }),
        );
      },
    });
    await t.engine.start('a');
    t.healthOf.set('a', health());
    await t.tick('a', 'new_mail');
    await flush();
    expect(warmed).toEqual([
      { ref: { id: 'row0', accountId: 'a', folder: 'INBOX', uid: 40 }, background: true },
    ]);

    warmed.length = 0;
    count = 6; // an import, not new mail
    await t.tick('a', 'new_mail');
    await flush();
    expect(warmed).toEqual([]);

    count = 1;
    t.healthOf.set('a', health({ mode: 'poll-only' }));
    await t.tick('a', 'poll', 'poll-only');
    await flush();
    expect(warmed).toEqual([]);
    await t.engine.shutdown();
  });
});

describe('ImapMailEngine body backfill', () => {
  const started = async (bodyBackfill: boolean) => {
    const infos: string[] = [];
    const logger = {
      ...silent,
      info: (_o: unknown, msg?: string) => void infos.push(String(msg)),
      child: () => logger,
    } as unknown as Logger;
    const t = setup({ logger, bodyBackfill });
    await t.engine.start('a');
    await flush();
    await t.engine.shutdown();
    return infos;
  };

  it('stays off unless asked for', async () => {
    expect(await started(false)).not.toContain('body backfill started');
  });

  it('starts when the account starts, once enabled', async () => {
    expect(await started(true)).toContain('body backfill started');
  });
});

describe('ImapMailEngine STATUS freshness', () => {
  it('checks the folders the account syncs, reports them in statusFreshness and forgets a stopped account', async () => {
    const checkpoint = { uidNext: null, uidValidity: null, modseq: null, at: null };
    const folder = (path: string) => ({
      id: path,
      path,
      cachedTotal: 0,
      cachedUnread: 0,
      attemptedAt: null,
      server: { total: 0, unread: 0, at: new Date() },
      statusError: null,
      checkpoint,
    });
    const statusStore: StatusStore = {
      listSelectable: async () => [folder('INBOX'), folder('Archive')],
      nextRevision: async () => '1',
      recordSample: async () => true,
      recordError: async () => {},
      checkpoint: async () => true,
    };
    const t = setup({ statusStore });
    await t.engine.start('a');
    expect(t.engine.statusFreshness('a')).toBeUndefined();
    await (t.engine as unknown as { freshness: { checkAll(): Promise<void> } }).freshness.checkAll();
    expect(t.engine.statusFreshness('a')).toMatchObject({ folders: 2, stale: 0, neverObserved: 0 });
    await t.engine.stop('a');
    expect(t.engine.statusFreshness('a')).toBeUndefined();
    await t.engine.shutdown();
  });
});

describe('ImapMailEngine body index', () => {
  const logged = () => {
    const infos: string[] = [];
    const logger = {
      ...silent,
      info: (_o: unknown, msg?: string) => void infos.push(String(msg)),
      child: () => logger,
    } as unknown as Logger;
    return { infos, logger };
  };

  it('is off unless given, and then reports no progress', async () => {
    const t = setup();
    await t.engine.start('a');
    expect(t.engine.bodyIndexProgress('a')).toBeUndefined();
    await t.engine.shutdown();
  });

  it('starts with the account, replaces the body backfill, and stops with the engine', async () => {
    const { infos, logger } = logged();
    const t = setup({ logger, bodyIndex: true, bodyBackfill: true });
    await t.engine.start('a');
    expect(t.engine.bodyIndexProgress('a')).toMatchObject({ state: expect.any(String) });
    await flush();
    expect(infos).not.toContain('body backfill started');
    await t.engine.shutdown();
    expect(t.engine.bodyIndexProgress('a')).toBeUndefined();
  });

  it('gives a poll-only account no queue: its bodies are filled on each poll, on the poll connection, last', async () => {
    const { infos, logger } = logged();
    const statusStore: StatusStore = {
      listSelectable: async () => [],
      nextRevision: async () => '1',
      recordSample: async () => true,
      recordError: async () => {},
      checkpoint: async () => true,
    };
    const t = setup({ logger, bodyIndex: true, statusStore });
    t.healthOf.set('a', health({ mode: 'poll-only', idling: false }));
    await t.engine.start('a');
    expect(t.engine.bodyIndexProgress('a')).toBeUndefined();
    expect(infos).not.toContain('body index started');
    const indexer = (t.engine as unknown as { bodyIndexer: BodyIndexer }).bodyIndexer;
    const passes: Array<{ syncsBefore: number; maxMs: number | undefined; on: unknown }> = [];
    vi.spyOn(indexer, 'runOn').mockImplementation(async (_id, using, budget) => {
      passes.push({
        syncsBefore: t.syncs.length,
        maxMs: budget?.maxMs,
        on: await using('a', async (c) => c),
      });
      return 0;
    });
    const tickClient = Object.assign(fakeClient({ folders: {} }).client, { usable: true });
    await (t.engine as unknown as { tick: TickHandler }).tick({
      accountId: 'a',
      client: tickClient,
      reason: 'poll',
      mode: 'poll-only',
    });
    expect(passes).toHaveLength(1);
    // after the poll's sync work, on its own connection, inside the poll's wall clock
    expect(passes[0]?.syncsBefore).toBe(t.syncs.length);
    expect(passes[0]?.on).toBe(tickClient);
    expect(passes[0]?.maxMs).toBeLessThanOrEqual(indexer.pollMs);
    expect(passes[0]?.maxMs).toBeGreaterThan(0);
    // a connection that broke during the poll gets no pass
    Object.assign(tickClient, { usable: false });
    await (t.engine as unknown as { tick: TickHandler }).tick({
      accountId: 'a',
      client: tickClient,
      reason: 'poll',
      mode: 'poll-only',
    });
    expect(passes).toHaveLength(1);
    await t.engine.shutdown();
  });

  it('stops the queue of an account that went poll-only at its first poll, and starts it again on reconnect', async () => {
    const statusStore: StatusStore = {
      listSelectable: async () => [],
      nextRevision: async () => '1',
      recordSample: async () => true,
      recordError: async () => {},
      checkpoint: async () => true,
    };
    const t = setup({ bodyIndex: true, statusStore });
    await t.engine.start('a');
    const indexer = (t.engine as unknown as { bodyIndexer: BodyIndexer }).bodyIndexer;
    expect(indexer.queued('a')).toBe(true);
    vi.spyOn(indexer, 'runOn').mockResolvedValue(0);
    t.healthOf.set('a', health({ mode: 'poll-only', idling: false }));
    const tick = (t.engine as unknown as { tick: TickHandler }).tick;
    const polled = Object.assign(fakeClient({ folders: {} }).client, { usable: true });
    await tick({ accountId: 'a', client: polled, reason: 'poll', mode: 'poll-only' });
    expect(indexer.queued('a')).toBe(false);
    expect(indexer.runOn).toHaveBeenCalledOnce();
    t.healthOf.set('a', health());
    await tick({
      accountId: 'a',
      client: fakeClient({ folders: {} }).client,
      reason: 'initial',
      mode: 'persistent',
    });
    expect(indexer.queued('a')).toBe(true);
    await t.engine.shutdown();
  });

  it('backgroundBusy is true in the user-activity window and during a sync or reindex, false otherwise', async () => {
    const t = setup();
    const inner = t.engine as unknown as {
      bodies: { lastUserActivity: () => number };
      syncing: Map<string, number>;
      reindexes: Map<string, Promise<void>>;
    };
    let last = 0;
    inner.bodies.lastUserActivity = () => last;
    expect(t.engine.backgroundBusy('a')).toBe(false);
    last = Date.now() - 1000;
    expect(t.engine.backgroundBusy('a')).toBe(true);
    last = Date.now() - 20_000;
    expect(t.engine.backgroundBusy('a')).toBe(false);
    inner.syncing.set('a', 1);
    expect(t.engine.backgroundBusy('a')).toBe(true);
    expect(t.engine.backgroundBusy('b')).toBe(false);
    inner.syncing.delete('a');
    inner.reindexes.set('a', Promise.resolve());
    expect(t.engine.backgroundBusy('a')).toBe(true);
    inner.reindexes.clear();
    expect(t.engine.backgroundBusy('a')).toBe(false);
    await t.engine.shutdown();
  });

  it('stops the account queue when the account stops', async () => {
    const t = setup({ bodyIndex: true });
    await t.engine.start('a');
    expect(t.engine.bodyIndexProgress('a')).toBeDefined();
    await t.engine.stop('a');
    expect(t.engine.bodyIndexProgress('a')).toBeUndefined();
    await t.engine.shutdown();
  });
});

describe('ImapMailEngine and a deleted account', () => {
  afterEach(() => vi.useRealTimers());

  const capture = () => {
    const lines: string[] = [];
    const record =
      (level: string) =>
      (o: unknown, msg?: string): void => {
        lines.push(`${level} ${typeof o === 'string' ? o : msg}`);
      };
    const logger = {
      ...silent,
      debug() {},
      info() {},
      warn: record('warn'),
      error: record('error'),
      child: () => logger,
    } as unknown as Logger;
    return { logger, lines };
  };

  it('the API deletes the row then stops the account: nothing of it keeps running or logs an error', async () => {
    vi.useFakeTimers();
    const { logger, lines } = capture();
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const statusStore: StatusStore = {
      listSelectable: async () => [],
      nextRevision: async () => '1',
      recordSample: async () => true,
      recordError: async () => {},
      checkpoint: async () => true,
    };
    const t = setup({
      logger,
      statusStore,
      onSync: async (deps, accountId, folder) => {
        if (folder !== 'Archive') return;
        await gate;
        deps.emit(accountId, ws.folderUpdated(accountId, folder));
        throw new Error('insert or update on table "messages" violates foreign key constraint');
      },
    });
    await t.engine.start('a');
    t.healthOf.set('a', health());
    // a mutation just asked for a count refresh, and a folder sync is in flight
    await t.engine.markAllRead('a', 'INBOX').catch(() => {});
    const late = t.engine.syncFolder('a', 'Archive').catch(() => {});

    t.gone.add('a');
    await t.engine.stop('a');
    release();
    await late;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(lines).toEqual([]);
    await t.engine.shutdown();
  });

  it('a staleness probe in flight when the account is removed ends without a warning', async () => {
    const { logger, lines } = capture();
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const inboxReader: InboxReader = {
      maxUid: async () => {
        await gate;
        return 5;
      },
      cachedUids: async () => new Set(),
    };
    const t = setup({ logger, inboxReader });
    await t.engine.start('a');
    t.healthOf.set('a', health());
    t.probeOf.set('a', { connection: {}, syncRunningMs: null });
    const probe = (t.engine as unknown as { staleness: { checkAll(): Promise<void> } }).staleness.checkAll();
    t.gone.add('a');
    await t.engine.stop('a');
    release();
    await probe;
    expect(lines).toEqual([]);
    expect(t.engine.health('a').staleness.lastError).toBeNull();
    await t.engine.shutdown();
  });

  it('a tick that finds its row gone stops the account quietly instead of failing', async () => {
    const { logger, lines } = capture();
    let deleted = false;
    const t = setup({
      logger,
      onSync: () => {
        if (deleted) throw new Error('insert or update on table "messages" violates foreign key constraint');
      },
    });
    await t.engine.start('a');
    t.gone.add('a');
    deleted = true;
    await expect(t.tick('a', 'interval')).resolves.toBeUndefined();
    expect(t.conn.calls).toContain('stop a');
    expect(lines).toEqual([]);
    expect(t.engine.health('a').connected).toBe(false);
    await t.engine.shutdown();
  });

  it('a tick that fails while the row is still there still fails', async () => {
    const t = setup({
      onSync: () => {
        throw new Error('NO [UNAVAILABLE] try later');
      },
    });
    await t.engine.start('a');
    await expect(t.tick('a', 'interval')).rejects.toThrow(/UNAVAILABLE/);
    expect(t.conn.calls).not.toContain('stop a');
    await t.engine.shutdown();
  });
});

describe('folders left out of the sync (PUT /api/accounts/:id/synced-folders)', () => {
  const asInner = (engine: unknown) =>
    engine as {
      requestSync(a: string, f: string): boolean;
      pending: Map<string, Set<string>>;
    };

  it('the first walk skips a left-out folder, INBOX is synced even when the table names it', async () => {
    const t = setup({
      folders: [{ path: 'INBOX' }, { path: 'Archive' }, { path: 'Big' }],
      syncResult: (folder) => (folder === 'INBOX' ? { mode: 'initial' } : {}),
    });
    t.exclusions.set('a', ['Big', 'INBOX', 'inbox']);
    t.listen('backfill_all_complete');
    await t.engine.start('a');
    await t.tick('a', 'initial');
    await until(() => t.events.length === 1);
    expect(t.syncs).toEqual(['a:LIST', 'a:INBOX', 'a:LIST', 'a:INBOX (walk)', 'a:Archive (walk)']);
    await t.engine.shutdown();
  });

  it('no STATUS-driven, background or on-demand sync of a left-out folder; the others go on', async () => {
    const t = setup();
    t.exclusions.set('a', ['Big']);
    await t.engine.start('a');
    t.healthOf.set('a', health());
    expect(asInner(t.engine).requestSync('a', 'Big')).toBe(false);
    expect(asInner(t.engine).requestSync('a', 'Archive')).toBe(true);
    await t.engine.syncFolder('a', 'Big');
    await t.engine.syncFolder('a', 'INBOX');
    await flush();
    expect(t.syncs).toEqual(['a:Archive', 'a:INBOX']);
    await t.engine.shutdown();
  });

  it('a poll-only tick asks no STATUS of a left-out folder', async () => {
    const tickClient = fakeClient({ folders: {} }).client;
    const statusAsked: string[] = [];
    Object.assign(tickClient, {
      status: async (path: string) => {
        statusAsked.push(path);
        return { messages: 1, unseen: 0, uidNext: 2, uidValidity: 7 };
      },
    });
    const folder = (path: string): FolderState => ({
      id: path,
      path,
      cachedTotal: 1,
      cachedUnread: 0,
      attemptedAt: null,
      server: null,
      statusError: null,
      checkpoint: { uidNext: '2', uidValidity: '7', modseq: null, at: new Date() },
    });
    let rev = 0;
    const statusStore: StatusStore = {
      listSelectable: async () => [folder('INBOX'), folder('Archive'), folder('Big')],
      nextRevision: async () => String(++rev),
      recordSample: async () => true,
      recordError: async () => {},
      checkpoint: async () => true,
    };
    const t = setup({ statusStore });
    t.exclusions.set('a', ['Big']);
    await t.engine.start('a');
    t.healthOf.set('a', health({ mode: 'poll-only', idling: false }));
    await (t.engine as unknown as { tick: TickHandler }).tick({
      accountId: 'a',
      client: tickClient,
      reason: 'poll',
      mode: 'poll-only',
    });
    expect(statusAsked).toEqual(['INBOX', 'Archive']);
    await t.engine.shutdown();
  });

  it('a reload drops a newly left-out folder from the queue and syncs one taken back in', async () => {
    const t = setup();
    t.exclusions.set('a', ['Old']);
    await t.engine.start('a');
    t.healthOf.set('a', health({ mode: 'poll-only' }));
    expect(asInner(t.engine).requestSync('a', 'Archive')).toBe(true);
    t.exclusions.set('a', ['Archive']);
    await t.engine.reloadSyncSelection('a');
    expect([...(asInner(t.engine).pending.get('a') ?? [])]).toEqual(['Old']);
    await t.tick('a', 'poll', 'poll-only');
    expect(t.syncs).toEqual(['a:LIST', 'a:INBOX', 'a:Old']);
    // an account the engine does not run is left alone
    await t.engine.reloadSyncSelection('stopped');
    await t.engine.shutdown();
  });

  it('two saves in a row: a slow read of the first choice never overwrites the second', async () => {
    const t = setup();
    await t.engine.start('a');
    t.healthOf.set('a', health());
    let release: (paths: string[]) => void = () => {};
    const reads: string[] = [];
    (t.engine as unknown as { selection: { excluded(): Promise<string[]> } }).selection = {
      excluded: () => {
        reads.push('read');
        // the first read answers late, with the first save's choice; later ones see the second save
        return reads.length === 1 ? new Promise<string[]>((r) => (release = r)) : Promise.resolve(['B']);
      },
    };
    const first = t.engine.reloadSyncSelection('a');
    const second = t.engine.reloadSyncSelection('a');
    await flush();
    expect(reads).toHaveLength(1); // the second read waits for the first
    release(['A']);
    await Promise.all([first, second]);
    expect(asInner(t.engine).requestSync('a', 'B')).toBe(false);
    expect(asInner(t.engine).requestSync('a', 'A')).toBe(true);
    await t.engine.shutdown();
  });

  it('an unreadable choice at start syncs every folder, and says so', async () => {
    const warned: string[] = [];
    const logger = { ...silent, warn: (_o: unknown, msg: string) => warned.push(msg) } as never;
    const t = setup({ logger });
    (t.engine as unknown as { selection: { excluded(): Promise<string[]> } }).selection = {
      excluded: async () => {
        throw new Error('connection refused');
      },
    };
    await t.engine.start('a');
    expect(asInner(t.engine).requestSync('a', 'Big')).toBe(true);
    expect(warned).toContain('folder sync selection unreadable: every folder is synced');
    await t.engine.shutdown();
  });
});

describe('ImapMailEngine shutdown', () => {
  it('lets a sync tick under way end its writes before it closes the connections', async () => {
    const order: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const t = setup({
      onSync: async (_deps, _id, folder) => {
        if (folder !== 'INBOX') return;
        order.push('sync started');
        await gate;
        order.push('sync wrote its rows');
      },
    });
    t.conn.shutdown = async () => {
      order.push('connections closed');
    };
    await t.engine.start('a');
    const tick = t.tick('a', 'new_mail');
    await until(() => order.length === 1);
    const stopped = t.engine.shutdown().then(() => order.push('engine down'));
    await flush();
    await flush();
    expect(order).toEqual(['sync started']);
    release();
    await stopped;
    await tick;
    expect(order).toEqual(['sync started', 'sync wrote its rows', 'connections closed', 'engine down']);
  });

  it('starts no new tick once it is shutting down', async () => {
    const t = setup();
    await t.engine.start('a');
    await t.engine.shutdown();
    await t.tick('a', 'new_mail');
    expect(t.syncs).toEqual([]);
  });

  it('closes the connections under a sync that runs past the settle time, and says so', async () => {
    const warned: string[] = [];
    const logger = {
      ...silent,
      warn: (_o: unknown, msg?: string) => void warned.push(String(msg)),
      child: () => logger,
    } as unknown as Logger;
    let closed = false;
    const t = setup({
      shutdownSettleMs: 20,
      logger,
      onSync: (_deps, _id, folder) => (folder === 'INBOX' ? new Promise<void>(() => {}) : undefined),
    });
    t.conn.shutdown = async () => {
      closed = true;
    };
    await t.engine.start('a');
    void t.tick('a', 'new_mail');
    await flush();
    await t.engine.shutdown();
    expect(closed).toBe(true);
    expect(warned).toContain('engine work still running at shutdown: closing the connections under it');
  });
});

describe('ImapMailEngine counts after the user own read', () => {
  /**
   * INBOX and Archive with unread mail; STATUS answers what the server holds now (`unseen`), and every
   * lease, STORE and STATUS is written to `order`, so a test can tell which session asked what, and when.
   */
  function counted(order: string[]) {
    const fake = fakeClient({
      folders: {
        INBOX: [1, 2].map((uid) => ({ uid, messageId: `<m${uid}@x>` })),
        Archive: [5].map((uid) => ({ uid, messageId: `<m${uid}@x>` })),
      },
      uidValidity: { INBOX: 7, Archive: 7 },
    });
    const unseen: Record<string, number> = { INBOX: 2, Archive: 1 };
    Object.assign(fake.client, {
      status: async (path: string) => {
        order.push(`status ${path}`);
        return { path, messages: 2, unseen: unseen[path] ?? 0, uidNext: 10, uidValidity: 7 };
      },
      messageFlagsAdd: async (set: string) => {
        order.push(`store ${set}`);
        for (const uid of set.split(',').map(Number)) if (uid <= 2) unseen.INBOX = (unseen.INBOX ?? 1) - 1;
        return true;
      },
      search: async () => [1, 2],
    });
    const samples: Array<{ folder: string; unread: number }> = [];
    let rev = 0;
    const folder = (path: string): FolderState => ({
      id: path,
      path,
      cachedTotal: 2,
      cachedUnread: 2,
      attemptedAt: null,
      server: null,
      statusError: null,
      checkpoint: { uidNext: '10', uidValidity: '7', modseq: null, at: new Date() },
    });
    const statusStore: StatusStore = {
      listSelectable: async () => [folder('INBOX'), folder('Archive')],
      nextRevision: async () => String(++rev),
      recordSample: async (id, _rev, s) => {
        samples.push({ folder: id, unread: s.unseen });
        return true;
      },
      recordError: async () => {},
      checkpoint: async () => true,
    };
    let leases = 0;
    const lease = async <T>(run: () => Promise<T>): Promise<T> => {
      const n = ++leases;
      order.push(`lease ${n}`);
      try {
        return await run();
      } finally {
        order.push(`release ${n}`);
      }
    };
    return { client: fake.client, statusStore, samples, lease };
  }

  for (const mode of ['persistent', 'poll-only'] as const) {
    it(`a read on a ${mode} account re-reads the folder's server count on the STORE's own session at once`, async () => {
      const order: string[] = [];
      const c = counted(order);
      const t = setup({ client: c.client, statusStore: c.statusStore, lease: c.lease });
      t.listen('folder_counts');
      await t.engine.start('a');
      t.healthOf.set('a', health({ mode, idling: mode === 'persistent' }));
      order.length = 0;

      await t.engine.setFlags([ref(1, '<m1@x>', 7)], ['\\Seen'], 'add');
      // no timer ran: the count was read right after the STORE, inside the same lease, and announced
      expect(order).toEqual(['lease 1', 'store 1', 'status INBOX', 'release 1']);
      expect(c.samples).toEqual([{ folder: 'INBOX', unread: 1 }]);
      expect(t.events).toEqual([{ type: 'folder_counts', accountId: 'a' }]);
      await t.engine.shutdown();
    });

    it(`mark all read on a ${mode} account re-reads the folder's server count on the same session at once`, async () => {
      const order: string[] = [];
      const c = counted(order);
      const t = setup({ client: c.client, statusStore: c.statusStore, lease: c.lease });
      t.listen('folder_counts');
      await t.engine.start('a');
      t.healthOf.set('a', health({ mode, idling: mode === 'persistent' }));
      t.ceilings.set('a/INBOX', { uidCeiling: 2, uidValidity: 7 });
      order.length = 0;

      await t.engine.markAllRead('a', 'INBOX');
      expect(order).toEqual(['lease 1', 'store 1,2', 'status INBOX', 'release 1']);
      expect(c.samples).toEqual([{ folder: 'INBOX', unread: 0 }]);
      expect(t.events).toEqual([{ type: 'folder_counts', accountId: 'a' }]);
      await t.engine.shutdown();
    });
  }

  it('a read refused by the server asks no STATUS on that session, the scheduled refresh stays', async () => {
    const order: string[] = [];
    const c = counted(order);
    const t = setup({ client: c.client, statusStore: c.statusStore, lease: c.lease });
    await t.engine.start('a');
    t.healthOf.set('a', health());
    order.length = 0;
    // another Message-ID at that UID: refused, never stored
    await t.engine.setFlagsReport([ref(1, '<other@x>', 7)], ['\\Seen'], 'add');
    expect(order).toEqual(['lease 1', 'release 1']);
    await t.engine.shutdown();
  });

  it('a bulk read over many folders reads at most 3 counts on its sessions, INBOX first, and announces once', async () => {
    const paths = ['F1', 'F2', 'F3', 'F4', 'INBOX'];
    const fake = fakeClient({
      folders: Object.fromEntries(paths.map((p, i) => [p, [{ uid: i + 1, messageId: `<${p}@x>` }]])),
      uidValidity: Object.fromEntries(paths.map((p) => [p, 7])),
    });
    const asked: string[] = [];
    Object.assign(fake.client, {
      status: async (path: string) => {
        asked.push(path);
        return { path, messages: 1, unseen: 0, uidNext: 10, uidValidity: 7 };
      },
    });
    let rev = 0;
    const statusStore: StatusStore = {
      listSelectable: async () =>
        paths.map((path) => ({
          id: path,
          path,
          cachedTotal: 1,
          cachedUnread: 1,
          attemptedAt: null,
          server: null,
          statusError: null,
          checkpoint: { uidNext: '10', uidValidity: '7', modseq: null, at: new Date() },
        })),
      nextRevision: async () => String(++rev),
      recordSample: async () => true,
      recordError: async () => {},
      checkpoint: async () => true,
    };
    const t = setup({ client: fake.client, statusStore });
    t.listen('folder_counts');
    await t.engine.start('a');
    t.healthOf.set('a', health());
    const refs = paths.map((p, i) => ({ ...ref(i + 1, `<${p}@x>`, 7), folder: p }));
    await t.engine.setFlags(refs, ['\\Seen'], 'add');
    // INBOX is kept although it comes last; F3 and F4 wait for the prompt refresh
    expect(asked).toEqual(['F1', 'F2', 'INBOX']);
    expect(t.events).toEqual([{ type: 'folder_counts', accountId: 'a' }]);
    await t.engine.shutdown();
  });

  it('a queued flag push, replayed once the account is back, reads the count on its own session too', async () => {
    const order: string[] = [];
    const c = counted(order);
    const t = setup({ client: c.client, statusStore: c.statusStore, lease: c.lease });
    t.listen('folder_counts');
    await t.engine.start('a');
    t.healthOf.set('a', health());
    t.store.refOf = async () => ref(1, '<m1@x>', 7);
    const queue = (
      t.engine as unknown as {
        flagQueue: { enqueue(op: object): void; reconcile(): Promise<void>; size: number };
      }
    ).flagQueue;
    queue.enqueue({ accountId: 'a', messageId: 'row1', flag: 'read', value: true });
    order.length = 0;
    await queue.reconcile();
    expect(queue.size).toBe(0);
    expect(order).toEqual(['lease 1', 'store 1', 'status INBOX', 'release 1']);
    expect(c.samples).toEqual([{ folder: 'INBOX', unread: 1 }]);
    expect(t.events).toEqual([{ type: 'folder_counts', accountId: 'a' }]);
    await t.engine.shutdown();
  });
});

describe('ImapMailEngine stuck folder syncs', () => {
  it('reports a folder whose every sync ends incomplete in the health, once, until one completes', async () => {
    let incomplete: Partial<FolderSyncResult> | null = {
      complete: false,
      incompleteReason: 'membership-inconsistent',
    };
    const warnings: string[] = [];
    const logger = { ...silent, warn: (_o: unknown, msg: string) => warnings.push(msg) } as unknown as Logger;
    const t = setup({ logger, syncResult: (folder) => (folder === 'INBOX' && incomplete) || {} });
    t.healthOf.set('a', health());
    await t.engine.start('a');
    await t.tick('a', 'new_mail');
    await t.tick('a', 'new_mail');
    expect(t.engine.health('a').problem).toBeNull();
    await t.tick('a', 'new_mail');
    expect(t.engine.health('a').problem).toBe('INBOX sync incomplete (membership-inconsistent)');
    await t.tick('a', 'new_mail');
    expect(warnings.filter((w) => w.includes('stuck'))).toHaveLength(1);
    // the connection's own verdict comes first
    t.healthOf.set('a', health({ problem: 'IDLE missing' }));
    expect(t.engine.health('a').problem).toBe('IDLE missing');
    t.healthOf.set('a', health());
    incomplete = null;
    await t.tick('a', 'new_mail');
    expect(t.engine.health('a').problem).toBeNull();
    await t.engine.shutdown();
  });

  it('counts other stuck folders without naming them, and ignores aborted syncs', async () => {
    const t = setup({
      syncResult: (folder) =>
        folder === 'Private'
          ? { complete: false, incompleteReason: '1 UID(s) could not be fetched' }
          : folder === 'Sent'
            ? { complete: false, incompleteReason: 'aborted' }
            : {},
    });
    t.healthOf.set('a', health());
    await t.engine.start('a');
    for (let i = 0; i < 3; i++) {
      await t.engine.syncFolder('a', 'Private');
      await t.engine.syncFolder('a', 'Sent');
    }
    expect(t.engine.health('a').problem).toBe('sync incomplete in 1 folder');
    await t.engine.stop('a');
    expect(t.engine.health('a').problem).toBeNull();
    await t.engine.shutdown();
  });
});
