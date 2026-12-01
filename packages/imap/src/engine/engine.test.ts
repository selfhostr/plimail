import type { EngineEvent, MessageRef } from '@plimail/contract';
import { type Database, EventBus, type Logger } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { describe, expect, it, vi } from 'vitest';
import { fakeClient } from '../actions/fakeClient.ts';
import type { ConnEvent, ConnHealth, CredentialsProvider, TickHandler } from '../conn/types.ts';
import type { WsEvent } from '../events/index.ts';
import { ReadOnlyError } from '../readonly.ts';
import type { StatusStore } from '../status/index.ts';
import type { FolderSyncResult, SyncDeps } from '../sync/index.ts';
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
  mode: 'persistent',
  connected: true,
  idling: true,
  idleExpected: true,
  idleMissStreak: 0,
  lastSyncAt: null,
  lastError: null,
  lastErrorCode: null,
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
    onSync?: (deps: SyncDeps, accountId: string, folder: string) => Promise<void> | void;
    snippets?: ImapMailEngineDeps['snippets'];
    syncResult?: Partial<FolderSyncResult>;
  } = {},
) {
  const log: string[] = [];
  const errors = new Map<string, { error: string; code: string } | null>();
  const rows = new Map<string, MessageAt>();
  const markers: string[] = [];
  const store: EngineStore = {
    account: async (id) =>
      id === 'gone'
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
  };
  const listeners = new Set<(e: ConnEvent) => void>();
  const healthOf = new Map<string, ConnHealth>();
  let credentials: CredentialsProvider = async () => null;
  let tick: TickHandler = async () => {};
  const client = opts.client ?? fakeClient({ folders: {} }).client;
  const conn: ConnLike & { emit(e: ConnEvent): void; calls: string[] } = {
    calls: [],
    emit: (e) => {
      for (const fn of listeners) fn(e);
    },
    async start(id) {
      this.calls.push(`start ${id}`);
      return (await credentials(id)) !== null;
    },
    async stop(id) {
      this.calls.push(`stop ${id}`);
    },
    async shutdown() {},
    withClient: (async (_id: string, fn: (c: ImapFlow) => Promise<unknown>) =>
      fn(client)) as ConnLike['withClient'],
    withFreshLogin: (async (_id: string, fn: (c: ImapFlow) => Promise<unknown>) =>
      fn(client)) as ConnLike['withFreshLogin'],
    health: (id) => healthOf.get(id) ?? health({ mode: 'stopped', connected: false, idling: false }),
    on: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    forgetAccountError(id) {
      this.calls.push(`forget ${id}`);
      this.emit({ type: 'account_connected', accountId: id });
    },
  };
  const syncs: string[] = [];
  const sync: SyncOps = {
    syncFolder: async (deps, accountId, folder) => {
      syncs.push(`${accountId}:${folder}`);
      await opts.onSync?.(deps, accountId, folder);
      return { ...result(folder), ...opts.syncResult };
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
        roles: {} as never,
      };
    },
  };
  const statusStore = {} as StatusStore;
  const bus = new EventBus();
  const engine = new ImapMailEngine({
    db: {} as Database,
    log: silent,
    store,
    bus,
    sync,
    statusStore,
    readOnly: opts.readOnly ?? false,
    prefetchBodies: false,
    ...(opts.snippets ? { snippets: opts.snippets } : {}),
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
    store,
    errors,
    rows,
    markers,
    log,
    syncs,
    bus,
    events,
    healthOf,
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
    expect(t.syncs).toEqual(['a:LIST', 'a:INBOX', 'a:Archive', 'a:Sent']);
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
    const backfill = setup({ snippets, syncResult: { mode: 'initial', inserted: 5 } });
    await backfill.engine.start('a');
    await backfill.tick('a', 'initial');
    await flush();
    expect(calls).toEqual(['a']);
    await backfill.engine.shutdown();

    calls.length = 0;
    const incremental = setup({ snippets, syncResult: { mode: 'incremental', inserted: 5 } });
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
      syncResult: { mode: 'initial', inserted: 1 },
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
