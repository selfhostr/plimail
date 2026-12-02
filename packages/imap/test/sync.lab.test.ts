import { createDb } from '@plimail/core';
import { connect, lab, OtherClient, seed } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type FolderSyncOptions,
  type SyncDeps,
  syncFolder,
  syncFolderList,
  type WithClient,
  type WsEvent,
} from '../src/index.ts';

// u3 (shared with actions.lab.test.ts; lab files run one at a time). The database is a disposable
// PostgreSQL loaded with the schema.
const USER = 'u3';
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

// The lab is local: no pause between batches, the generic batch size.
const fast: FolderSyncOptions = {
  backfill: { batchSize: 100, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 },
};

const mail = (id: string, subject: string) =>
  `Message-ID: <${id}>\r\nFrom: Other <other@lab.test>\r\nTo: u3@lab.test\r\nSubject: ${subject}\r\nDate: Tue, 01 Dec 2026 10:00:00 +0000\r\n\r\nbody\r\n`;
const unique = () => `${Date.now()}.${Math.random().toString(36).slice(2)}@lab.test`;

describe.skipIf(!url)('folder sync on Dovecot', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const events: WsEvent[] = [];
  const deps: SyncDeps = { db, withClient, log: silent, emit: (_a, e) => events.push(e) };
  let accountId = '';
  let other: OtherClient;
  let reader: ImapFlow;

  async function serverState(path: string) {
    const lock = await reader.getMailboxLock(path);
    try {
      await reader.noop();
      const all = await reader.search({ all: true }, { uid: true });
      const unseen = await reader.search({ seen: false }, { uid: true });
      const flagged = await reader.search({ flagged: true }, { uid: true });
      const mb = reader.mailbox;
      if (!mb || !Array.isArray(all) || !Array.isArray(unseen) || !Array.isArray(flagged))
        throw new Error('read');
      return { uids: all, unseen, flagged, uidValidity: Number(mb.uidValidity), exists: mb.exists };
    } finally {
      lock.release();
    }
  }

  async function cacheState(path: string) {
    const rows = await db
      .selectFrom('messages')
      .select(['uid', 'is_read', 'is_starred'])
      .where('account_id', '=', accountId)
      .where('folder', '=', path)
      .execute();
    const folder = await db
      .selectFrom('folders')
      .selectAll()
      .where('account_id', '=', accountId)
      .where('path', '=', path)
      .executeTakeFirstOrThrow();
    const sorted = (xs: number[]) => xs.sort((a, b) => a - b);
    return {
      uids: sorted(rows.map((r) => Number(r.uid))),
      unseen: sorted(rows.filter((r) => r.is_read === false).map((r) => Number(r.uid))),
      flagged: sorted(rows.filter((r) => r.is_starred === true).map((r) => Number(r.uid))),
      folder,
    };
  }

  async function expectConverged(path: string) {
    const server = await serverState(path);
    const cache = await cacheState(path);
    expect(cache.uids).toEqual(server.uids);
    expect(cache.unseen).toEqual(server.unseen);
    expect(cache.flagged).toEqual(server.flagged);
    expect(cache.folder.total_count).toBe(server.exists);
    expect(cache.folder.unread_count).toBe(server.unseen.length);
    expect(Number(cache.folder.uid_validity)).toBe(server.uidValidity);
    expect(Number(cache.folder.status_synced_uid_validity)).toBe(server.uidValidity);
    return server;
  }

  beforeAll(async () => {
    const probe = await connect({ user: USER });
    try {
      const bulk = await probe.status(lab.bulkFolder, { messages: true }).catch(() => null);
      if (!bulk || bulk.messages !== lab.bulkCount) await seed({ user: USER });
      else {
        // Reseeding 10 000 messages is slow: reuse them, with the flags an earlier run set cleared.
        await seed({ user: USER, bulk: 0 });
        const lock = await probe.getMailboxLock(lab.bulkFolder);
        try {
          await probe.messageFlagsRemove('1:*', ['\\Seen', '\\Flagged']);
        } finally {
          lock.release();
        }
      }
      for (const f of ['SyncEpoch', 'SyncPrune']) {
        if ((await probe.list()).some((m) => m.path === f)) await probe.mailboxDelete(f);
      }
    } finally {
      await probe.logout().catch(() => {});
    }
    other = await OtherClient.open({ user: USER });
    reader = await connect({ user: USER });
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('sync-lab-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'u3', 'u3@lab.test') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  }, 600_000);

  afterAll(async () => {
    await other?.close();
    await reader?.logout().catch(() => {});
    await pool.end();
  });

  it('lists folders with their roles', async () => {
    const res = await syncFolderList(deps, accountId);
    expect(res).not.toBeNull();
    expect(res?.roles).toMatchObject({
      drafts: 'Drafts',
      sent: 'Sent',
      trash: 'Trash',
      spam: 'Junk',
      archive: 'Archive',
    });
    const paths = (
      await db.selectFrom('folders').select('path').where('account_id', '=', accountId).execute()
    ).map((r) => r.path);
    expect(paths).toEqual(
      expect.arrayContaining(['INBOX', 'Bulk', 'Drafts', 'Sent', 'Trash', 'Junk', 'Archive']),
    );
    // the account's first LIST: not announced
    expect(events).not.toContainEqual({ type: 'folders_synced', accountId });
  });

  it('initial sync of INBOX and of the 10 000 message folder matches the server', async () => {
    const inbox = await syncFolder(deps, accountId, 'INBOX', { ...fast, previews: true });
    expect(inbox).toMatchObject({ complete: true, mode: 'initial', membershipVerified: true });
    await expectConverged('INBOX');
    // the first sync read the previews of its newest rows on its own session, without storing a body
    const previews = await db
      .selectFrom('messages')
      .select(['snippet', 'body_html'])
      .where('account_id', '=', accountId)
      .where('folder', '=', 'INBOX')
      .execute();
    expect(previews.filter((r) => r.snippet).length).toBeGreaterThan(0);
    expect(previews.every((r) => r.body_html === null)).toBe(true);

    events.length = 0;
    const started = performance.now();
    const bulk = await syncFolder(deps, accountId, lab.bulkFolder, fast);
    const ms = Math.round(performance.now() - started);
    console.info(`initial sync of ${lab.bulkCount} messages: ${ms} ms`);
    expect(bulk).toMatchObject({ complete: true, mode: 'initial', inserted: lab.bulkCount, omitted: 0 });
    const server = await expectConverged(lab.bulkFolder);
    expect(server.uids).toHaveLength(lab.bulkCount);
    // A first sync is not news: progress, no new_messages.
    expect(events.some((e) => e.type === 'new_messages')).toBe(false);
    expect(events.filter((e) => e.type === 'backfill_progress').length).toBeGreaterThan(1);
    expect(events).toContainEqual({ type: 'backfill_complete', accountId });

    const again = await syncFolder(deps, accountId, lab.bulkFolder, fast);
    expect(again).toMatchObject({
      complete: true,
      mode: 'incremental',
      inserted: 0,
      deleted: 0,
      flagsChanged: 0,
    });
  }, 600_000);

  it('decodes 8-bit and encoded-word headers into the database', async () => {
    const rows = await db
      .selectFrom('messages')
      .select(['message_id', 'subject', 'from_name', 'from_email', 'to_addresses'])
      .where('account_id', '=', accountId)
      .where('folder', '=', 'INBOX')
      .execute();
    const byId = new Map(rows.map((r) => [r.message_id, r]));
    expect(byId.get('<raw8bit-header@lab.test>')).toMatchObject({
      subject: 'Café résumé (raw 8-bit subject)',
      from_name: 'José García',
      from_email: 'jose@example.test',
    });
    expect(byId.get('<encoded-words@lab.test>')).toMatchObject({
      subject: 'Été 2025 ✓ 日本語 et café',
      from_name: 'François Müller',
      to_addresses: [{ name: 'José García', email: 'jose@example.test' }],
    });
    expect(byId.get('<latin1-body@lab.test>')?.from_name).toBe('André');
  });

  it('converges after another client adds, flags, moves and expunges', async () => {
    await syncFolder(deps, accountId, 'Archive', fast);
    const before = await serverState('INBOX');
    const [a, b, c, d] = before.uids;
    const added = await other.add('INBOX', mail(unique(), 'arrived elsewhere'));
    await other.flag('INBOX', a as number, ['\\Seen', '\\Flagged']);
    await other.flag('INBOX', b as number, ['\\Flagged']);
    const movedTo = await other.move('INBOX', c as number, 'Archive');
    await other.expunge('INBOX', d as number);

    events.length = 0;
    const res = await syncFolder(deps, accountId, 'INBOX', fast);
    expect(res).toMatchObject({ complete: true, mode: 'incremental', inserted: 1, deleted: 2 });
    expect(res.flagsChanged).toBeGreaterThanOrEqual(2);
    const server = await expectConverged('INBOX');
    expect(server.uids).toContain(added);

    const news = events.find((e) => e.type === 'new_messages');
    expect(news).toMatchObject({ accountId, folder: 'INBOX', count: 1, alertCount: 1 });
    expect(news && 'messages' in news && news.messages[0]?.subject).toBe('arrived elsewhere');
    expect(events).toContainEqual({ type: 'flags_synced', accountId });

    await syncFolder(deps, accountId, 'Archive', fast);
    await expectConverged('Archive');
    expect((await cacheState('Archive')).uids).toContain(movedTo);
  });

  it('repairs read state from UNSEEN when flags cannot be read by modseq', async () => {
    const { uids } = await serverState(lab.bulkFolder);
    const oldest = uids[0] as number;
    await other.flag(lab.bulkFolder, oldest, ['\\Seen']);
    // The oldest message is far outside the 50-message flag window.
    const res = await syncFolder(deps, accountId, lab.bulkFolder, { ...fast, trustChangedSince: false });
    expect(res).toMatchObject({ complete: true, flagsChanged: 1 });
    await expectConverged(lab.bulkFolder);
  });

  it('drops the cache and resyncs when UIDVALIDITY changes', async () => {
    const box = await connect({ user: USER });
    try {
      await box.mailboxCreate('SyncEpoch');
      for (let i = 0; i < 3; i++) await box.append('SyncEpoch', mail(unique(), `epoch one ${i}`));
      const first = await syncFolder(deps, accountId, 'SyncEpoch', fast);
      expect(first).toMatchObject({ complete: true, inserted: 3 });

      await box.mailboxDelete('SyncEpoch');
      await box.mailboxCreate('SyncEpoch');
      for (let i = 0; i < 2; i++) await box.append('SyncEpoch', mail(unique(), `epoch two ${i}`));
    } finally {
      await box.logout().catch(() => {});
    }
    const second = await syncFolder(deps, accountId, 'SyncEpoch', fast);
    expect(second).toMatchObject({ complete: true, resetReason: 'uidvalidity-changed', inserted: 2 });
    await expectConverged('SyncEpoch');
    const subjects = (
      await db
        .selectFrom('messages')
        .select('subject')
        .where('account_id', '=', accountId)
        .where('folder', '=', 'SyncEpoch')
        .execute()
    ).map((r) => r.subject);
    expect(subjects.sort()).toEqual(['epoch two 0', 'epoch two 1']);
  });

  it('prunes a folder deleted on the server, with its cached messages', async () => {
    const box = await connect({ user: USER });
    try {
      await box.mailboxCreate('SyncPrune');
      await box.append('SyncPrune', mail(unique(), 'to be pruned'));
      await syncFolderList(deps, accountId);
      await syncFolder(deps, accountId, 'SyncPrune', fast);
      expect((await cacheState('SyncPrune')).uids).toHaveLength(1);
      await box.mailboxDelete('SyncPrune');
    } finally {
      await box.logout().catch(() => {});
    }
    const res = await syncFolderList(deps, accountId);
    expect(res?.pruned).toEqual(['SyncPrune']);
    const left = await db
      .selectFrom('messages')
      .select('id')
      .where('account_id', '=', accountId)
      .where('folder', '=', 'SyncPrune')
      .execute();
    expect(left).toEqual([]);
  });
});
