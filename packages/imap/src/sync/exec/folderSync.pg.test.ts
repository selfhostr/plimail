import { createDb } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WsEvent } from '../../events/index.ts';
import { parseUidSet, rangesHas } from '../uidSet.ts';
import { syncFolder } from './folderSync.ts';
import { recordCheckpoint } from './store.ts';
import type { FolderSyncOptions, SyncDeps } from './types.ts';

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

type Msg = {
  flags: string[];
  subject: string;
  refuse?: boolean;
  headerless?: boolean;
  from?: string;
  text?: string;
};

/** Just enough of imapflow for the executor, over an in-memory mailbox without CONDSTORE. */
class FakeImap {
  path = 'INBOX';
  uidValidity = 100;
  uidNext = 1;
  msgs = new Map<number, Msg>();
  /** Replaces UID SEARCH ALL answers, to play a server that disagrees with itself. */
  searchAllOverride: (() => number[]) | null = null;
  fetches = 0;
  downloads: number[] = [];

  add(subject: string, flags: string[] = [], extra: Partial<Msg> = {}): number {
    const uid = this.uidNext++;
    this.msgs.set(uid, { flags, subject, ...extra });
    return uid;
  }

  client(): ImapFlow {
    let mailbox: unknown = false;
    const self = this;
    const uids = () => [...self.msgs.keys()].sort((a, b) => a - b);
    const select = (path: string) => {
      mailbox = {
        path,
        delimiter: '/',
        uidValidity: BigInt(self.uidValidity),
        uidNext: self.uidNext,
        exists: self.msgs.size,
        flags: new Set(),
      };
      return mailbox;
    };
    return {
      enabled: new Set<string>(),
      usable: true,
      get mailbox() {
        return mailbox;
      },
      // As imapflow: a lock on the selected mailbox does not SELECT it again, and NOOP updates EXISTS only.
      async getMailboxLock(path: string) {
        const current = mailbox as { path: string } | false;
        if (current === false || current.path !== path) select(path);
        return { path, release() {} };
      },
      async mailboxOpen(path: string) {
        return select(path);
      },
      async noop() {
        if (mailbox) (mailbox as { exists: number }).exists = self.msgs.size;
      },
      async search(q: { all?: boolean; uid?: string; seen?: boolean }) {
        if (q.all) return self.searchAllOverride ? self.searchAllOverride() : uids();
        if (q.uid) {
          const r = parseUidSet(q.uid);
          return uids().filter((u) => rangesHas(r, u));
        }
        if (q.seen === false) return uids().filter((u) => !self.msgs.get(u)?.flags.includes('\\Seen'));
        throw new Error('unsupported search');
      },
      async download(uid: string) {
        self.downloads.push(Number(uid));
        const text = self.msgs.get(Number(uid))?.text ?? '';
        return {
          meta: {},
          content: (async function* () {
            yield Buffer.from(text);
          })(),
        };
      },
      async fetchAll(
        range: string,
        query: { headers?: boolean; envelope?: boolean; bodyStructure?: boolean },
      ) {
        self.fetches++;
        const r = parseUidSet(range);
        const out = [];
        for (const uid of uids()) {
          if (!rangesHas(r, uid)) continue;
          const m = self.msgs.get(uid) as Msg;
          if (m.refuse && query.envelope) throw new Error('Command failed');
          if (m.headerless && query.headers) continue;
          out.push({
            seq: uid,
            uid,
            flags: new Set(m.flags),
            headers: query.headers
              ? Buffer.from(
                  `${m.from ? `From: ${m.from}\r\n` : ''}Subject: ${m.subject}\r\nMessage-ID: <${uid}.${m.subject}@t>\r\n\r\n`,
                )
              : undefined,
            envelope: query.envelope ? { subject: m.subject, messageId: `<${uid}@t>` } : undefined,
            bodyStructure:
              query.bodyStructure && m.text !== undefined
                ? { type: 'text/plain', parameters: { charset: 'utf-8' }, size: m.text.length }
                : undefined,
          });
        }
        return out;
      },
    } as unknown as ImapFlow;
  }
}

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

  it('writes nothing when the UID set keeps disagreeing with EXISTS', async () => {
    box.add('a');
    box.add('b');
    box.searchAllOverride = () => [1];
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

  it('announces new unread mail on incremental syncs only, and Drafts changes', async () => {
    box.add('old');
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

  it("reads the previews of a first sync's newest rows on its own client, then leaves the rest to the indexer", async () => {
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

    // incremental syncs leave previews to the indexer and the body prefetch
    box.add('later', [], { text: 'Later' });
    await syncFolder(deps, accountId, 'INBOX', opts({ previews: true }));
    expect((await snippets()).at(-1)).toEqual([23, null, false]);
    expect(box.downloads.length).toBe(20);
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
});
