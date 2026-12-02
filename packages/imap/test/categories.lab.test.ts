import { createDb } from '@plimail/core';
import { connect, labUser, OtherClient } from '@plimail/lab';
import type { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyRulesToNewMessages,
  CategorySettingsCache,
  MovedRowCarry,
  movedRowState,
  type SyncDeps,
  syncFolder,
  syncFolderList,
  type WithClient,
} from '../src/index.ts';

// u4, in two folders this file creates and deletes. Needs a disposable PostgreSQL with the schema.
const lease = labUser('categories');
const USER = lease.user;
afterAll(() => lease.dispose());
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

const fast = { backfill: { batchSize: 100, batchDelayMs: 0, errorDelayMs: 0, batchesPerConn: 15 } };

const mail = (messageId: string, from: string, ...extra: string[]) =>
  [
    `Message-ID: ${messageId}`,
    `From: ${from}`,
    'To: u4@lab.test',
    `Subject: categories ${messageId}`,
    'Date: Tue, 01 Dec 2026 10:00:00 +0000',
    ...extra,
    '',
    'body',
    '',
  ].join('\r\n');

describe.skipIf(!url)('categories on Dovecot', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const token = `cat${Date.now()}`;
  const FOLDER = `CatLab-${token}`;
  const FILED = `CatLab-${token}-filed`;
  const carry = new MovedRowCarry();
  const deps: SyncDeps = {
    db,
    withClient,
    log: silent,
    emit: () => {},
    categories: {
      classifier: (id) => new CategorySettingsCache(db).classifier(id),
      take: (...args) => carry.take(...args),
    },
  };
  let accountId = '';
  let userId = '';
  let other: OtherClient;
  let admin: ImapFlow;

  const categories = async (folder: string) =>
    Object.fromEntries(
      (
        await pool.query('SELECT message_id, category FROM messages WHERE account_id = $1 AND folder = $2', [
          accountId,
          folder,
        ])
      ).rows.map((r) => [r.message_id, r.category]),
    );

  beforeAll(async () => {
    admin = await connect({ user: USER });
    await admin.mailboxCreate(FOLDER);
    await admin.mailboxCreate(FILED);
    other = await OtherClient.open({ user: USER });
    const u = await pool.query(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
      `categories-lab-${token}`,
    ]);
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address, categorization_enabled)
       VALUES ($1, 'u4', 'u4@lab.test', true) RETURNING id`,
      [userId],
    );
    accountId = a.rows[0].id;
    await pool.query(
      `INSERT INTO category_list_sources (user_id, source_type, value) VALUES ($1, 'manual', 'pals.lab.test')`,
      [userId],
    );
    await syncFolderList(deps, accountId);
    for (const path of ['INBOX', FOLDER, FILED]) await syncFolder(deps, accountId, path, fast);
  });
  afterAll(async () => {
    await other?.close();
    for (const path of [FILED, FOLDER]) await admin?.mailboxDelete(path).catch(() => {});
    await admin?.logout().catch(() => {});
    await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    await db.destroy();
  });

  it('files the messages of a folder in their categories as the sync writes them', async () => {
    await other.add(
      FOLDER,
      mail(`<news-${token}@lab.test>`, 'News <news@shop.lab.test>', `List-Id: <${token}.lab.test>`),
    );
    await other.add(FOLDER, mail(`<bot-${token}@lab.test>`, 'Bank <no-reply@bank.lab.test>'));
    await other.add(FOLDER, mail(`<pal-${token}@lab.test>`, 'Pal <pal@pals.lab.test>', 'Precedence: bulk'));
    await other.add(FOLDER, mail(`<ann-${token}@lab.test>`, 'Ann <ann@people.lab.test>'));
    await syncFolder(deps, accountId, FOLDER, fast);
    expect(await categories(FOLDER)).toEqual({
      [`<news-${token}@lab.test>`]: 'newsletter',
      [`<bot-${token}@lab.test>`]: 'automated',
      [`<pal-${token}@lab.test>`]: 'social',
      [`<ann-${token}@lab.test>`]: null,
    });
  });

  it('gives a message moved without a known UID its chosen category back when its new folder is synced', async () => {
    const messageId = `<news-${token}@lab.test>`;
    const row = (
      await pool.query(
        `SELECT id, uid::int AS uid FROM messages WHERE account_id = $1 AND folder = $2 AND message_id = $3`,
        [accountId, FOLDER, messageId],
      )
    ).rows[0];
    await pool.query(`UPDATE messages SET category = 'primary' WHERE id = $1`, [row.id]);
    // As a move whose COPYUID is missing: the row is dropped, its state kept, and the server moves the message.
    carry.remember(FILED, await movedRowState(db, accountId, FOLDER, [row.uid]));
    await pool.query('DELETE FROM messages WHERE id = $1', [row.id]);
    await other.move(FOLDER, row.uid, FILED);

    const res = await syncFolder(deps, accountId, FILED, fast);
    expect(await categories(FILED)).toEqual({ [messageId]: 'primary' });
    // Taken by the sync, which did not count it as new mail.
    expect(res.insertedIds).toEqual([]);
    expect(carry.size).toBe(0);
  });

  it('a set_category rule keeps its category on the row it moves to the destination UID', async () => {
    await pool.query(`INSERT INTO inbox_rules (user_id, conditions, actions) VALUES ($1, $2, $3)`, [
      userId,
      JSON.stringify([{ field: 'subject', operator: 'contains', value: `rule-${token}` }]),
      JSON.stringify([
        { type: 'set_category', value: 'promotion' },
        { type: 'move', value: FILED },
      ]),
    ]);
    const messageId = `<rule-${token}@lab.test>`;
    await other.add(
      'INBOX',
      mail(messageId, 'Shop <shop@shop.lab.test>', 'List-Id: <shop.lab.test>').replace(
        `Subject: categories ${messageId}`,
        `Subject: rule-${token}`,
      ),
    );
    const sync = await syncFolder(deps, accountId, 'INBOX', fast);
    expect(sync.mode).toBe('incremental');
    const fresh = await pool.query(
      `SELECT id, category FROM messages WHERE account_id = $1 AND folder = 'INBOX' AND message_id = $2`,
      [accountId, messageId],
    );
    // The ingest classifier's verdict, which the rule then overrides.
    expect(fresh.rows[0].category).toBe('newsletter');
    await applyRulesToNewMessages({ db, withClient, log: silent, carry }, accountId, 'INBOX', [
      { id: fresh.rows[0].id },
    ]);
    const moved = await pool.query(`SELECT folder, category FROM messages WHERE id = $1`, [fresh.rows[0].id]);
    expect(moved.rows[0]).toEqual({ folder: FILED, category: 'promotion' });

    // A later sync of the destination finds the same message at the same UID and keeps the rule's choice.
    await syncFolder(deps, accountId, FILED, fast);
    expect((await categories(FILED))[messageId]).toBe('promotion');
  });
});
