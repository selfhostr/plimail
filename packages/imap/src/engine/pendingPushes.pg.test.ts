import { applyCoreMigrations, createDb } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeClient } from '../actions/fakeClient.ts';
import type { ConnHealth } from '../conn/types.ts';
import type { StatusStore } from '../status/index.ts';
import type { FolderSyncResult } from '../sync/index.ts';
import { type ConnLike, ImapMailEngine } from './engine.ts';
import { createPendingPushStore } from './pendingStore.ts';
import { createEngineStore } from './store.ts';

// A flag change and a mark all read the server did not take, then a restart: a new engine on the same
// database replays them once the account is connected, holding their rows read meanwhile.
const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const KEY = '0'.repeat(64);
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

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
  uidValidity: 7,
  uidNext: 10,
  highestModSeq: null,
});

type Queues = {
  flagQueue: { size: number; reconcile(): Promise<void> };
  markQueue: { size: number; reconcile(): Promise<void> };
};

describe.skipIf(!url)('pending flag pushes across a restart (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let otherAccountId = '';

  /** An engine over the real database and its pending table, a scripted client, and a sync that does nothing. */
  function engineOver(client: ImapFlow) {
    const real = createEngineStore(db, KEY, silent);
    const store = {
      ...real,
      account: async (id: string) => ({
        userId: 'u',
        creds: { host: 'imap.lab.test', port: 143, secure: false, user: id },
      }),
    };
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
      pending: createPendingPushStore(db),
      statusStore: { scheduleCountRefresh() {} } as unknown as StatusStore,
      prefetchBodies: false,
      sync: {
        syncFolder: async (_deps, _accountId, folder) => result(folder),
        syncFolderList: async () => ({ folders: [], pruned: [], roles: {} as never, changed: false }),
      },
      connect: (o) => {
        credentials = o.credentials as never;
        return conn;
      },
    });
    return { engine, queues: engine as unknown as Queues };
  }

  const pending = async (account: string) =>
    (
      await pool.query(
        `SELECT folder, uid, uid_validity, message_id, add_flags, remove_flags, uid_ceiling, attempts
           FROM pending_flag_pushes WHERE account_id = $1 ORDER BY id`,
        [account],
      )
    ).rows;

  const rowState = async (uid: number) =>
    (
      await pool.query(
        `SELECT is_read, EXTRACT(EPOCH FROM now() - read_changed_at) * 1000 AS age
           FROM messages WHERE account_id = $1 AND folder = 'INBOX' AND uid = $2`,
        [accountId, uid],
      )
    ).rows[0];

  beforeAll(async () => {
    await applyCoreMigrations(db);
    // twice: every statement is idempotent, as a restart runs them again
    await applyCoreMigrations(db);
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('pending-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const account = async () =>
      (
        await pool.query(
          `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'p', 'me@t.test') RETURNING id`,
          [u.rows[0].id],
        )
      ).rows[0].id as string;
    accountId = await account();
    otherAccountId = await account();
    for (const id of [accountId, otherAccountId]) {
      await pool.query(
        `INSERT INTO folders (account_id, path, name, uid_validity) VALUES ($1, 'INBOX', 'INBOX', 7)`,
        [id],
      );
      // what the API did before calling the engine: the rows read, stamped now
      await pool.query(
        `INSERT INTO messages (account_id, folder, uid, message_id, date, is_read, read_changed_at)
         VALUES ($1, 'INBOX', 1, '<a@t>', now(), true, now()),
                ($1, 'INBOX', 2, '<b@t>', now(), true, now()),
                ($1, 'INBOX', 3, '<c@t>', now(), true, now())`,
        [id],
      );
    }
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('replays a flag change and a mark all read the server never confirmed', async () => {
    const down = fakeClient({
      folders: { INBOX: [{ uid: 1, messageId: '<a@t>' }] },
      arrivals: { INBOX: [{ uid: 2 }, { uid: 3 }] },
      uidValidity: { INBOX: 7 },
    });
    Object.assign(down.client, {
      messageFlagsAdd: async () => {
        throw new Error('connection lost');
      },
    });
    const first = engineOver(down.client);
    await first.engine.start(accountId);
    await expect(
      first.engine.setFlags(
        [{ accountId, folder: 'INBOX', uid: 1, uidValidity: 7, messageId: '<a@t>' }],
        ['\\Seen'],
        'add',
      ),
    ).rejects.toThrow();
    await expect(
      first.engine.markAllRead(accountId, 'INBOX', { retryDelaysMs: [], chunkRetryDelayMs: 0 }),
    ).rejects.toThrow();
    await first.queues.flagQueue.reconcile();
    // the process goes away: nothing confirmed, the intent is in the database
    await first.engine.shutdown();
    expect(await pending(accountId)).toEqual([
      {
        folder: 'INBOX',
        uid: '1',
        uid_validity: '7',
        message_id: '<a@t>',
        add_flags: ['\\Seen'],
        remove_flags: [],
        uid_ceiling: null,
        attempts: 1,
      },
      {
        folder: 'INBOX',
        uid: null,
        uid_validity: '7',
        message_id: null,
        add_flags: ['\\Seen'],
        remove_flags: [],
        uid_ceiling: '3',
        attempts: 0,
      },
    ]);

    // the restart came ten minutes later: the click and the rows' last hold are that old now
    await pool.query(
      `UPDATE messages SET read_changed_at = read_changed_at - interval '10 minutes' WHERE account_id = $1`,
      [accountId],
    );
    await pool.query(
      `UPDATE pending_flag_pushes SET created_at = created_at - interval '10 minutes' WHERE account_id = $1`,
      [accountId],
    );
    // another account's pending change is not this account's to replay
    await pool.query(
      `INSERT INTO pending_flag_pushes (account_id, folder, uid, uid_validity, message_id, add_flags)
       VALUES ($1, 'INBOX', 2, 7, '<b@t>', '{\\\\Flagged}')`,
      [otherAccountId],
    );

    const up = fakeClient({
      folders: { INBOX: [{ uid: 1, messageId: '<a@t>' }] },
      arrivals: { INBOX: [{ uid: 2 }, { uid: 3 }] },
      uidValidity: { INBOX: 7 },
    });
    const second = engineOver(up.client);
    await second.engine.start(accountId);
    // held again before any sync could take the server's flags
    for (const uid of [1, 2, 3]) {
      const r = await rowState(uid);
      expect(r.is_read).toBe(true);
      expect(Number(r.age)).toBeLessThan(30_000);
    }
    expect(second.queues.flagQueue.size).toBe(1);
    expect(second.queues.markQueue.size).toBe(1);

    await second.queues.flagQueue.reconcile();
    await second.queues.markQueue.reconcile();
    const adds = up.calls.filter((c) => c.name === 'flagsAdd').map((c) => c.args.slice(0, 2));
    expect(adds).toEqual([
      ['1', ['\\Seen']],
      ['2,3', ['\\Seen']],
    ]);
    expect(second.queues.flagQueue.size).toBe(0);
    expect(second.queues.markQueue.size).toBe(0);
    await second.engine.shutdown();
    expect(await pending(accountId)).toEqual([]);
    expect(await pending(otherAccountId)).toHaveLength(1);
  });

  it('gives up a pending change whose UID now names another message, without touching the server', async () => {
    await pool.query(
      `INSERT INTO pending_flag_pushes (account_id, folder, uid, uid_validity, message_id, add_flags)
       VALUES ($1, 'INBOX', 3, 7, '<not-c@t>', '{\\\\Seen}'),
              ($1, 'INBOX', 2, 6, '<b@t>', '{\\\\Seen}')`,
      [accountId],
    );
    const { client, calls } = fakeClient({
      folders: {
        INBOX: [
          { uid: 2, messageId: '<b@t>' },
          { uid: 3, messageId: '<c@t>' },
        ],
      },
      uidValidity: { INBOX: 7 },
    });
    const t = engineOver(client);
    await t.engine.start(accountId);
    expect(t.queues.flagQueue.size).toBe(0);
    await t.queues.flagQueue.reconcile();
    await t.engine.shutdown();
    expect(calls.filter((c) => c.name === 'flagsAdd')).toEqual([]);
    expect(await pending(accountId)).toEqual([]);
  });
});
