import { createDb } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WsEvent } from '../../events/index.ts';
import type { NewMessagesEvent } from './calendarParts.ts';
import { FakeImap, type Msg } from './fakeImap.testkit.ts';
import { applyPushedFlags, syncFolder } from './folderSync.ts';
import { RecentlyGone } from './gone.ts';
import { recordCheckpoint } from './store.ts';
import type { FlagResyncStore, FolderSyncOptions, SyncDeps } from './types.ts';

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

describe.skipIf(!url)('syncFolder against a scripted server (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let box: FakeImap;
  let events: WsEvent[];
  let deps: SyncDeps;
  const opts = (o: Partial<FolderSyncOptions> = {}): FolderSyncOptions => ({
    backfill: { batchSize: 100, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 },
    ...o,
  });

  const rows = async (folder = 'INBOX') =>
    (
      await db
        .selectFrom('messages')
        .select(['uid', 'subject', 'is_read', 'is_starred'])
        .where('account_id', '=', accountId)
        .where('folder', '=', folder)
        .orderBy('uid')
        .execute()
    ).map((r) => ({ ...r, uid: Number(r.uid) }));
  const folderRow = (path = 'INBOX') =>
    db
      .selectFrom('folders')
      .selectAll()
      .where('account_id', '=', accountId)
      .where('path', '=', path)
      .executeTakeFirstOrThrow();
  const strikes = async () =>
    (
      await db
        .selectFrom('unfetchable_uids')
        .select(['uid', 'attempts'])
        .where('account_id', '=', accountId)
        .execute()
    ).map((r) => [Number(r.uid), r.attempts]);

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('sync-exec-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 't', 't@e.test') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM messages WHERE account_id = $1', [accountId]);
    await pool.query('DELETE FROM folders WHERE account_id = $1', [accountId]);
    await pool.query('DELETE FROM unfetchable_uids WHERE account_id = $1', [accountId]);
    box = new FakeImap();
    events = [];
    deps = {
      db,
      log: silent,
      emit: (_a, e) => events.push(e),
      withClient: async (_a, fn) => fn(box.client()),
      sleep: async () => {},
    };
  });
  afterAll(async () => {
    await pool.end();
  });

  it('applies a flag push by UID, and reads back one that names only its sequence number', async () => {
    for (let i = 1; i <= 4; i++) box.add(`m${i}`);
    await syncFolder(deps, accountId, 'INBOX', opts());
    box.msgs.delete(1);
    (box.msgs.get(2) as Msg).flags = ['\\Flagged'];
    (box.msgs.get(4) as Msg).flags = ['\\Seen', '$Work'];
    events = [];
    // after the expunge of UID 1, sequence number 3 is UID 4
    const done = await applyPushedFlags(deps, accountId, {
      path: 'INBOX',
      uidValidity: box.uidValidity,
      changes: [
        { seq: 1, uid: 2, flags: ['\\Flagged', '\\Recent'] },
        { seq: 3, flags: [] },
        { seq: 99, flags: ['\\Seen'] },
      ],
    });
    expect(done).toEqual({ updates: 2, flagsChanged: 2 });
    expect((await rows()).filter((r) => r.uid === 2 || r.uid === 4)).toMatchObject([
      { uid: 2, is_starred: true, is_read: false },
      { uid: 4, is_starred: false, is_read: true },
    ]);
    const flags = await db
      .selectFrom('messages')
      .select('flags')
      .where('account_id', '=', accountId)
      .where('uid', '=', '4')
      .executeTakeFirstOrThrow();
    expect(typeof flags.flags === 'string' ? JSON.parse(flags.flags) : flags.flags).toEqual([
      '\\Seen',
      '$Work',
    ]);
    expect(events.map((e) => e.type)).toEqual(['flags_synced']);
  });

  it('refuses a flag push of another epoch, so the caller syncs instead', async () => {
    box.add('m1');
    await syncFolder(deps, accountId, 'INBOX', opts());
    const push = {
      path: 'INBOX',
      uidValidity: box.uidValidity + 1,
      changes: [{ seq: 1, uid: 1, flags: ['\\Seen'] }],
    };
    expect(await applyPushedFlags(deps, accountId, push)).toBeNull();
    expect(await applyPushedFlags(deps, accountId, { ...push, uidValidity: null })).toBeNull();
    expect((await rows())[0]).toMatchObject({ is_read: false });
  });

  it('without a modseq, a star set elsewhere on old mail shows within a full flag pass', async () => {
    deps.flagResync = new Map() as FlagResyncStore;
    for (let i = 1; i <= 300; i++) box.add(`m${i}`);
    await syncFolder(deps, accountId, 'INBOX', opts());
    (box.msgs.get(3) as Msg).flags = ['\\Flagged'];
    // the first sync after the fill reads the whole folder of 300 in one 5000-UID slice
    const res = await syncFolder(deps, accountId, 'INBOX', opts({ serverUnseen: 300 }));
    expect(res).toMatchObject({ complete: true, flagsChanged: 1 });
    expect((await rows()).find((r) => r.uid === 3)).toMatchObject({ is_starred: true });
    expect(deps.flagResync.get(`${accountId}\u0000INBOX`)?.state).toMatchObject({ fullBelow: null });
  });

  it('sees new mail on a pooled session that still has the folder selected', async () => {
    const client = box.client();
    deps.withClient = async (_a, fn) => fn(client);
    box.add('one');
    await syncFolder(deps, accountId, 'INBOX', opts());
    const uid = box.add('two');
    const res = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(res.complete).toBe(true);
    expect((await rows()).map((r) => r.uid)).toContain(uid);
  });

  it('settles on the retry when mail arrives between the SELECT and UID SEARCH ALL', async () => {
    for (let i = 1; i <= 3; i++) box.add(`m${i}`);
    let late = 0;
    box.searchAllOverride = () => {
      // the first answer already holds a UID the SELECT did not know about
      if (!late) late = box.add('arrived mid-sync');
      return [...box.msgs.keys()].sort((a, b) => a - b);
    };
    const res = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(res).toMatchObject({ complete: true, inserted: 4 });
    expect((await rows()).map((r) => r.uid)).toEqual([1, 2, 3, late]);
  });

  it('writes a UID off after three refused syncs, and only then checkpoints', async () => {
    for (let i = 1; i <= 5; i++) box.add(`m${i}`, [], i === 3 ? { refuse: true, headerless: true } : {});
    for (let run = 1; run <= 3; run++) {
      const res = await syncFolder(deps, accountId, 'INBOX', opts());
      expect(res.complete).toBe(false);
      expect(await strikes()).toEqual([[3, run]]);
      expect((await folderRow()).status_synced_at).toBeNull();
    }
    expect((await rows()).map((r) => r.uid)).toEqual([1, 2, 4, 5]);
    const fourth = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(fourth).toMatchObject({ complete: true, inserted: 0 });
    expect((await folderRow()).status_synced_at).not.toBeNull();

    // A week without an attempt: the UID counts as missing again and is retried.
    await pool.query(
      `UPDATE unfetchable_uids SET last_attempt_at = now() - interval '8 days' WHERE account_id = $1`,
      [accountId],
    );
    await pool.query(
      `UPDATE folders SET status_synced_at = now() - interval '1 hour' WHERE account_id = $1`,
      [accountId],
    );
    const fetchesBefore = box.fetches;
    const later = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(later.complete).toBe(false);
    expect(box.fetches).toBeGreaterThan(fetchesBefore);
    expect(await strikes()).toEqual([[3, 4]]);
  });

  it('falls back to the envelope for a UID the full FETCH leaves out', async () => {
    box.add('a');
    box.add('thin', ['\\Seen'], { headerless: true });
    const res = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(res).toMatchObject({ complete: true, inserted: 2, omitted: 0 });
    expect((await rows())[1]).toMatchObject({ uid: 2, subject: 'thin', is_read: true });
  });

  it('keeps the rows of an aborted run, records no checkpoint, and resumes', async () => {
    for (let i = 1; i <= 6; i++) box.add(`m${i}`);
    const stop = new AbortController();
    deps.sleep = async () => stop.abort();
    const res = await syncFolder(
      deps,
      accountId,
      'INBOX',
      opts({
        signal: stop.signal,
        backfill: { batchSize: 2, batchDelayMs: 1, errorDelayMs: 0, batchesPerConn: 15 },
      }),
    );
    expect(res).toMatchObject({ complete: false, incompleteReason: 'aborted', inserted: 2 });
    expect((await rows()).map((r) => r.uid)).toEqual([5, 6]);
    expect((await folderRow()).status_synced_uid_next).toBeNull();

    deps.sleep = async () => {};
    const resumed = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(resumed).toMatchObject({ complete: true, mode: 'initial', inserted: 4 });
    expect(Number((await folderRow()).status_synced_uid_next)).toBe(7);
    expect((await folderRow()).total_count).toBe(6);
  });

  it('keeps the cached folder counts current batch by batch, and after an incomplete run', async () => {
    for (let i = 1; i <= 6; i++) box.add(`m${i}`, i === 6 ? ['\\Seen'] : []);
    const between: Array<[number, number]> = [];
    deps.sleep = async () => {
      const f = await folderRow();
      between.push([f.total_count ?? 0, f.unread_count ?? 0]);
    };
    await syncFolder(
      deps,
      accountId,
      'INBOX',
      opts({ backfill: { batchSize: 2, batchDelayMs: 1, errorDelayMs: 0, batchesPerConn: 15 } }),
    );
    // newest first: m6 (read) and m5, then m4 and m3, before the checkpoint
    expect(between).toEqual([
      [2, 1],
      [4, 3],
    ]);
    expect(await folderRow()).toMatchObject({ total_count: 6, unread_count: 5 });

    // read elsewhere, then a UID the server will not serve: no checkpoint, yet the counts follow
    deps.sleep = async () => {};
    (box.msgs.get(5) as { flags: string[] }).flags = ['\\Seen'];
    box.add('refused', [], { refuse: true, headerless: true });
    const res = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(res.complete).toBe(false);
    expect(await folderRow()).toMatchObject({ total_count: 6, unread_count: 4 });
  });

  it('stops without a checkpoint when UIDVALIDITY changes between client loans', async () => {
    for (let i = 1; i <= 4; i++) box.add(`m${i}`);
    let loans = 0;
    deps.withClient = async (_a, fn) => {
      if (++loans === 2) box.uidValidity = 101;
      return fn(box.client());
    };
    const res = await syncFolder(
      deps,
      accountId,
      'INBOX',
      opts({ backfill: { batchSize: 1, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 2 } }),
    );
    expect(res).toMatchObject({ complete: false, incompleteReason: 'UIDVALIDITY changed during sync' });
    expect((await rows()).map((r) => r.uid)).toEqual([3, 4]);
    expect((await folderRow()).status_synced_uid_validity).toBeNull();
  });

  it('neither deletes nor inserts a UID a move holds, and checkpoints only once it is free (I6)', async () => {
    const leaving = box.add('moved away');
    box.add('stays');
    await syncFolder(deps, accountId, 'INBOX', opts());
    const checkpoint = (await folderRow()).status_synced_uid_next;
    // The MOVE took `leaving` out and filed another message here; neither row is updated yet.
    box.msgs.delete(leaving);
    const arriving = box.add('moved in');
    const other = box.add('new mail');
    await pool.query(
      `UPDATE folders SET status_synced_at = now() - interval '1 hour' WHERE account_id = $1`,
      [accountId],
    );
    const held = new Set([leaving, arriving]);
    const spared: number[] = [];
    deps.moveGuard = {
      isHeld: (a, f, uid) => a === accountId && f === 'INBOX' && held.has(uid),
      spared: (_a, _f, uids) => spared.push(...uids),
    };
    const res = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(res).toMatchObject({ complete: false, deleted: 0, inserted: 1 });
    expect(res.incompleteReason).toMatch(/held by a move/);
    expect((await rows()).map((r) => r.uid)).toEqual([leaving, 2, other]);
    expect(spared.sort((a, b) => a - b)).toEqual([leaving, arriving]);
    expect((await folderRow()).status_synced_uid_next).toBe(checkpoint);

    held.clear();
    const after = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(after).toMatchObject({ complete: true, deleted: 1, inserted: 1 });
    expect((await rows()).map((r) => r.uid)).toEqual([2, arriving, other]);
  });

  it('reads the UIDs by FETCH when UID SEARCH ALL keeps disagreeing with EXISTS', async () => {
    box.add('a');
    box.add('b');
    box.searchAllOverride = () => [1];
    const res = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(res).toMatchObject({ complete: true, inserted: 2 });
    expect((await rows()).map((r) => r.uid)).toEqual([1, 2]);
  });

  it('gets new mail past a SEARCH that lags the mailbox once the cache is filled', async () => {
    for (let i = 1; i <= 3; i++) box.add(`m${i}`);
    await syncFolder(deps, accountId, 'INBOX', opts());
    box.msgs.delete(1);
    const first = box.add('new 1');
    const fresh = box.add('new 2');
    // the stale index still lists the expunged message and none of the new ones: 3 UIDs for EXISTS 4
    box.searchAllOverride = () => [1, 2, 3];
    const res = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(res).toMatchObject({ complete: true, inserted: 2, deleted: 1 });
    expect((await rows()).map((r) => r.uid)).toEqual([2, 3, first, fresh]);
    expect(Number((await folderRow()).status_synced_uid_next)).toBe(fresh + 1);
  });

  it('writes nothing when no read of the UID set matches EXISTS', async () => {
    box.add('a');
    box.add('b');
    box.existsOverride = 3;
    const res = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(res).toMatchObject({ complete: false, incompleteReason: 'membership-inconsistent' });
    expect(await rows()).toEqual([]);
  });

  it('ends incomplete, without throwing, when the server refuses the FETCH fallback', async () => {
    box.add('a');
    box.add('b');
    box.searchAllOverride = () => [1];
    box.refuseFetchAll = true;
    const res = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(res).toMatchObject({ complete: false, incompleteReason: 'membership-inconsistent' });
    expect(await rows()).toEqual([]);
  });

  it('keeps a local read change younger than 30 seconds against the server flags', async () => {
    const uid = box.add('a');
    await syncFolder(deps, accountId, 'INBOX', opts());
    await pool.query(
      `UPDATE messages SET is_read = true, read_changed_at = now() WHERE account_id = $1 AND uid = $2`,
      [accountId, uid],
    );
    (box.msgs.get(uid) as Msg).flags = ['\\Flagged'];
    const res = await syncFolder(deps, accountId, 'INBOX', opts({ serverUnseen: 1 }));
    expect(res.flagsChanged).toBe(1);
    expect((await rows())[0]).toMatchObject({ is_read: true, is_starred: true });
  });

  it('announces new unread mail, and Drafts changes', async () => {
    box.add('old', ['\\Seen']);
    await syncFolder(deps, accountId, 'INBOX', opts());
    expect(events.some((e) => e.type === 'new_messages')).toBe(false);
    expect(events).toContainEqual({ type: 'sync_complete', accountId });

    events.length = 0;
    box.add('read elsewhere', ['\\Seen']);
    box.add('fresh');
    await syncFolder(deps, accountId, 'INBOX', opts());
    const news = events.find((e) => e.type === 'new_messages');
    expect(news).toMatchObject({ folder: 'INBOX', count: 1, alertCount: 1 });
    expect(news && 'messages' in news ? news.messages.map((m) => m.subject) : []).toEqual(['fresh']);

    await pool.query(
      `INSERT INTO folders (account_id, path, name, special_use) VALUES ($1, 'Brouillons', 'Brouillons', '\\Drafts')`,
      [accountId],
    );
    await syncFolder(deps, accountId, 'Brouillons', opts());
    events.length = 0;
    box.add('draft');
    await syncFolder(deps, accountId, 'Brouillons', opts());
    expect(events).toContainEqual({ type: 'drafts_changed', accountId });
    // Outside INBOX nothing alerts.
    expect(events.find((e) => e.type === 'new_messages')).toMatchObject({ alertCount: 0 });
  });

  it('ends an on-demand sync with one sync_complete, even when nothing changed; a quiet tick sends none', async () => {
    box.add('a', ['\\Seen']);
    await syncFolder(deps, accountId, 'INBOX', opts());
    events.length = 0;
    await syncFolder(deps, accountId, 'INBOX', opts());
    expect(events).toEqual([]);

    await syncFolder(deps, accountId, 'INBOX', opts({ onDemand: true }));
    expect(events).toEqual([{ type: 'sync_complete', accountId }]);

    events.length = 0;
    box.add('b');
    await syncFolder(deps, accountId, 'INBOX', opts({ onDemand: true }));
    expect(events.filter((e) => e.type === 'sync_complete')).toHaveLength(1);
    expect(events.some((e) => e.type === 'new_messages')).toBe(true);
  });

  it('runs the inbox rules on the rows of an incremental INBOX sync before announcing them', async () => {
    const calls: string[][] = [];
    // Plays the rules: moves "filed" and "notified" to Archive (server and row), silences "muted".
    const screenNewMail: FolderSyncOptions['screenNewMail'] = async (ids) => {
      calls.push(ids);
      const got = await db
        .selectFrom('messages')
        .select(['id', 'subject', 'uid'])
        .where('id', 'in', ids)
        .execute();
      const ids_ = (...subjects: string[]) =>
        got.filter((r) => subjects.includes(r.subject ?? '')).map((r) => r.id);
      for (const r of got.filter((r) => r.subject === 'filed' || r.subject === 'notified')) {
        box.msgs.delete(Number(r.uid));
      }
      const filed = ids_('filed', 'notified');
      if (filed.length > 0) {
        await pool.query(`UPDATE messages SET folder = 'Archive', uid = 70 + uid WHERE id = ANY($1)`, [
          filed,
        ]);
      }
      return {
        remaining: ids.filter((i) => !filed.includes(i)),
        muted: ids_('muted'),
        notify: ids_('notified').map((id) => ({ id, folder: 'Archive' })),
      };
    };
    box.add('old');
    const first = await syncFolder(deps, accountId, 'INBOX', opts({ screenNewMail }));
    expect(first.insertedIds).toEqual([]);
    expect(calls).toEqual([]);

    events.length = 0;
    for (const s of ['filed', 'muted', 'kept', 'notified']) box.add(s);
    box.add('read', ['\\Seen']);
    const next = await syncFolder(deps, accountId, 'INBOX', opts({ screenNewMail }));
    expect(next.insertedIds).toHaveLength(5);
    expect(calls).toEqual([next.insertedIds]);
    const news = events.filter((e) => e.type === 'new_messages');
    expect(news).toHaveLength(1);
    const [e] = news;
    if (e?.type !== 'new_messages') throw new Error('no new_messages');
    expect(e.messages.map((m) => [m.subject, m.isRead])).toEqual([
      ['muted', true],
      ['kept', false],
    ]);
    expect(e.alertMessages.map((m) => [m.subject, m.folder, m.uid])).toEqual([
      ['kept', 'INBOX', 4],
      ['notified', 'Archive', 75],
    ]);
    expect(e).toMatchObject({ count: 2, alertCount: 2 });
    // The list reloads after the rules moved mail, behind the announcement.
    expect(events.findIndex((x) => x.type === 'sync_complete')).toBeGreaterThan(events.indexOf(e));

    // Mail the rules all filed away: no announcement, the list still reloads.
    events.length = 0;
    box.add('filed');
    await syncFolder(deps, accountId, 'INBOX', opts({ screenNewMail }));
    expect(events.some((x) => x.type === 'new_messages')).toBe(false);
    expect(events).toContainEqual({ type: 'sync_complete', accountId });

    // Other folders are not screened.
    await pool.query(`INSERT INTO folders (account_id, path, name) VALUES ($1, 'Lists', 'Lists')`, [
      accountId,
    ]);
    await syncFolder(deps, accountId, 'Lists', opts({ screenNewMail }));
    box.add('list mail');
    await syncFolder(deps, accountId, 'Lists', opts({ screenNewMail }));
    expect(calls).toHaveLength(2);
  });

  it('announces new mail unfiltered when the inbox rules fail', async () => {
    box.add('old');
    await syncFolder(deps, accountId, 'INBOX', opts());
    events.length = 0;
    box.add('fresh');
    const failing: FolderSyncOptions['screenNewMail'] = async () => {
      throw new Error('rules down');
    };
    await syncFolder(deps, accountId, 'INBOX', opts({ screenNewMail: failing }));
    expect(events.find((e) => e.type === 'new_messages')).toMatchObject({ count: 1, alertCount: 1 });
  });

  it('hands new invitations to the hook per written batch, backfill included, without waiting for it', async () => {
    const invite = {
      type: 'multipart/alternative',
      childNodes: [
        { part: '1', type: 'text/plain', size: 5 },
        { part: '2', type: 'text/calendar', parameters: { method: 'REQUEST', charset: 'utf-8' }, size: 640 },
      ],
    };
    const seen: NewMessagesEvent[] = [];
    deps.onNewMessages = (e) => {
      seen.push(e);
      return new Promise(() => {}); // never settles: the sync must not wait for it
    };
    box.add('plain');
    const old = box.add('old invite', [], { structure: invite });
    await syncFolder(deps, accountId, 'INBOX', opts());
    await new Promise((r) => setImmediate(r));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.messages.map((m) => [m.ref.uid, m.calendarParts])).toEqual([
      [old, [{ partId: '2', method: 'REQUEST', charset: 'utf-8', size: 640 }]],
    ]);
    expect(seen[0]?.messages[0]?.ref).toMatchObject({ accountId, folder: 'INBOX', uidValidity: 100 });

    // A hook that throws is logged; the sync goes on.
    deps.onNewMessages = (e) => {
      seen.push(e);
      throw new Error('hook down');
    };
    const fresh = box.add('new invite', [], { structure: { type: 'application/ics', size: 300 } });
    box.add('another plain');
    const next = await syncFolder(deps, accountId, 'INBOX', opts());
    await new Promise((r) => setImmediate(r));
    expect(next).toMatchObject({ complete: true, inserted: 2 });
    expect(seen).toHaveLength(2);
    expect(seen[1]?.messages.map((m) => m.ref.uid)).toEqual([fresh]);
    const rowId = (
      await db
        .selectFrom('messages')
        .select('id')
        .where('account_id', '=', accountId)
        .where('uid', '=', String(fresh))
        .executeTakeFirstOrThrow()
    ).id;
    expect(seen[1]?.messages[0]?.rowId).toBe(rowId);
  });

  it('announces the unread among the 20 newest messages of a first INBOX sync, nothing elsewhere, and reloads the lists once', async () => {
    for (let i = 0; i < 24; i++) box.add(`m${i}`, i === 22 ? ['\\Seen'] : []);
    await syncFolder(deps, accountId, 'INBOX', opts());
    const news = events.filter((e) => e.type === 'new_messages');
    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({ folder: 'INBOX', count: 19, alertCount: 19 });
    expect(news[0] && 'messages' in news[0] ? news[0].messages.map((m) => m.subject) : []).toEqual([
      'm18',
      'm19',
      'm20',
      'm21',
      'm23',
    ]);
    // as the old connect: new_messages reloads the list shown and the counts, then backfill_complete every
    // list; a sync_complete as well would reload the list and the counts a second time
    const reloads = ['new_messages', 'backfill_complete', 'sync_complete'];
    expect(events.map((e) => e.type).filter((t) => reloads.includes(t))).toEqual([
      'new_messages',
      'backfill_complete',
    ]);

    events.length = 0;
    await pool.query(`INSERT INTO folders (account_id, path, name) VALUES ($1, 'Archive', 'Archive')`, [
      accountId,
    ]);
    await syncFolder(deps, accountId, 'Archive', opts());
    expect(events.some((e) => e.type === 'new_messages')).toBe(false);
    expect(events).toContainEqual({ type: 'sync_complete', accountId });
  });

  it('ends a first INBOX sync within the newest 20 with new_messages only, as the old connect did', async () => {
    // the old connect synced these rows and announced them; the backfill that followed found no UID
    // missing and sent no backfill_complete, so the list reloaded once (G2 run 6)
    box.add('a');
    box.add('b');
    await syncFolder(deps, accountId, 'INBOX', opts());
    const reloads = ['new_messages', 'backfill_complete', 'sync_complete'];
    expect(events.map((e) => e.type).filter((t) => reloads.includes(t))).toEqual(['new_messages']);
  });

  it('closes a first INBOX sync beyond the newest 20 with backfill_complete, the old backfill of the rest', async () => {
    for (let i = 0; i < 21; i++) box.add(`m${i}`);
    await syncFolder(deps, accountId, 'INBOX', opts());
    const reloads = ['new_messages', 'backfill_complete', 'sync_complete'];
    expect(events.map((e) => e.type).filter((t) => reloads.includes(t))).toEqual([
      'new_messages',
      'backfill_complete',
    ]);
  });

  it('ends the first sync of a folder in the walk with backfill_complete only, as the old walk did', async () => {
    await pool.query(`INSERT INTO folders (account_id, path, name) VALUES ($1, 'Archive', 'Archive')`, [
      accountId,
    ]);
    for (let i = 0; i < 3; i++) box.add(`a${i}`);
    await syncFolder(deps, accountId, 'Archive', opts({ reportBackfill: true }));
    const reloads = ['new_messages', 'backfill_complete', 'sync_complete'];
    expect(events.map((e) => e.type).filter((t) => reloads.includes(t))).toEqual(['backfill_complete']);
    expect(events.some((e) => e.type === 'backfill_progress')).toBe(true);
  });

  it('announces nothing when a first INBOX sync resumes over cached rows', async () => {
    box.add('cached');
    await syncFolder(deps, accountId, 'INBOX', opts());
    // the checkpoint is lost, as after a crash mid-sync: the next sync is a first sync again
    await pool.query(
      `UPDATE folders SET status_synced_uid_next = NULL WHERE account_id = $1 AND path = 'INBOX'`,
      [accountId],
    );
    box.add('arrived meanwhile');
    events.length = 0;
    const res = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(res.mode).toBe('initial');
    expect(events.some((e) => e.type === 'new_messages')).toBe(false);
  });

  it('reports a fetch of a folder walk as backfill progress, a lone small sync not', async () => {
    box.add('a');
    box.add('b');
    await syncFolder(deps, accountId, 'INBOX', opts());
    // within the newest 20: the old connect's backfill found nothing missing, no progress shows
    expect(events.some((e) => e.type === 'backfill_progress')).toBe(false);

    box.add('c');
    events.length = 0;
    await syncFolder(deps, accountId, 'INBOX', opts({ reportBackfill: true }));
    expect(events.filter((e) => e.type.startsWith('backfill_'))).toEqual([
      { type: 'backfill_progress', accountId, synced: 2, total: 3 },
      { type: 'backfill_complete', accountId },
    ]);

    // nothing to fetch: nothing to report
    events.length = 0;
    await syncFolder(deps, accountId, 'INBOX', opts({ reportBackfill: true }));
    expect(events.some((e) => e.type.startsWith('backfill_'))).toBe(false);
  });

  it('reports flags_synced for a read or star change only, not for a flag the list does not show', async () => {
    const uid = box.add('a');
    await syncFolder(deps, accountId, 'INBOX', opts());
    const msg = box.msgs.get(uid) as Msg;

    msg.flags = ['\\Recent', '$Label1'];
    events.length = 0;
    let res = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(res.flagsChanged).toBe(0);
    expect(events.some((e) => e.type === 'flags_synced')).toBe(false);

    // the server catches up with a read made here: the row already shows it
    await pool.query(`UPDATE messages SET is_read = true WHERE account_id = $1 AND uid = $2`, [
      accountId,
      uid,
    ]);
    msg.flags = ['\\Seen'];
    events.length = 0;
    res = await syncFolder(deps, accountId, 'INBOX', opts({ serverUnseen: 0 }));
    expect(res.flagsChanged).toBe(0);
    expect(events.some((e) => e.type === 'flags_synced')).toBe(false);

    msg.flags = ['\\Seen', '\\Flagged'];
    events.length = 0;
    res = await syncFolder(deps, accountId, 'INBOX', opts({ serverUnseen: 0 }));
    expect(res.flagsChanged).toBe(1);
    expect(events).toContainEqual({ type: 'flags_synced', accountId });
    expect((await rows())[0]).toMatchObject({ is_read: true, is_starred: true });
  });

  it('hands INBOX invitations to the hook after the rules, with the ref where the rules left each message', async () => {
    const invite = { type: 'application/ics', size: 300 };
    const seen: NewMessagesEvent[] = [];
    deps.onNewMessages = async (e) => {
      seen.push(e);
    };
    box.add('old');
    await syncFolder(deps, accountId, 'INBOX', opts());
    seen.length = 0;
    const stays = box.add('stays', [], { structure: invite });
    const filed = box.add('filed', [], { structure: invite });
    const lost = box.add('lost', [], { structure: invite });
    const screenNewMail: FolderSyncOptions['screenNewMail'] = async (ids) => {
      // A rule moved "filed" to Archive with a UID, and "lost" without one (its row is gone until Archive syncs).
      await pool.query(`UPDATE messages SET folder = 'Archive', uid = 70 + uid WHERE id = ANY($1)`, [
        (await bySubject(ids, 'filed')).map((r) => r.id),
      ]);
      await pool.query('DELETE FROM messages WHERE id = ANY($1)', [
        (await bySubject(ids, 'lost')).map((r) => r.id),
      ]);
      return { remaining: [], muted: [], notify: [] };
    };
    const bySubject = (ids: string[], subject: string) =>
      db.selectFrom('messages').select('id').where('id', 'in', ids).where('subject', '=', subject).execute();
    await syncFolder(deps, accountId, 'INBOX', opts({ screenNewMail }));
    await new Promise((r) => setImmediate(r));
    const got = seen.map((e) => [e.folder, e.messages.map((m) => [m.ref.folder, m.ref.uid])]);
    expect(got.sort()).toEqual([
      ['Archive', [['Archive', 70 + filed]]],
      ['INBOX', [['INBOX', stays]]],
    ]);
    expect(lost).toBeGreaterThan(0);
  });

  it('hands the INBOX invitations already written to the hook when the connection drops mid-sync', async () => {
    const invite = { type: 'application/ics', size: 300 };
    const seen: NewMessagesEvent[] = [];
    deps.onNewMessages = async (e) => {
      seen.push(e);
    };
    box.add('old');
    await syncFolder(deps, accountId, 'INBOX', opts());
    box.add('invite 1', [], { structure: invite });
    // newest first: the first batch writes this one, the second batch's FETCH dies with the connection
    const written = box.add('invite 2', [], { structure: invite });
    let fetches = 0;
    deps.withClient = async (_a, fn) => {
      const client = box.client();
      const fetchAll = client.fetchAll.bind(client);
      client.fetchAll = (async (...args: Parameters<typeof fetchAll>) => {
        const query = args[1] as { headers?: boolean };
        if (query.headers && ++fetches > 1) {
          (client as { usable: boolean }).usable = false;
          throw new Error('Connection closed');
        }
        return fetchAll(...args);
      }) as typeof client.fetchAll;
      return fn(client);
    };
    await expect(
      syncFolder(
        deps,
        accountId,
        'INBOX',
        opts({ backfill: { batchSize: 1, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 } }),
      ),
    ).rejects.toThrow('Connection closed');
    await new Promise((r) => setImmediate(r));
    expect(seen.map((e) => e.messages.map((m) => [m.ref.folder, m.ref.uid]))).toEqual([[['INBOX', written]]]);
  });

  it('sends no backfill_complete for a sync that failed after its backfill_progress', async () => {
    box.add('old');
    await syncFolder(deps, accountId, 'INBOX', opts());
    events.length = 0;
    box.add('lost one');
    box.add('written one');
    let fetches = 0;
    deps.withClient = async (_a, fn) => {
      const client = box.client();
      const fetchAll = client.fetchAll.bind(client);
      client.fetchAll = (async (...args: Parameters<typeof fetchAll>) => {
        const query = args[1] as { headers?: boolean };
        if (query.headers && ++fetches > 1) {
          (client as { usable: boolean }).usable = false;
          throw new Error('Connection closed');
        }
        return fetchAll(...args);
      }) as typeof client.fetchAll;
      return fn(client);
    };
    await expect(
      syncFolder(
        deps,
        accountId,
        'INBOX',
        opts({ backfill: { batchSize: 1, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 } }),
      ),
    ).rejects.toThrow('Connection closed');
    const types = events.map((e) => e.type);
    expect(types).toContain('backfill_progress');
    expect(types).toContain('new_messages');
    expect(types).not.toContain('backfill_complete');
  });

  it('a first INBOX sync that failed announces its news without backfill_complete', async () => {
    box.add('lost one');
    box.add('written one');
    let fetches = 0;
    deps.withClient = async (_a, fn) => {
      const client = box.client();
      const fetchAll = client.fetchAll.bind(client);
      client.fetchAll = (async (...args: Parameters<typeof fetchAll>) => {
        const query = args[1] as { headers?: boolean };
        if (query.headers && ++fetches > 1) {
          (client as { usable: boolean }).usable = false;
          throw new Error('Connection closed');
        }
        return fetchAll(...args);
      }) as typeof client.fetchAll;
      return fn(client);
    };
    await expect(
      syncFolder(
        deps,
        accountId,
        'INBOX',
        opts({ backfill: { batchSize: 1, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 } }),
      ),
    ).rejects.toThrow('Connection closed');
    const types = events.map((e) => e.type);
    expect(types).toContain('new_messages');
    expect(types).not.toContain('backfill_complete');
  });

  it('screens and announces the INBOX rows already written when the connection drops mid-sync', async () => {
    box.add('old');
    await syncFolder(deps, accountId, 'INBOX', opts());
    events.length = 0;
    box.add('lost one');
    // newest first: the first batch writes this one, the second batch's FETCH dies with the connection
    box.add('written one');
    let fetches = 0;
    deps.withClient = async (_a, fn) => {
      const client = box.client();
      const fetchAll = client.fetchAll.bind(client);
      client.fetchAll = (async (...args: Parameters<typeof fetchAll>) => {
        const query = args[1] as { headers?: boolean };
        if (query.headers && ++fetches > 1) {
          (client as { usable: boolean }).usable = false;
          throw new Error('Connection closed');
        }
        return fetchAll(...args);
      }) as typeof client.fetchAll;
      return fn(client);
    };
    const screened: string[][] = [];
    const screenNewMail: FolderSyncOptions['screenNewMail'] = async (ids) => {
      screened.push(ids);
      return { remaining: ids, muted: [], notify: [] };
    };
    await expect(
      syncFolder(
        deps,
        accountId,
        'INBOX',
        opts({
          screenNewMail,
          backfill: { batchSize: 1, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 },
        }),
      ),
    ).rejects.toThrow('Connection closed');
    // the next sync finds the row cached: the rules and the announcement happen now or never
    expect(screened).toHaveLength(1);
    const news = events.filter((e) => e.type === 'new_messages');
    expect(news.map((e) => (e.type === 'new_messages' ? e.messages.map((m) => m.subject) : []))).toEqual([
      ['written one'],
    ]);
  });

  const autoContacts = async () =>
    (
      await pool.query(
        `SELECT c.primary_email FROM contacts c JOIN email_accounts a ON a.user_id = c.user_id
          WHERE a.id = $1 AND c.is_auto ORDER BY 1`,
        [accountId],
      )
    ).rows.map((r) => r.primary_email);

  it('remembers the writers of a first sync as soon as its newest rows are in, not after the fill', async () => {
    await pool.query(
      'DELETE FROM contacts WHERE user_id = (SELECT user_id FROM email_accounts WHERE id = $1)',
      [accountId],
    );
    box.add('old', [], { from: 'Old <old@p.example>' });
    for (let i = 0; i < 9; i++) box.add(`older ${i}`, ['\\Seen']);
    box.add('recent', [], { from: 'Bob <bob@p.example>' });
    for (let i = 0; i < 19; i++) box.add(`filler ${i}`, ['\\Seen']);
    const between: string[][] = [];
    deps.sleep = async () => {
      between.push(await autoContacts());
    };
    await syncFolder(
      deps,
      accountId,
      'INBOX',
      opts({ backfill: { batchSize: 5, batchDelayMs: 1, errorDelayMs: 0, batchesPerConn: 15 } }),
    );
    // six batches of five, newest first: the newest 20 are in after the fourth, two batches before the end
    expect(between).toEqual([[], [], [], ['bob@p.example'], ['bob@p.example']]);
    expect(await autoContacts()).toEqual(['bob@p.example']);
  });

  it("keeps a blocked sender's mail out of a first sync's news, and leaves it in INBOX", async () => {
    const userId = (await pool.query('SELECT user_id FROM email_accounts WHERE id = $1', [accountId])).rows[0]
      .user_id;
    await pool.query('DELETE FROM block_list WHERE user_id = $1', [userId]);
    await pool.query(`INSERT INTO block_list (user_id, email_address) VALUES ($1, 'Spam@Bad.example')`, [
      userId,
    ]);
    try {
      box.add('wanted', [], { from: 'Bob <bob@p.example>' });
      box.add('blocked', [], { from: 'Spam <spam@bad.example>' });
      const screened: string[][] = [];
      await syncFolder(
        deps,
        accountId,
        'INBOX',
        opts({
          screenNewMail: async (ids) => {
            screened.push(ids);
            return { remaining: ids, muted: [], notify: [] };
          },
        }),
      );
      const news = events.filter((e) => e.type === 'new_messages');
      expect(news.map((e) => (e.type === 'new_messages' ? e.messages.map((m) => m.subject) : []))).toEqual([
        ['wanted'],
      ]);
      // no rule runs on a first sync, and nothing is moved
      expect(screened).toEqual([]);
      expect((await rows()).map((r) => r.subject)).toEqual(['wanted', 'blocked']);
    } finally {
      await pool.query('DELETE FROM block_list WHERE user_id = $1', [userId]);
    }
  });

  it('remembers who wrote the newest unread INBOX mail of the first sync, then of new mail', async () => {
    const contacts = async () =>
      (
        await pool.query(
          `SELECT c.primary_email FROM contacts c JOIN email_accounts a ON a.user_id = c.user_id
            WHERE a.id = $1 AND c.is_auto ORDER BY 1`,
          [accountId],
        )
      ).rows.map((r) => r.primary_email);
    await pool.query(
      'DELETE FROM contacts WHERE user_id = (SELECT user_id FROM email_accounts WHERE id = $1)',
      [accountId],
    );
    // older than the newest 20: backfill, not news
    box.add('old', [], { from: 'Old <old@p.example>' });
    box.add('recent', [], { from: 'Bob <bob@p.example>' });
    box.add('read', ['\\Seen'], { from: 'read@p.example' });
    box.add('robot', [], { from: 'noreply@p.example' });
    for (let i = 0; i < 17; i++) box.add(`filler ${i}`, ['\\Seen']);
    await syncFolder(deps, accountId, 'INBOX', opts());
    expect(await contacts()).toEqual(['bob@p.example']);

    box.add('fresh', [], { from: 'Anna <anna@p.example>' });
    box.add('seen', ['\\Seen'], { from: 'seen@p.example' });
    await syncFolder(deps, accountId, 'INBOX', opts());
    expect(await contacts()).toEqual(['anna@p.example', 'bob@p.example']);
  });

  it("stamps a never-synced account's last_sync once its newest rows land, before any checkpoint", async () => {
    const lastSync = async () =>
      (await pool.query('SELECT last_sync FROM email_accounts WHERE id = $1', [accountId])).rows[0]
        .last_sync as Date | null;
    await pool.query('UPDATE email_accounts SET last_sync = NULL WHERE id = $1', [accountId]);
    for (let i = 1; i <= 5; i++) box.add(`m${i}`, [], i === 1 ? { refuse: true, headerless: true } : {});
    const first = await syncFolder(
      deps,
      accountId,
      'INBOX',
      opts({ backfill: { batchSize: 2, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 } }),
    );
    expect(first.complete).toBe(false);
    const stamped = await lastSync();
    expect(stamped).not.toBeNull();

    // once set, only a checkpoint moves it
    await pool.query(`UPDATE email_accounts SET last_sync = now() - interval '1 hour' WHERE id = $1`, [
      accountId,
    ]);
    const before = await lastSync();
    box.add('m6');
    const second = await syncFolder(deps, accountId, 'INBOX', opts());
    expect(second.complete).toBe(false);
    expect(await lastSync()).toEqual(before);
  });

  it("reads the previews of a sync's newest new rows on its own client, and leaves older ones to the indexer", async () => {
    const snippets = async () =>
      (
        await pool.query(
          `SELECT uid, snippet, snippet_attempted_at IS NOT NULL AS tried FROM messages
            WHERE account_id = $1 ORDER BY uid`,
          [accountId],
        )
      ).rows.map((r) => [Number(r.uid), r.snippet, r.tried]);
    for (let i = 1; i <= 22; i++) box.add(`m${i}`, [], { text: `Hello number ${i}` });
    await syncFolder(deps, accountId, 'INBOX', opts({ previews: true }));
    const got = await snippets();
    expect(got.slice(0, 2)).toEqual([
      [1, null, false],
      [2, null, false],
    ]);
    expect(got.slice(2).every(([uid, snippet]) => snippet === `Hello number ${uid}`)).toBe(true);
    expect(box.downloads.length).toBe(20);

    // new mail of an incremental sync too: the list its announcement reloads shows the text
    box.add('later', [], { text: 'Later' });
    await syncFolder(deps, accountId, 'INBOX', opts({ previews: true }));
    expect((await snippets()).at(-1)).toEqual([23, 'Later', false]);
    expect(box.downloads.length).toBe(21);
  });

  it('reads first-sync previews in INBOX and Sent only, and those of new mail in any folder', async () => {
    await pool.query(
      `INSERT INTO folders (account_id, path, name, special_use) VALUES
         ($1, 'Archive', 'Archive', NULL), ($1, 'Envoyés', 'Envoyés', '\\Sent')`,
      [accountId],
    );
    box.add('m', [], { text: 'Hello' });
    await syncFolder(deps, accountId, 'Archive', opts({ previews: true }));
    expect(box.downloads).toEqual([]);
    await syncFolder(deps, accountId, 'Envoyés', opts({ previews: true }));
    expect(box.downloads).toHaveLength(1);
    box.add('later', [], { text: 'Later' });
    await syncFolder(deps, accountId, 'Archive', opts({ previews: true }));
    expect(box.downloads).toHaveLength(2);
  });

  it('reads no preview when the profile does not ask for them', async () => {
    box.add('m', [], { text: 'Hello' });
    await syncFolder(deps, accountId, 'INBOX', opts());
    expect(box.downloads).toEqual([]);
  });

  it('refuses a checkpoint for another epoch', async () => {
    box.add('a');
    await syncFolder(deps, accountId, 'INBOX', opts());
    const next = { uidValidity: 999, uidNext: 2, highestModSeq: null, lastMembershipCheckAt: Date.now() };
    expect(await recordCheckpoint(db, accountId, 'INBOX', next, null)).toBe(false);
  });

  describe('INV-23: new-mail alerts only for new unread mail', () => {
    const announced = () =>
      events.flatMap((e) => (e.type === 'new_messages' ? e.messages.map((m) => m.subject) : []));

    it('INV-23: a first sync backfill announces only the unread among the 20 newest INBOX rows', async () => {
      for (let i = 0; i < 30; i++) box.add(`m${i}`);
      // small batches: the walk is several fetches, and only the newest 20 rows are news
      await syncFolder(
        deps,
        accountId,
        'INBOX',
        opts({ backfill: { batchSize: 4, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 } }),
      );
      // one announcement, for 20 rows (its list shows the newest few), none for the 10 older rows
      const news = events.filter((e) => e.type === 'new_messages');
      expect(news).toHaveLength(1);
      expect(news[0]).toMatchObject({ count: 20, alertCount: 20 });
      expect(announced()).toEqual(['m25', 'm26', 'm27', 'm28', 'm29']);
      expect((await rows()).length).toBe(30);
    });

    it('INV-23: the first sync of any other folder announces nothing, however much unread mail it holds', async () => {
      await pool.query(`INSERT INTO folders (account_id, path, name) VALUES ($1, 'Archive', 'Archive')`, [
        accountId,
      ]);
      for (let i = 0; i < 5; i++) box.add(`a${i}`);
      await syncFolder(deps, accountId, 'Archive', opts({ reportBackfill: true }));
      expect(announced()).toEqual([]);
      expect(events.some((e) => e.type === 'new_messages')).toBe(false);
    });

    it('INV-23: read mail, flag-only changes and mail filed by a move do not alert', async () => {
      const seen = box.add('already here');
      box.add('second');
      await syncFolder(deps, accountId, 'INBOX', opts());
      events.length = 0;

      // read elsewhere, and a flag changed on a cached row
      box.add('read elsewhere', ['\\Seen']);
      (box.msgs.get(seen) as { flags: string[] }).flags = ['\\Seen', '\\Flagged'];
      // a move dropped the row of this message; the destination files it again
      const carried = { category: null, unsubscribedAt: null, unsubscribeState: null, bccAddresses: null };
      deps.categories = {
        classifier: async () => null,
        take: (_a, _f, messageId) => (messageId?.includes('.moved@') ? carried : null),
      };
      box.add('moved');
      const res = await syncFolder(deps, accountId, 'INBOX', opts());
      expect(res.inserted).toBe(1); // 'moved' is a re-filed row, not an insert
      expect(res.flagsChanged).toBeGreaterThan(0);
      expect(events.some((e) => e.type === 'new_messages')).toBe(false);

      // control: an unread message that is new to the database does alert
      box.add('really new');
      await syncFolder(deps, accountId, 'INBOX', opts());
      expect(announced()).toEqual(['really new']);
    });

    it('INV-23: a first sync that resumes over cached rows announces nothing', async () => {
      box.add('cached');
      await syncFolder(deps, accountId, 'INBOX', opts());
      // the checkpoint is lost, as after a crash mid-sync: the next sync is a first sync again
      await pool.query(
        `UPDATE folders SET status_synced_uid_next = NULL WHERE account_id = $1 AND path = 'INBOX'`,
        [accountId],
      );
      box.add('arrived meanwhile');
      events.length = 0;
      const res = await syncFolder(deps, accountId, 'INBOX', opts());
      expect(res.mode).toBe('initial');
      expect(events.some((e) => e.type === 'new_messages')).toBe(false);
    });

    it('INV-23: nothing alerts outside INBOX', async () => {
      await pool.query(`INSERT INTO folders (account_id, path, name) VALUES ($1, 'Lists', 'Lists')`, [
        accountId,
      ]);
      box.add('first', ['\\Seen']);
      await syncFolder(deps, accountId, 'Lists', opts());
      events.length = 0;
      box.add('list mail');
      await syncFolder(deps, accountId, 'Lists', opts());
      const news = events.filter((e) => e.type === 'new_messages');
      expect(news.length).toBeGreaterThan(0);
      for (const e of news) expect(e).toMatchObject({ alertCount: 0, alertMessages: [] });
    });

    it('INV-23: a message a rule silenced is listed but does not alert', async () => {
      box.add('old', ['\\Seen']);
      await syncFolder(deps, accountId, 'INBOX', opts());
      events.length = 0;
      box.add('silenced');
      await syncFolder(
        deps,
        accountId,
        'INBOX',
        opts({ screenNewMail: async (ids) => ({ remaining: ids, muted: ids, notify: [] }) }),
      );
      expect(events.find((e) => e.type === 'new_messages')).toMatchObject({ count: 1, alertCount: 0 });
    });
  });

  describe('mail another client moved into a folder (INV-23)', () => {
    const archive = new FakeImap();
    const newMessages = () => events.filter((e) => e.type === 'new_messages');
    const inFolder = (path: string, imap: FakeImap) => {
      imap.path = path;
      return imap;
    };
    const sync = async (path: string, imap: FakeImap) => {
      deps.withClient = async (_a, fn) => fn(inFolder(path, imap).client());
      await syncFolder(deps, accountId, path, opts());
    };
    beforeEach(async () => {
      archive.msgs.clear();
      archive.uidNext = 1;
      deps.gone = new RecentlyGone();
      await pool.query(`INSERT INTO folders (account_id, path, name) VALUES ($1, 'Archive', 'Archive')`, [
        accountId,
      ]);
      archive.add('seed');
      await sync('Archive', archive); // its first sync: later syncs are incremental
      events.length = 0;
    });

    it('lists genuinely new unread mail of the folder', async () => {
      archive.add('fresh', [], { messageId: '<fresh@t>' });
      await sync('Archive', archive);
      const [e] = newMessages();
      expect(e && 'messages' in e ? e.messages.map((m) => m.subject) : []).toEqual(['fresh']);
    });

    it('does not list a copy of a message cached in another folder', async () => {
      box.add('moved', [], { messageId: '<moved@t>' });
      await sync('INBOX', box);
      // the INBOX row was written before the window: an older message, now filed in Archive
      await pool.query(
        `UPDATE messages SET synced_at = now() - interval '11 minutes' WHERE account_id = $1 AND folder = 'INBOX'`,
        [accountId],
      );
      events.length = 0;
      archive.add('moved', [], { messageId: '<moved@t>' });
      await sync('Archive', archive);
      expect(newMessages()).toEqual([]);
    });

    it('lists new mail the server filed in two folders at once (a label, a Sieve fileinto :copy)', async () => {
      box.add('labelled', [], { messageId: '<copy@t>' });
      await sync('INBOX', box); // INBOX idles, so it syncs first
      events.length = 0;
      archive.add('labelled', [], { messageId: '<copy@t>' });
      await sync('Archive', archive);
      const [e] = newMessages();
      expect(e && 'messages' in e ? e.messages.map((m) => m.subject) : []).toEqual(['labelled']);
    });

    it('does not list mail whose source row the sync just dropped', async () => {
      const uid = box.add('moved', [], { messageId: '<gone@t>' });
      await sync('INBOX', box);
      box.msgs.delete(uid); // the other client moved it: expunged here, filed in Archive
      await sync('INBOX', box);
      events.length = 0;
      archive.add('moved', [], { messageId: '<gone@t>' });
      await sync('Archive', archive);
      expect(newMessages()).toEqual([]);
    });

    it('lists the mail again once the window has passed', async () => {
      let t = 1_000;
      deps.gone = new RecentlyGone({ now: () => t });
      const uid = box.add('old', [], { messageId: '<late@t>' });
      await sync('INBOX', box);
      box.msgs.delete(uid);
      await sync('INBOX', box);
      t += 11 * 60_000;
      events.length = 0;
      archive.add('old', [], { messageId: '<late@t>' });
      await sync('Archive', archive);
      expect(newMessages()).toHaveLength(1);
    });
  });
});
