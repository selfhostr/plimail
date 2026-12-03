import { createDb } from '@plimail/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { publicFolderCounts, type StatusSample } from './rules.ts';
import { createStatusStore } from './store.ts';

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

const sample = (o: Partial<StatusSample> = {}): StatusSample => ({
  messages: 12,
  unseen: 3,
  uidNext: '40',
  uidValidity: '7',
  highestModseq: '99',
  ...o,
});

describe.skipIf(!url)('folder status store (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const store = createStatusStore(db);
  let accountId = '';
  let n = 0;

  const addFolder = async (path: string, extra = 'total_count, unread_count', vals = '5, 1') => {
    const r = await pool.query(
      `INSERT INTO folders (account_id, name, path, ${extra}) VALUES ($1, $2, $2, ${vals}) RETURNING id`,
      [accountId, `${path}-${++n}`],
    );
    return r.rows[0].id as string;
  };
  const get = async (id: string) => {
    const all = await store.listSelectable(accountId);
    const f = all.find((x) => x.id === id);
    if (!f) throw new Error('folder missing');
    return f;
  };

  let userId = '';

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('status-test-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 't', 'st@example.org') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  });
  afterAll(async () => {
    await pool.query('DELETE FROM users WHERE id = $1', [userId]); // cascades to accounts, folders, messages
    await db.destroy();
  });

  it('allocates increasing revisions', async () => {
    const a = BigInt(await store.nextRevision());
    const b = BigInt(await store.nextRevision());
    expect(b).toBeGreaterThan(a);
  });

  it('a sample becomes the public server counts and leaves the cached row counts alone', async () => {
    const id = await addFolder('A');
    expect((await get(id)).server).toBeNull();
    expect(await store.recordSample(id, await store.nextRevision(), sample())).toBe(true);
    const f = await get(id);
    expect(f.server).toMatchObject({ total: 12, unread: 3 });
    expect(f.cachedTotal).toBe(5);
    const pub = publicFolderCounts(f, 2, new Date());
    expect(pub).toMatchObject({
      total_count: 12,
      counts_known: true,
      counts_stale: false,
      cached_total_count: 5,
    });
  });

  it('a slower, older sample never overwrites a newer one', async () => {
    const id = await addFolder('B');
    const older = await store.nextRevision();
    const newer = await store.nextRevision();
    expect(await store.recordSample(id, newer, sample({ messages: 20 }))).toBe(true);
    expect(await store.recordSample(id, older, sample({ messages: 1 }))).toBe(false);
    expect((await get(id)).server?.total).toBe(20);
  });

  it('a revision the sequence never issued (rows restored from another database) does not freeze the counts', async () => {
    // A data-only restore copies the rows' revisions but not the sequence: they sit above anything it issues.
    const id = await addFolder(
      'R',
      'server_total_count, server_unread_count, server_counts_at, server_count_revision, status_attempt_revision',
      `2, 1, now() - interval '3 hours', (select last_value + 5000 from folder_status_revision), (select last_value + 5000 from folder_status_revision)`,
    );
    const warn = vi.fn();
    const logged = createStatusStore(db, { warn });
    expect(
      await logged.recordSample(id, await store.nextRevision(), sample({ messages: 0, unseen: 0 })),
    ).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
    const f = await get(id);
    expect(f.server).toMatchObject({ total: 0, unread: 0 });
    expect(Date.now() - (f.server?.at.getTime() ?? 0)).toBeLessThan(60_000);
    expect(publicFolderCounts(f, 2, new Date()).counts_stale).toBe(false);
    // ordering against the revisions it does issue holds again from there
    const older = await store.nextRevision();
    expect(await logged.recordSample(id, await store.nextRevision(), sample({ messages: 3 }))).toBe(true);
    expect(await logged.recordSample(id, older, sample({ messages: 9 }))).toBe(false);
    expect((await get(id)).server?.total).toBe(3);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('a failed STATUS is recorded over a revision the sequence never issued', async () => {
    const id = await addFolder(
      'S',
      'status_attempt_revision, status_attempted_at',
      `(select last_value + 5000 from folder_status_revision), now() - interval '3 hours'`,
    );
    await store.recordError(id, await store.nextRevision(), 'timeout');
    expect((await get(id)).statusError).toBe('timeout');
  });

  it('an error keeps the last good counts, caps the message at 300 chars, and a good sample clears it', async () => {
    const id = await addFolder('C');
    await store.recordSample(id, await store.nextRevision(), sample());
    await store.recordError(id, await store.nextRevision(), 'x'.repeat(500));
    const f = await get(id);
    expect(f.server?.total).toBe(12);
    expect(f.statusError).toHaveLength(300);
    expect(publicFolderCounts(f, 2, new Date()).counts_stale).toBe(true);
    await store.recordSample(id, await store.nextRevision(), sample());
    expect((await get(id)).statusError).toBeNull();
  });

  it('checkpoints only while uid_validity is the observed one', async () => {
    const id = await addFolder('D', 'uid_validity', '7');
    expect(await store.checkpoint(id, sample({ uidValidity: '8' }))).toBe(false);
    expect((await get(id)).checkpoint.at).toBeNull();
    expect(await store.checkpoint(id, sample())).toBe(true);
    const c = (await get(id)).checkpoint;
    expect(c).toMatchObject({ uidNext: '40', uidValidity: '7', modseq: '99' });
    expect(c.at).toBeInstanceOf(Date);
  });

  it('lists only selectable folders', async () => {
    const id = await addFolder('E', 'no_select', 'true');
    expect((await store.listSelectable(accountId)).some((f) => f.id === id)).toBe(false);
  });
});
