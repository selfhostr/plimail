import { createDb } from '@plimail/core';
import { connect, labUser, OtherClient } from '@plimail/lab';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createStatusStore,
  type FolderSyncOptions,
  MEMBERSHIP_CHECK_INTERVAL_MS,
  publicFolderCounts,
  StatusScheduler,
  type SyncDeps,
  syncFolder,
  syncFolderList,
  type WithClient,
} from '../src/index.ts';

// Equal counts hid missing mail in the old backend: a UID leaves the cache while another one takes its
// place, so total, unread, UIDNEXT and HIGHESTMODSEQ all still agree with STATUS. Only the periodic
// membership re-check can see it. u3, in a folder of its own.
const lease = labUser('membership');
const USER = lease.user;
afterAll(() => lease.dispose());
const FOLDER = 'MembershipDrift';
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

const withClient: WithClient = async (_account, fn) => {
  const client = await connect({ user: USER });
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => {});
  }
};

const fast: FolderSyncOptions = {
  backfill: { batchSize: 100, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 },
};

const mail = (n: number) =>
  `Message-ID: <drift-${n}.${Date.now()}@lab.test>\r\nFrom: Other <other@lab.test>\r\nTo: u3@lab.test\r\nSubject: drift ${n}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;

describe.skipIf(!url)('membership re-check on Dovecot', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const deps: SyncDeps = { db, withClient, log: silent, emit: () => {} };
  let accountId = '';
  let other: OtherClient;

  async function serverUids(): Promise<number[]> {
    const c = await connect({ user: USER });
    try {
      const lock = await c.getMailboxLock(FOLDER);
      try {
        const all = await c.search({ all: true }, { uid: true });
        if (!Array.isArray(all)) throw new Error('search');
        return all.sort((a, b) => a - b);
      } finally {
        lock.release();
      }
    } finally {
      await c.logout().catch(() => {});
    }
  }

  async function cachedUids(): Promise<number[]> {
    const rows = await db
      .selectFrom('messages')
      .select('uid')
      .where('account_id', '=', accountId)
      .where('folder', '=', FOLDER)
      .execute();
    return rows.map((r) => Number(r.uid)).sort((a, b) => a - b);
  }

  /** One status cycle over the real store; resolves once every sync it asked for has finished. */
  async function statusCycle(requested: string[]): Promise<void> {
    const syncs: Promise<unknown>[] = [];
    const scheduler = new StatusScheduler({
      store: createStatusStore(db),
      withClient,
      log: silent,
      accounts: async () => [accountId],
      emit: () => {},
      // Only the folder under test is synced: the others (the 10 000 message one) would only slow it down.
      requestSync: (account, folder) => {
        requested.push(folder);
        if (folder !== FOLDER) return false;
        syncs.push(syncFolder(deps, account, folder, fast));
        return true;
      },
    });
    await scheduler.tick();
    await scheduler.stop();
    await Promise.all(syncs);
  }

  async function attemptedAt(): Promise<number> {
    const f = await db
      .selectFrom('folders')
      .select('status_attempted_at')
      .where('account_id', '=', accountId)
      .where('path', '=', FOLDER)
      .executeTakeFirstOrThrow();
    return f.status_attempted_at?.getTime() ?? 0;
  }

  /**
   * Cycles until the rotation has sent STATUS for FOLDER (a cycle covers INBOX and 5 others), so an
   * absent sync request means the check saw nothing rather than never looked. Returns the folders queued.
   */
  async function statusRound(): Promise<string[]> {
    const before = await attemptedAt();
    const requested: string[] = [];
    for (let i = 0; i < 20; i++) {
      await statusCycle(requested);
      if ((await attemptedAt()) > before) return requested;
    }
    throw new Error(`STATUS never reached ${FOLDER}`);
  }

  async function folderState() {
    const store = createStatusStore(db);
    const folders = await store.listSelectable(accountId);
    const f = folders.find((x) => x.path === FOLDER);
    if (!f) throw new Error('folder row missing');
    return publicFolderCounts(f, folders.length, new Date());
  }

  beforeAll(async () => {
    const probe = await connect({ user: USER });
    try {
      if ((await probe.list()).some((m) => m.path === FOLDER)) await probe.mailboxDelete(FOLDER);
      await probe.mailboxCreate(FOLDER);
    } finally {
      await probe.logout().catch(() => {});
    }
    other = await OtherClient.open({ user: USER });
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('membership-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'u3', 'u3@lab.test') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  });

  afterAll(async () => {
    await other?.close();
    const probe = await connect({ user: USER }).catch(() => null);
    await probe?.mailboxDelete(FOLDER).catch(() => {});
    await probe?.logout().catch(() => {});
    await pool.end();
  });

  it('a UID swapped out of the cache is invisible to the counts, then found and repaired by the 15 minute re-check', async () => {
    // Five arrivals, the second expunged: UID 2 is below UIDNEXT and gone from the server.
    const uids: number[] = [];
    for (let n = 1; n <= 5; n++) uids.push(await other.add(FOLDER, mail(n), ['\\Seen']));
    const [, gone, , , last] = uids as [number, number, number, number, number];
    await other.expunge(FOLDER, gone);

    await syncFolderList(deps, accountId);
    expect((await syncFolder(deps, accountId, FOLDER, fast)).complete).toBe(true);
    const server = await serverUids();
    expect(await cachedUids()).toEqual(server);

    // First STATUS: the counts come from the server, and a fresh checkpoint needs no sync.
    expect(await statusRound()).not.toContain(FOLDER);
    expect(await folderState()).toMatchObject({ total_count: 4, counts_known: true, counts_stale: false });

    // The drift: the newest message leaves the cache and the expunged UID takes its place.
    await db
      .updateTable('messages')
      .set({ uid: String(gone) })
      .where('account_id', '=', accountId)
      .where('folder', '=', FOLDER)
      .where('uid', '=', String(last))
      .execute();
    const drifted = await cachedUids();
    expect(drifted).not.toEqual(server);
    expect(drifted).toHaveLength(server.length);

    // Counts, UIDNEXT and modseq all agree: a cycle inside the 15 minutes sees nothing.
    expect(await statusRound()).not.toContain(FOLDER);
    expect(await cachedUids()).toEqual(drifted);
    expect(await folderState()).toMatchObject({ total_count: 4, cached_total_count: 4 });

    // Fifteen minutes later the membership check is due: the cycle queues the folder and the sync repairs it.
    await db
      .updateTable('folders')
      .set({ status_synced_at: new Date(Date.now() - MEMBERSHIP_CHECK_INTERVAL_MS - 1000) })
      .where('account_id', '=', accountId)
      .where('path', '=', FOLDER)
      .execute();
    expect(await statusRound()).toContain(FOLDER);
    expect(await cachedUids()).toEqual(server);
    expect(await cachedUids()).toContain(last);
    expect(await cachedUids()).not.toContain(gone);

    // The repair wrote a fresh checkpoint: the next cycle is quiet again.
    expect(await statusRound()).not.toContain(FOLDER);
  });
});
