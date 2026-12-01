// The engine pieces wired the way the MailEngine wires them: the connection manager owns connections
// and ticks, a tick syncs the folder list (on connect), INBOX and the folders the status scheduler
// queued; a flag or expunge push on INBOX syncs INBOX. Replace with createMailEngine once it is on main.
import type { Database, Logger } from '@plimail/core';
import {
  type ConnEvent,
  ConnectionManager,
  countRefreshTarget,
  createStatusStore,
  type ImapCredentials,
  StatusScheduler,
  type SyncDeps,
  syncFolder,
  syncFolderList,
  type TickHandler,
  type WsEvent,
} from '@plimail/imap';

export type HarnessStats = {
  ticks: number;
  folderSyncs: number;
  folderSyncsIncomplete: number;
  folderSyncErrors: number;
  inserted: number;
  deleted: number;
  flagsChanged: number;
  syncRequests: number;
  conn: Record<string, number>;
  ws: Record<string, number>;
};

export type Harness = {
  conn: ConnectionManager;
  stats: HarnessStats;
  /** Every connection event, for the summary. */
  events: ConnEvent[];
  start(): Promise<void>;
  stop(): Promise<void>;
};

export function createHarness(opts: {
  db: Database;
  log: Logger;
  accounts: Map<string, ImapCredentials>;
  maxPersistentPerHost: number;
}): Harness {
  const { db, log, accounts } = opts;
  const stats: HarnessStats = {
    ticks: 0,
    folderSyncs: 0,
    folderSyncsIncomplete: 0,
    folderSyncErrors: 0,
    inserted: 0,
    deleted: 0,
    flagsChanged: 0,
    syncRequests: 0,
    conn: {},
    ws: {},
  };
  const events: ConnEvent[] = [];
  const pending = new Map<string, Set<string>>();
  const drains = new Map<string, Promise<void>>();
  let scheduler: StatusScheduler | null = null;

  const emit = (accountId: string, e: WsEvent) => {
    stats.ws[e.type] = (stats.ws[e.type] ?? 0) + 1;
    const target = countRefreshTarget(e);
    if (target) scheduler?.scheduleCountRefresh(accountId, target.folder ? [target.folder] : []);
  };

  const runFolder = async (deps: SyncDeps, accountId: string, folder: string) => {
    try {
      const r = await syncFolder(deps, accountId, folder);
      stats.folderSyncs++;
      if (!r.complete) stats.folderSyncsIncomplete++;
      stats.inserted += r.inserted;
      stats.deleted += r.deleted;
      stats.flagsChanged += r.flagsChanged;
    } catch (err) {
      stats.folderSyncErrors++;
      throw err;
    }
  };

  const drain = (accountId: string, deps: SyncDeps): Promise<void> => {
    const running = drains.get(accountId);
    if (running) return running;
    const run = (async () => {
      for (;;) {
        const queue = pending.get(accountId);
        const [folder] = queue ?? [];
        if (!queue || folder === undefined) return;
        queue.delete(folder);
        try {
          await runFolder(deps, accountId, folder);
        } catch (err) {
          log.warn({ err, accountId, folder }, 'requested folder sync failed');
        }
      }
    })().finally(() => drains.delete(accountId));
    drains.set(accountId, run);
    return run;
  };

  const tick: TickHandler = async ({ accountId, client, reason, mode }) => {
    stats.ticks++;
    // poll-only: everything on the one fresh login the manager opened for this tick
    const deps: SyncDeps =
      mode === 'poll-only' ? { ...baseDeps, withClient: async (_id, fn) => fn(client) } : baseDeps;
    if (reason === 'initial' || mode === 'poll-only') await syncFolderList(deps, accountId);
    await runFolder(deps, accountId, 'INBOX');
    await drain(accountId, deps);
  };

  const conn = new ConnectionManager({
    credentials: async (id) => accounts.get(id) ?? null,
    tick,
    policy: { allowInsecureTls: true, allowPrivateHosts: true },
    maxPersistentPerHost: opts.maxPersistentPerHost,
    logger: log,
  });
  const baseDeps: SyncDeps = { db, withClient: conn.withClient, log, emit };

  conn.on((e) => {
    events.push(e);
    const key = e.type === 'warning' ? `warning:${e.kind}` : e.type;
    stats.conn[key] = (stats.conn[key] ?? 0) + 1;
    if (e.type === 'flags_changed' || e.type === 'expunged') {
      runFolder(baseDeps, e.accountId, 'INBOX').catch((err) =>
        log.warn({ err, accountId: e.accountId }, 'INBOX sync after a push failed'),
      );
    }
  });

  scheduler = new StatusScheduler({
    store: createStatusStore(db),
    withClient: conn.withClient,
    log,
    accounts: async () => [...accounts.keys()],
    emit,
    requestSync: (accountId, folder) => {
      stats.syncRequests++;
      let queue = pending.get(accountId);
      if (!queue) {
        queue = new Set();
        pending.set(accountId, queue);
      }
      queue.add(folder);
      // poll-only accounts drain on their next tick, inside their connection budget
      if (conn.health(accountId).mode === 'persistent') void drain(accountId, baseDeps);
      return true;
    },
  });

  return {
    conn,
    stats,
    events,
    async start() {
      await conn.startAll([...accounts.keys()]);
      scheduler?.start();
    },
    async stop() {
      await scheduler?.stop();
      await conn.shutdown();
      await Promise.allSettled([...drains.values()]);
    },
  };
}
