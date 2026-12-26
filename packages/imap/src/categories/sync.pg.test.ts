import { createDb } from '@plimail/core';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WsEvent } from '../events/index.ts';
import { syncFolder } from '../sync/exec/folderSync.ts';
import type { FolderSyncOptions, SyncDeps } from '../sync/exec/types.ts';
import { parseUidSet, rangesHas } from '../sync/uidSet.ts';
import { MovedRowCarry } from './carry.ts';
import { CategorySettingsCache } from './store.ts';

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

const DATE = 'Tue, 01 Dec 2026 10:00:00 +0000';

/** One folder without CONDSTORE whose messages are raw header blocks. */
class Folder {
  uidNext = 1;
  readonly msgs = new Map<number, string>();

  add(messageId: string, from: string, ...extra: string[]): number {
    const uid = this.uidNext++;
    const lines = [`Message-ID: ${messageId}`, `From: ${from}`, 'Subject: s', `Date: ${DATE}`, ...extra];
    this.msgs.set(uid, `${lines.join('\r\n')}\r\n\r\n`);
    return uid;
  }

  client(): ImapFlow {
    let mailbox: unknown = false;
    const uids = () => [...this.msgs.keys()].sort((a, b) => a - b);
    const select = (path: string) => {
      mailbox = {
        path,
        delimiter: '/',
        uidValidity: 9n,
        uidNext: this.uidNext,
        exists: this.msgs.size,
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
      getMailboxLock: async (path: string) => {
        select(path);
        return { path, release() {} };
      },
      mailboxOpen: async (path: string) => select(path),
      noop: async () => {},
      search: async (q: { all?: boolean; uid?: string; seen?: boolean }) => {
        if (q.all) return uids();
        if (q.uid) {
          const r = parseUidSet(q.uid);
          return uids().filter((u) => rangesHas(r, u));
        }
        if (q.seen === false) return uids();
        throw new Error('unsupported search');
      },
      fetchAll: async (range: string, query: { headers?: boolean }) => {
        const r = parseUidSet(range);
        return uids()
          .filter((uid) => rangesHas(r, uid))
          .map((uid) => ({
            seq: uid,
            uid,
            flags: new Set<string>(),
            headers: query.headers ? Buffer.from(this.msgs.get(uid) ?? '') : undefined,
            envelope: query.headers ? undefined : { messageId: `<${uid}@t>` },
          }));
      },
    } as unknown as ImapFlow;
  }
}

describe.skipIf(!url)('categories in the folder sync (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let userId = '';
  let accountId = '';
  let box: Folder;
  let events: WsEvent[];
  let carry: MovedRowCarry;
  let deps: SyncDeps;
  const opts: FolderSyncOptions = {
    backfill: { batchSize: 100, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 },
  };
  const categories = async (folder = 'INBOX') =>
    Object.fromEntries(
      (
        await pool.query(
          'SELECT message_id, category, unsubscribed_at FROM messages WHERE account_id = $1 AND folder = $2',
          [accountId, folder],
        )
      ).rows.map((r) => [r.message_id, r.category]),
    );

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('cat-sync-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'c', 'me@t.test') RETURNING id`,
      [userId],
    );
    accountId = a.rows[0].id;
    await pool.query(
      `INSERT INTO category_list_sources (user_id, source_type, value) VALUES ($1, 'manual', 'friends.example')`,
      [userId],
    );
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM messages WHERE account_id = $1', [accountId]);
    await pool.query('DELETE FROM folders WHERE account_id = $1', [accountId]);
    await pool.query('UPDATE email_accounts SET categorization_enabled = true WHERE id = $1', [accountId]);
    box = new Folder();
    events = [];
    carry = new MovedRowCarry();
    const cache = new CategorySettingsCache(db);
    deps = {
      db,
      log: silent,
      emit: (_a, e) => events.push(e),
      withClient: async (_a, fn) => fn(box.client()),
      sleep: async () => {},
      categories: {
        classifier: (id) => cache.classifier(id),
        take: (...args) => carry.take(...args),
      },
    };
  });
  afterAll(async () => {
    // the account's rows go with its user (ON DELETE CASCADE): the next run on this database starts clean
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await db.destroy();
  });

  it('files new mail in its category when categorization is on, Primary as NULL', async () => {
    box.add('<news@t>', 'News <news@shop.example>', 'List-Id: <shop>');
    box.add('<bot@t>', 'noreply@bank.example');
    box.add('<promo@t>', 'deals@shop.example', 'X-Mailchimp-Campaign-Id: 3');
    box.add('<pal@t>', 'Pal <pal@friends.example>', 'List-Id: <pals>');
    box.add('<ann@t>', 'Ann <ann@people.example>');
    await syncFolder(deps, accountId, 'INBOX', opts);
    expect(await categories()).toEqual({
      '<news@t>': 'newsletter',
      '<bot@t>': 'automated',
      '<promo@t>': 'promotion',
      '<pal@t>': 'social',
      '<ann@t>': null,
    });
  });

  it('leaves new mail uncategorized when categorization is off', async () => {
    await pool.query('UPDATE email_accounts SET categorization_enabled = false WHERE id = $1', [accountId]);
    box.add('<news@t>', 'news@shop.example', 'List-Id: <shop>');
    await syncFolder(deps, accountId, 'INBOX', opts);
    expect(await categories()).toEqual({ '<news@t>': null });
  });

  it('files a message as without categories when the settings cannot be read', async () => {
    deps.categories = {
      classifier: async () => {
        throw new Error('db down');
      },
      take: () => null,
    };
    box.add('<news@t>', 'news@shop.example', 'List-Id: <shop>');
    const res = await syncFolder(deps, accountId, 'INBOX', opts);
    expect(res.inserted).toBe(1);
    expect(await categories()).toEqual({ '<news@t>': null });
  });

  it('gives a moved message back the state of its dropped row, and does not announce it as new mail', async () => {
    await syncFolder(deps, accountId, 'INBOX', opts);
    box.add('<moved@t>', 'news@shop.example', 'List-Id: <shop>');
    box.add('<fresh@t>', 'ann@people.example');
    const unsubscribedAt = new Date('2026-11-30T08:00:00Z');
    carry.remember('INBOX', [
      {
        accountId,
        messageId: '<moved@t>',
        date: new Date(DATE),
        category: 'primary',
        unsubscribedAt,
        unsubscribeState: null,
        bccAddresses: [{ email: 'b@t.test' }],
      },
    ]);
    events = [];
    const res = await syncFolder(deps, accountId, 'INBOX', opts);
    expect(await categories()).toEqual({ '<moved@t>': 'primary', '<fresh@t>': null });
    const moved = (
      await pool.query(
        'SELECT unsubscribed_at, bcc_addresses FROM messages WHERE account_id = $1 AND message_id = $2',
        [accountId, '<moved@t>'],
      )
    ).rows[0];
    expect(moved).toEqual({ unsubscribed_at: unsubscribedAt, bcc_addresses: [{ email: 'b@t.test' }] });
    expect(res.insertedIds).toHaveLength(1);
    const announced = events.flatMap((e) =>
      e.type === 'new_messages' ? (e as { messages: Array<{ subject: string; id: string }> }).messages : [],
    );
    expect(announced.map((m) => m.id)).toEqual(res.insertedIds);
    expect(carry.size).toBe(0);
  });

  it('announces a sync that only filed moved messages again', async () => {
    await syncFolder(deps, accountId, 'INBOX', opts);
    box.add('<moved@t>', 'news@shop.example');
    carry.remember('INBOX', [
      {
        accountId,
        messageId: '<moved@t>',
        date: null,
        category: 'social',
        unsubscribedAt: null,
        unsubscribeState: null,
        bccAddresses: null,
      },
    ]);
    events = [];
    await syncFolder(deps, accountId, 'INBOX', opts);
    expect(await categories()).toEqual({ '<moved@t>': 'social' });
    expect(events.map((e) => e.type)).toContain('sync_complete');
    expect(events.map((e) => e.type)).not.toContain('new_messages');
  });
});
