import type { EngineEvent, MessageRef } from '@plimail/contract';
import { type Database, EventBus, type Logger } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { describe, expect, it } from 'vitest';
import { fakeClient } from '../actions/fakeClient.ts';
import type { BodyRef, BodyService } from '../body/index.ts';
import { BodyUidValidityError } from '../body/index.ts';
import type { InboxReader } from '../conn/staleness.ts';
import type { ConnEvent, ConnHealth, CredentialsProvider, TickHandler } from '../conn/types.ts';
import { type WsEvent, ws } from '../events/index.ts';
import { ReadOnlyError } from '../readonly.ts';
import type { StatusStore } from '../status/index.ts';
import type { FolderState } from '../status/rules.ts';
import type { FolderSyncOptions, FolderSyncResult, SyncDeps } from '../sync/index.ts';
import { type ConnLike, ImapMailEngine, type SyncOps } from './engine.ts';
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
    bodies?: BodyService;
    inboxReader?: InboxReader;
    statusStore?: StatusStore;
    prefetchBodies?: boolean;
  } = {},
) {
  const log: string[] = [];
  const errors = new Map<string, { error: string; code: string } | null>();
  const rows = new Map<string, MessageAt>();
  const markers: string[] = [];
  const ceilings = new Map<string, { uidCeiling: number; uidValidity: number | null }>();
  const unread = new Map<string, number[]>();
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
    folderCeiling: async (accountId, folder) => {
      log.push(`ceiling ${accountId}/${folder}`);
      return ceilings.get(`${accountId}/${folder}`) ?? { uidCeiling: 0, uidValidity: null };
    },
    unreadUids: async (accountId, folder, upTo) => {
      log.push(`unread ${accountId}/${folder} <= ${upTo}`);
      return (unread.get(`${accountId}/${folder}`) ?? []).filter((uid) => uid <= upTo);
    },
  };
  const listeners = new Set<(e: ConnEvent) => void>();
  const healthOf = new Map<string, ConnHealth>();
  const probeOf = new Map<string, { connection: object | null; syncRunningMs: number | null }>();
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
    withFreshLogin: (async (id: string, fn: (c: ImapFlow) => Promise<unknown>) => {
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
  };
  const syncs: string[] = [];
  const sync: SyncOps = {
    syncFolder: async (deps, accountId, folder, options) => {
      syncs.push(`${accountId}:${folder}`);
      await opts.onSync?.(deps, accountId, folder, options);
      return result(folder);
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
  const statusStore = opts.statusStore ?? ({} as StatusStore);
  const bus = new EventBus();
  const engine = new ImapMailEngine({
    db: {} as Database,
    log: silent,
    store,
    bus,
    sync,
    statusStore,
    readOnly: opts.readOnly ?? false,
    prefetchBodies: opts.prefetchBodies ?? false,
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

describe('ImapMailEngine hardening', () => {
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
      headers: 'Subject: x\r\nDisposition-Notification-To: a@x\r\n\r\n',
      flags: ['$MDNSent', '\\Seen'],
    });
    expect(await t.engine.fetchHeaders(ref(1, '<a@x>', 7))).toContain('Subject: x');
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

    it('refuses a folder renumbered since the ceiling was taken, without retrying', async () => {
      const order: string[] = [];
      const { client, stored } = inbox(order, [3], 8);
      const t = setup({ client });
      t.ceilings.set('a/INBOX', { uidCeiling: 10, uidValidity: 7 });
      await expect(t.engine.markAllRead('a', 'INBOX')).rejects.toMatchObject({
        name: 'MessageMismatchError',
        code: 'uidvalidity_changed',
      });
      expect(order).toEqual(['lock']);
      expect(stored).toEqual([]);
      await t.engine.shutdown();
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
    t.healthOf.set('a', health());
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
    t.healthOf.set('a', health());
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
