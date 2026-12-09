import { applyCoreMigrations, createDb } from '@plimail/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FakeMessage, fakeClient } from '../actions/fakeClient.ts';
import type { WithClient } from '../actions/types.ts';
import { learnFromFolders, learnFromMark, markedMessage } from './learn.ts';
import { filterJunk, type JunkFilterDeps } from './screen.ts';
import { createSpamStore } from './store.ts';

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

describe.skipIf(!url)('junk filter (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  const store = createSpamStore(db);
  let userId = '';
  let accountId = '';
  let nextUid = 100;
  let server: ReturnType<typeof fakeClient>;
  let inbox: FakeMessage[];
  let refuse = false;

  const moves = () => server.calls.filter((c) => c.name === 'messageMove');
  const withClient: WithClient = async (_id, fn) => fn(server.client);
  const deps = (o: Partial<JunkFilterDeps> = {}): JunkFilterDeps => ({ db, withClient, log: silent, ...o });

  async function message(
    o: {
      from?: string;
      name?: string;
      subject?: string;
      folder?: string;
      daysAgo?: number;
      starred?: boolean;
    } = {},
  ) {
    const uid = ++nextUid;
    const messageId = `<m${uid}@lab.test>`;
    const from = o.from ?? 'promo@deals.example';
    const subject = o.subject ?? 'Exclusive crypto bonus';
    const date = new Date(Date.now() - (o.daysAgo ?? 0) * 86_400_000).toISOString();
    const r = await pool.query(
      `INSERT INTO messages (account_id, folder, uid, message_id, from_email, from_name, subject, to_addresses,
         date, is_starred)
       VALUES ($1, $2, $3, $4, $5, $6, $7, '[{"name":"Me","email":"me@lab.test"}]', $8, $9)
       RETURNING id`,
      [
        accountId,
        o.folder ?? 'INBOX',
        uid,
        messageId,
        from,
        o.name ?? 'Deals',
        subject,
        date,
        o.starred ?? false,
      ],
    );
    if ((o.folder ?? 'INBOX') === 'INBOX') inbox.push({ uid, messageId, from, subject, date });
    return r.rows[0].id as string;
  }

  const row = async (id: string) =>
    (await pool.query('SELECT folder, uid::int AS uid FROM messages WHERE id = $1', [id])).rows[0];
  const journal = async () =>
    (
      await pool.query(
        'SELECT outcome, message_row_id, overturned_at FROM spam_log WHERE user_id = $1 ORDER BY id',
        [userId],
      )
    ).rows;

  /** Twelve of each kind, marked by the user: enough for the model to speak. */
  async function trainByMarks() {
    for (let i = 0; i < 12; i++) {
      const s = await message({
        from: `promo${i}@deals.example`,
        subject: `Exclusive crypto bonus ${i}`,
        folder: 'Junk',
      });
      const h = await message({
        from: `colleague${i % 3}@work.example`,
        name: 'Colleague',
        subject: `Project notes ${i}`,
        folder: 'Archive',
      });
      for (const [id, label] of [
        [s, 'spam'],
        [h, 'ham'],
      ] as const) {
        const r = await markedMessage(db, userId, id);
        if (!r) throw new Error('row not found');
        await learnFromMark(db, userId, r, label);
      }
    }
  }

  beforeAll(async () => {
    await applyCoreMigrations(db);
    const u = await pool.query(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
      `junk-${Date.now()}-${Math.random()}`,
    ]);
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'j', 'me@lab.test') RETURNING id`,
      [userId],
    );
    accountId = a.rows[0].id;
    for (const [path, use] of [
      ['INBOX', null],
      ['Archive', '\\Archive'],
      ['Junk', '\\Junk'],
    ]) {
      await pool.query('INSERT INTO folders (account_id, path, name, special_use) VALUES ($1, $2, $2, $3)', [
        accountId,
        path,
        use,
      ]);
    }
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM messages WHERE account_id = $1', [accountId]);
    await pool.query('DELETE FROM spam_log WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM contacts WHERE user_id = $1', [userId]);
    await store.forget(userId);
    await store.saveSettings(userId, { enabled: true, threshold: 0.95 });
    inbox = [];
    refuse = false;
    let destUid = 1000;
    server = fakeClient({
      capabilities: ['MOVE', 'UIDPLUS'],
      folders: { INBOX: inbox },
      onMove: (uids, dest) => {
        if (refuse) throw new Error('NO [CANNOT] refused');
        return { path: 'INBOX', destination: dest, uidMap: new Map(uids.map((u) => [u, ++destUid])) };
      },
    });
  });
  afterAll(async () => {
    await db.destroy();
  });

  it('moves new mail the model calls junk to Junk, leaves the rest, and journals the move', async () => {
    await trainByMarks();
    const junk = await message({ from: 'promo77@deals.example', subject: 'Exclusive crypto bonus inside' });
    const work = await message({
      from: 'colleague1@work.example',
      name: 'Colleague',
      subject: 'Project notes',
    });
    const changed = vi.fn();
    const out = await filterJunk(deps({ onFoldersChanged: changed }), accountId, [junk, work]);
    expect(out).toEqual({ remaining: [work], junked: [junk] });
    expect(await row(junk)).toEqual({ folder: 'Junk', uid: 1001 });
    expect(await row(work)).toMatchObject({ folder: 'INBOX' });
    expect(moves()).toHaveLength(1);
    // moved, never deleted or expunged
    expect(server.calls.some((c) => c.name === 'messageDelete')).toBe(false);
    expect(changed).toHaveBeenCalledWith(accountId, ['INBOX', 'Junk']);
    expect(await journal()).toEqual([{ outcome: 'moved', message_row_id: junk, overturned_at: null }]);
  });

  it('does nothing when the user did not turn it on, or below the threshold', async () => {
    await trainByMarks();
    const junk = await message({ from: 'promo77@deals.example', subject: 'Exclusive crypto bonus inside' });
    await store.saveSettings(userId, { enabled: false });
    expect((await filterJunk(deps(), accountId, [junk])).junked).toEqual([]);
    await store.saveSettings(userId, { enabled: true });
    const unsure = await message({ from: 'someone@new.example', name: 'New', subject: 'Hello' });
    expect((await filterJunk(deps(), accountId, [unsure])).junked).toEqual([]);
    expect(moves()).toHaveLength(0);
  });

  it('spares a starred message, a contact, and a sender once marked not spam', async () => {
    await trainByMarks();
    const starred = await message({ from: 'promo80@deals.example', starred: true });
    const contact = await message({ from: 'promo81@deals.example' });
    await pool.query(
      `INSERT INTO address_books (user_id, name) VALUES ($1, 'Mine') ON CONFLICT (user_id, name) DO NOTHING`,
      [userId],
    );
    await pool.query(
      `INSERT INTO contacts (address_book_id, user_id, uid, vcard, etag, display_name, primary_email, is_auto)
       SELECT id, $1, gen_random_uuid()::text, 'BEGIN:VCARD', 'e', 'P', 'Promo81@deals.example', false
       FROM address_books WHERE user_id = $1 AND name = 'Mine'`,
      [userId],
    );
    const old = await message({ from: 'promo82@deals.example', folder: 'Archive' });
    const r = await markedMessage(db, userId, old);
    if (!r) throw new Error('row not found');
    await learnFromMark(db, userId, r, 'ham');
    const forgiven = await message({ from: 'promo82@deals.example' });
    const out = await filterJunk(deps(), accountId, [starred, contact, forgiven]);
    expect(out.junked).toEqual([]);
    expect(moves()).toHaveLength(0);
  });

  it('in read-only mode journals what it would have done and moves nothing', async () => {
    await trainByMarks();
    const junk = await message({ from: 'promo77@deals.example', subject: 'Exclusive crypto bonus inside' });
    const out = await filterJunk(deps({ readOnly: true }), accountId, [junk]);
    expect(out.junked).toEqual([]);
    expect(moves()).toHaveLength(0);
    expect(await row(junk)).toMatchObject({ folder: 'INBOX' });
    expect((await journal()).map((j) => j.outcome)).toEqual(['read_only']);
  });

  it('leaves the message in INBOX when the server refuses the move', async () => {
    await trainByMarks();
    const junk = await message({ from: 'promo77@deals.example', subject: 'Exclusive crypto bonus inside' });
    refuse = true;
    const out = await filterJunk(deps(), accountId, [junk]);
    expect(out).toEqual({ remaining: [junk], junked: [] });
    expect(await row(junk)).toMatchObject({ folder: 'INBOX' });
    expect((await journal()).map((j) => j.outcome)).toEqual(['move_failed']);
  });

  it('a "not spam" mark relearns the message and marks the move undone in the journal', async () => {
    await trainByMarks();
    const junk = await message({ from: 'promo77@deals.example', subject: 'Exclusive crypto bonus inside' });
    await filterJunk(deps(), accountId, [junk]);
    const before = await store.examples(userId);
    const r = await markedMessage(db, userId, junk);
    if (!r) throw new Error('row not found');
    expect(await learnFromMark(db, userId, r, 'ham')).toEqual({ result: 'added', overturned: 1 });
    expect(await store.examples(userId)).toEqual({ spam: before.spam, ham: before.ham + 1 });
    expect((await journal())[0].overturned_at).not.toBeNull();
    // marked spam again: the same example changes sides, its tokens with it
    expect((await learnFromMark(db, userId, r, 'spam')).result).toBe('relabelled');
    expect(await store.examples(userId)).toEqual({ spam: before.spam + 1, ham: before.ham });
    const counts = await pool.query(
      `SELECT spam, ham FROM spam_tokens WHERE user_id = $1 AND token = 'f:promo77@deals.example'`,
      [userId],
    );
    expect(counts.rows).toEqual([{ spam: 1, ham: 0 }]);
    expect((await learnFromMark(db, userId, r, 'spam')).result).toBe('unchanged');
  });

  it('seeds from the folders without overriding a mark', async () => {
    for (let i = 0; i < 3; i++) await message({ from: `promo${i}@deals.example`, folder: 'Junk' });
    await message({ from: 'friend@home.example', subject: 'Lunch', daysAgo: 0 });
    const settled = await message({ from: 'friend@home.example', subject: 'Trip', daysAgo: 10 });
    const marked = await message({ from: 'shop@store.example', subject: 'Sale', daysAgo: 20 });
    const r = await markedMessage(db, userId, marked);
    if (!r) throw new Error('row not found');
    await learnFromMark(db, userId, r, 'spam');
    expect(await learnFromFolders(db, userId)).toEqual({ spam: 3, ham: 1 });
    expect(await store.examples(userId)).toEqual({ spam: 4, ham: 1 });
    const mid = async (id: string) =>
      `mid:${(await pool.query('SELECT message_id FROM messages WHERE id = $1', [id])).rows[0].message_id}`;
    const hams = await pool.query(
      `SELECT key, source FROM spam_training WHERE user_id = $1 AND label = 'ham'`,
      [userId],
    );
    // the recent inbox message is too new to count as wanted mail
    expect(hams.rows).toEqual([{ key: await mid(settled), source: 'folder' }]);
    const kept = await pool.query(`SELECT label, source FROM spam_training WHERE user_id = $1 AND key = $2`, [
      userId,
      await mid(marked),
    ]);
    expect(kept.rows).toEqual([{ label: 'spam', source: 'mark' }]);
    // learning again adds nothing
    expect(await learnFromFolders(db, userId)).toEqual({ spam: 0, ham: 0 });
  });
});
