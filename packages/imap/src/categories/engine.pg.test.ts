import type { MessageRef } from '@plimail/contract';
import { createDb } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeClient } from '../actions/fakeClient.ts';
import type { ConnHealth } from '../conn/types.ts';
import { type ConnLike, ImapMailEngine } from '../engine/engine.ts';
import type { EngineStore } from '../engine/store.ts';
import type { StatusStore } from '../status/index.ts';
import type { FolderSyncResult, SyncDeps } from '../sync/index.ts';

const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

const DATE = '2026-12-01T10:00:00Z';

const result = (folder: string): FolderSyncResult => ({
  folder,
  complete: true,
  incompleteReason: null,
  mode: 'incremental',
  resetReason: null,
  inserted: 0,
  insertedIds: [],
  deleted: 0,
  flagsChanged: 0,
  omitted: 0,
  membershipVerified: false,
  uidValidity: 1,
  uidNext: 1,
  highestModSeq: null,
});

const health: ConnHealth = {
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
};

/** An engine over the real database, a scripted IMAP client, and a sync that only records what it was handed. */
function engineOver(db: ReturnType<typeof createDb>['db'], client: ImapFlow) {
  const synced: Array<{ folder: string; deps: SyncDeps }> = [];
  const store = {
    account: async (id: string) => ({
      userId: 'u',
      creds: { host: 'imap.lab.test', port: 143, secure: false, user: id },
    }),
    setAccountError: async () => {},
    clearAccountError: async () => {},
    messageAt: async () => null,
    refOf: async () => null,
    setFlagMarker: async () => {},
  } as unknown as EngineStore;
  let credentials: (id: string) => Promise<unknown> = async () => null;
  const conn = {
    start: async (id: string) => (await credentials(id)) !== null,
    stop: async () => {},
    shutdown: async () => {},
    withClient: (async (_id: string, fn: (c: ImapFlow) => Promise<unknown>) =>
      fn(client)) as ConnLike['withClient'],
    withFreshLogin: (async (_id: string, fn: (c: ImapFlow) => Promise<unknown>) =>
      fn(client)) as ConnLike['withFreshLogin'],
    probeState: () => ({ connection: null, syncRunningMs: null }),
    recycleStale: () => false,
    health: () => health,
    on: () => () => {},
    forgetAccountError: () => {},
  } as unknown as ConnLike;
  const engine = new ImapMailEngine({
    db,
    log: silent,
    store,
    statusStore: {} as StatusStore,
    prefetchBodies: false,
    sync: {
      syncFolder: async (deps, _accountId, folder) => {
        synced.push({ folder, deps });
        return result(folder);
      },
      syncFolderList: async () => ({ folders: [], pruned: [], roles: {} as never, changed: false }),
    },
    connect: (o) => {
      credentials = o.credentials as never;
      return conn;
    },
  });
  return { engine, synced };
}

describe.skipIf(!url)('ImapMailEngine categories (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let userId = '';
  let accountId = '';

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('cat-engine-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'c', 'me@t.test') RETURNING id`,
      [userId],
    );
    accountId = a.rows[0].id;
  });
  afterAll(async () => {
    await db.destroy();
  });

  it('keeps the state of a message moved without a known new UID for the destination sync it starts', async () => {
    await pool.query(
      `INSERT INTO messages (account_id, folder, uid, message_id, date, category) VALUES ($1, 'INBOX', 4, '<mv@t>', $2, 'social')`,
      [accountId, DATE],
    );
    const { client } = fakeClient({
      capabilities: ['MOVE'],
      folders: { INBOX: [{ uid: 4, messageId: '<mv@t>', date: DATE }] },
    });
    const { engine, synced } = engineOver(db, client);
    await engine.start(accountId);
    const ref: MessageRef = { accountId, folder: 'INBOX', uid: 4, messageId: '<mv@t>' };
    const res = await engine.move([ref], 'Archive');
    expect(res.moved).toEqual([{ from: ref, newUid: null }]);
    const sync = synced.find((s) => s.folder === 'Archive');
    expect(sync).toBeDefined();
    expect(sync?.deps.categories?.take(accountId, 'Archive', '<mv@t>', new Date(DATE))).toMatchObject({
      category: 'social',
    });
    await engine.shutdown();
  });

  it('hands the sync a classifier that follows the account switch once invalidated', async () => {
    const { engine } = engineOver(db, fakeClient({ folders: {} }).client);
    const deps = (engine as unknown as { deps: SyncDeps }).deps;
    expect(await deps.categories?.classifier(accountId)).toBeNull();
    await pool.query('UPDATE email_accounts SET categorization_enabled = true WHERE id = $1', [accountId]);
    engine.invalidateCategories(userId);
    const classify = await deps.categories?.classifier(accountId);
    expect(classify?.({ fromEmail: 'x@dhl.com' })).toBe('automated');
    await pool.query('UPDATE email_accounts SET categorization_enabled = false WHERE id = $1', [accountId]);
    engine.invalidateCategories(userId);
    await engine.shutdown();
  });

  it('sets categories in bulk and recategorizes through the engine', async () => {
    const { engine } = engineOver(db, fakeClient({ folders: {} }).client);
    const r = await pool.query(
      `INSERT INTO messages (account_id, folder, uid, is_bulk) VALUES ($1, 'INBOX', 20, true), ($1, 'INBOX', 21, true)
       RETURNING id`,
      [accountId],
    );
    const [a, b] = r.rows.map((x) => x.id as string);
    expect(await engine.setCategory(userId, [a as string], 'automated')).toEqual([a]);
    await pool.query('UPDATE email_accounts SET categorization_enabled = true WHERE id = $1', [accountId]);
    expect(await engine.recategorize(accountId)).toBeGreaterThanOrEqual(1);
    const cats = await pool.query('SELECT id, category FROM messages WHERE id = ANY($1)', [[a, b]]);
    expect(Object.fromEntries(cats.rows.map((x) => [x.id, x.category]))).toEqual({
      [a as string]: 'automated',
      [b as string]: 'newsletter',
    });
    await engine.shutdown();
  });
});
