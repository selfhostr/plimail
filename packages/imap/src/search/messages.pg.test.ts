import { applyCoreMigrations, buildConcurrentIndexes, createDb } from '@plimail/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findPage,
  type MessageSearchOptions,
  planSearch,
  SEARCH_ORDER,
  SearchTimeoutError,
  type SearchWords,
  searchMessageIds,
} from './messages.ts';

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

type Row = {
  subject?: string;
  fromName?: string;
  fromEmail?: string;
  to?: unknown;
  cc?: unknown;
  snippet?: string;
  body?: string | null;
  date?: string | null;
  folder?: string;
  isRead?: boolean;
  isStarred?: boolean;
  hasAttachments?: boolean;
  isDeleted?: boolean;
};

describe.skipIf(!url)('message search (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let userId = '';
  let accountId = '';
  let otherUserAccount = '';
  let disabledAccount = '';
  let uid = 0;
  const ids = new Map<string, string>();

  async function insert(account: string, key: string, r: Row) {
    uid += 1;
    const { rows } = await pool.query(
      `INSERT INTO messages (account_id, uid, folder, subject, from_name, from_email, to_addresses, cc_addresses,
         snippet, body_text, date, is_read, is_starred, has_attachments, is_deleted)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
      [
        account,
        uid,
        r.folder ?? 'INBOX',
        r.subject ?? `filler ${key}`,
        r.fromName ?? 'Nobody',
        r.fromEmail ?? 'nobody@example.net',
        JSON.stringify(r.to ?? []),
        JSON.stringify(r.cc ?? []),
        r.snippet ?? null,
        r.body ?? null,
        r.date === undefined ? new Date(Date.UTC(2026, 0, 1) + uid * 60_000) : r.date,
        r.isRead ?? true,
        r.isStarred ?? false,
        r.hasAttachments ?? false,
        r.isDeleted ?? false,
      ],
    );
    ids.set(key, rows[0].id);
  }

  const search = async (q: string, o: Partial<MessageSearchOptions> = {}) => {
    const found = await searchMessageIds(db, { userId, q, limit: 200, offset: 0, ...o });
    const byId = new Map([...ids].map(([k, v]) => [v, k]));
    return found?.map((id) => byId.get(id) ?? id) ?? null;
  };
  const sorted = async (q: string, o: Partial<MessageSearchOptions> = {}) => (await search(q, o))?.sort();

  beforeAll(async () => {
    await applyCoreMigrations(db);
    await buildConcurrentIndexes(db);
    const user = async (name: string) =>
      (
        await pool.query(
          `INSERT INTO users (username, password_hash) VALUES ($1 || gen_random_uuid(), 'x') RETURNING id`,
          [name],
        )
      ).rows[0].id as string;
    const account = async (owner: string, enabled = true) =>
      (
        await pool.query(
          `INSERT INTO email_accounts (user_id, name, email_address, enabled) VALUES ($1, 'A', 'me@example.org', $2)
           RETURNING id`,
          [owner, enabled],
        )
      ).rows[0].id as string;
    userId = await user('search-');
    accountId = await account(userId);
    disabledAccount = await account(userId, false);
    otherUserAccount = await account(await user('search-other-'));
    await pool.query(
      `INSERT INTO folders (account_id, path, name, special_use) VALUES ($1, 'Trash', 'Trash', '\\Trash')`,
      [accountId],
    );

    await insert(accountId, 'accents', { subject: 'Réunion des élèves', body: 'Le délégué de classe' });
    await insert(accountId, 'plain-eleve', { subject: 'ELEVE upper case, no accent' });
    await insert(accountId, 'zh', { body: '今天的天气很好，我们明天开会讨论预算。' });
    await insert(accountId, 'ja', { snippet: '明日の会議は十時からです' });
    await insert(accountId, 'long', { body: `${'filler words '.repeat(3000)}needleword` });
    await insert(accountId, 'alice', {
      fromName: 'Alice Martin',
      fromEmail: 'Alice.Martin@Example.COM',
      subject: 'Lunch',
    });
    await insert(accountId, 'bob-rcpt', {
      to: [{ name: 'Bob Dylan', email: 'bob@corp.example.org' }],
      cc: [{ name: 'Zoë Kravitz', email: 'zoe@band.example' }],
    });
    await insert(accountId, 'weird-rcpt', { to: { not: 'an array' }, cc: ['just a string'] });
    await insert(accountId, 'john', { fromName: 'John Smith', fromEmail: 'js@acme.example' });
    await insert(accountId, 'johnny', { fromName: 'Johnny Smithers', fromEmail: 'johnny@acme.example' });
    await insert(accountId, 'invoice', { body: 'Please find the invoice attached.', hasAttachments: true });
    await insert(accountId, 'invoices-subject', { subject: 'Invoices for March' });
    await insert(accountId, 'phrase', { body: 'the monthly report is late' });
    await insert(accountId, 'words', { body: 'a report, monthly or not' });
    await insert(accountId, 'percent', { subject: 'I am 100% sure' });
    await insert(accountId, 'no-percent', { subject: 'I am 1000 sure' });
    await insert(accountId, 'underscore', { subject: 'file a_b.txt' });
    await insert(accountId, 'no-underscore', { subject: 'file axb.txt' });
    await insert(accountId, 'backslash', { subject: 'path C:\\temp\\x' });
    await insert(accountId, 'quote', { subject: `it's "quoted"` });
    await insert(accountId, 'unread', { subject: 'status unread one', isRead: false });
    await insert(accountId, 'read', { subject: 'status read one', isRead: true, isStarred: true });
    await insert(accountId, 'old', { subject: 'dated old', date: '2020-05-01T10:00:00Z' });
    await insert(accountId, 'new', { subject: 'dated new', date: '2026-06-01T10:00:00Z' });
    await insert(accountId, 'trashed', { subject: 'secretword in trash', folder: 'Trash' });
    await insert(accountId, 'archived', { subject: 'secretword archived', folder: 'Archive' });
    await insert(accountId, 'deleted', { subject: 'secretword deleted', isDeleted: true });
    await insert(otherUserAccount, 'other-user', { subject: 'secretword of someone else' });
    await insert(disabledAccount, 'disabled', { subject: 'secretword in a disabled account' });
    // pagination: same date for many, and rows with no date at all
    for (let i = 0; i < 23; i++) {
      await insert(accountId, `page-${i}`, {
        subject: `pagetest ${i}`,
        date: i % 5 === 0 ? null : '2025-01-01T00:00:00Z',
      });
    }
  });

  afterAll(async () => {
    await pool.query('DELETE FROM users WHERE username LIKE $1', ['search-%']);
    await db.destroy();
  });

  it('ignores case and accents, both ways', async () => {
    expect(await sorted('eleve')).toEqual(['accents', 'plain-eleve']);
    // the plural also finds the singular, through its stem
    expect(await sorted('ÉLÈVES')).toEqual(['accents', 'plain-eleve']);
    expect(await sorted('delegue')).toEqual(['accents']);
    expect(await sorted('reunion')).toEqual(['accents']);
  });

  it('finds Chinese and Japanese words inside sentences with no spaces', async () => {
    expect(await sorted('天气')).toEqual(['zh']);
    expect(await sorted('预算')).toEqual(['zh']);
    expect(await sorted('会議')).toEqual(['ja']);
    expect(await sorted('十時から')).toEqual(['ja']);
  });

  it('finds a word far into a long body', async () => {
    expect(await sorted('needleword')).toEqual(['long']);
  });

  it('finds addresses and domains as typed, whatever their case', async () => {
    expect(await sorted('alice.martin@example.com')).toEqual(['alice']);
    expect(await sorted('example.com')).toEqual(['alice']);
    expect(await sorted('from:example.com')).toEqual(['alice']);
    expect(await sorted('to:bob@corp.example.org')).toEqual(['bob-rcpt']);
    expect(await sorted('to:corp.example')).toEqual(['bob-rcpt']);
    // To and Cc, names and addresses, accents folded
    expect(await sorted('to:zoe')).toEqual(['bob-rcpt']);
    expect(await sorted('to:"bob dylan"')).toEqual(['bob-rcpt']);
  });

  it('handles operators, quotes and negation like the old backend', async () => {
    expect(await sorted('from:"john smith"')).toEqual(['john']);
    expect(await sorted('from:smith')).toEqual(['john', 'johnny']);
    expect(await sorted('from:acme -from:johnny')).toEqual(['john']);
    expect(await sorted('subject:lunch')).toEqual(['alice']);
    expect(await sorted('has:attachment invoice')).toEqual(['invoice']);
    expect(await sorted('status is:unread')).toEqual(['unread']);
    expect(await sorted('status is:starred')).toEqual(['read']);
    expect(await sorted('status -is:unread')).toEqual(['read']);
    expect(await sorted('dated after:2025-01-01')).toEqual(['new']);
    expect(await sorted('dated before:2025-01-01')).toEqual(['old']);
    expect(await sorted('dated before:not-a-date')).toEqual(['new', 'old']);
    // a quoted phrase is one piece of text; words are found anywhere
    expect(await sorted('"monthly report"')).toEqual(['phrase']);
    expect(await sorted('monthly report')).toEqual(['phrase', 'words']);
    expect(await sorted('report -"monthly report"')).toEqual(['words']);
  });

  it('matches English words by their stem too', async () => {
    expect(await sorted('invoices')).toEqual(['invoice', 'invoices-subject']);
  });

  it('takes special characters literally, never as SQL or LIKE syntax', async () => {
    expect(await sorted('100%')).toEqual(['percent']);
    expect(await sorted('a_b')).toEqual(['underscore']);
    expect(await sorted('C:\\temp')).toEqual(['backslash']);
    expect(await sorted(`it's`)).toEqual(['quote']);
    expect(await sorted(`subject:"it's"`)).toEqual(['quote']);
    expect(await search(`'; DROP TABLE messages; --`)).toEqual([]);
    expect(await search(`x' OR '1'='1`)).toEqual([]);
    expect(await search('%%')).toEqual([]);
    expect(await search('in:inbox')).toEqual([]);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM messages WHERE account_id = $1', [
      accountId,
    ]);
    expect(rows[0].n).toBeGreaterThan(40);
  });

  it('pages in a stable order, newest first and undated last, without overlap or gap', async () => {
    const all = await search('pagetest');
    expect(all).toHaveLength(23);
    expect(all?.slice(-5).every((k) => [0, 5, 10, 15, 20].includes(Number(k.slice(5))))).toBe(true);
    const pages: string[] = [];
    for (let offset = 0; offset < 30; offset += 4)
      pages.push(...((await search('pagetest', { limit: 4, offset })) ?? []));
    expect(pages).toEqual(all);
    expect(await search('pagetest')).toEqual(all);
  });

  it("never returns another user's mail, a disabled account's or a deleted row", async () => {
    expect(await sorted('secretword')).toEqual(['archived']);
    expect(await sorted('secretword', { accountId: otherUserAccount })).toEqual(['archived']);
    expect(await sorted('secretword', { accountId: disabledAccount })).toEqual(['archived']);
    expect(await sorted('secretword in:trash')).toEqual(['trashed']);
    expect(await sorted('secretword', { folder: 'Archive' })).toEqual(['archived']);
    expect(await sorted('secretword in:all', { folder: 'INBOX' })).toEqual(['archived']);
    expect(
      await searchMessageIds(db, { userId: otherUserAccount, q: 'secretword', limit: 10, offset: 0 }),
    ).toBe(null);
  });

  it('gives up with SearchTimeoutError when Postgres takes too long', async () => {
    const blocker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE messages IN ACCESS EXCLUSIVE MODE');
      await expect(search('anything', { timeoutMs: 300 })).rejects.toBeInstanceOf(SearchTimeoutError);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
  });

  it('builds the indexes once, and rebuilds one left invalid by a crash', async () => {
    expect(await buildConcurrentIndexes(db)).toEqual([]);
    // what a crashed or failed CREATE INDEX CONCURRENTLY leaves behind: an INVALID index of that name
    await pool.query('DROP INDEX idx_messages_search_order');
    await expect(
      pool.query('CREATE UNIQUE INDEX CONCURRENTLY idx_messages_search_order ON messages (is_deleted)'),
    ).rejects.toThrow();
    expect(await buildConcurrentIndexes(db)).toEqual(['idx_messages_search_order']);
    const { rows } = await pool.query(
      `SELECT indisvalid FROM pg_index WHERE indexrelid = 'idx_messages_search_order'::regclass`,
    );
    expect(rows[0].indisvalid).toBe(true);
  });

  it('a page found the short way is the page of the whole search, for rare and common words, on every page', async () => {
    const mine = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address)
       SELECT id, 'B', 'b@example.org' FROM users WHERE username LIKE 'search-other-%' LIMIT 1 RETURNING id, user_id`,
    );
    const { id: account, user_id: owner } = mine.rows[0];
    // 'common' in most, 'every7' in one of seven, 'old' only in the oldest, 'rare' in three; dates tie and miss
    await pool.query(
      `INSERT INTO messages (account_id, uid, folder, subject, from_name, to_addresses, body_text, date, is_read, is_starred, has_attachments, is_deleted)
       SELECT $1, g, CASE WHEN g % 5 = 0 THEN 'Archive' ELSE 'INBOX' END, 'mail ' || g,
         'sender' || g % 9, jsonb_build_array(jsonb_build_object('email', 'reader' || g % 60 || '@example.org')),
         concat_ws(' ', CASE WHEN g % 10 <> 0 THEN 'common' END, CASE WHEN g % 7 = 0 THEN 'every7' END,
           CASE WHEN g > 550 THEN 'oldword' END, CASE WHEN g IN (3, 300, 599) THEN 'rareword' END),
         CASE WHEN g % 97 = 0 THEN NULL ELSE '2026-01-01'::timestamptz - (g / 3) * interval '1 hour' END,
         g % 2 = 0, false, false, g % 50 = 0
       FROM generate_series(1, 600) g`,
      [account],
    );
    await pool.query('ANALYZE messages');
    const short = { few: 0, walk: 0 };
    for (const q of [
      'common',
      'every7',
      'oldword',
      'rareword',
      'common every7',
      'common -every7',
      'common is:unread',
      'co',
      'common in:archive',
      'nothinghasthis',
      '"common every7"',
      'common from:sender3',
      'common to:reader5',
      'rareword to:reader5',
      'common subject:mail',
    ]) {
      const plan = await planSearch(db, { userId: owner, accountId: account, q });
      if (plan.kind !== 'ready' || !plan.words) throw new Error(q);
      for (const [limit, offset] of [
        [10, 0],
        [10, 10],
        [50, 0],
        [50, 100],
        [200, 400],
      ] as const) {
        const { rows } = await sql<{ id: string }>`SELECT m.id FROM messages m WHERE ${plan.where}
          ORDER BY ${SEARCH_ORDER} LIMIT ${limit} OFFSET ${offset}`.execute(db);
        // 60 mails looked at first; then few mails with the word are all read, or the newest are walked
        for (const [way, few] of [
          ['few', 1_000],
          ['walk', 5],
        ] as const) {
          const found = await db
            .transaction()
            .execute((trx) =>
              findPage(trx, async () => {}, plan.words as SearchWords, limit, offset, 60, few),
            );
          if (found === null) continue;
          short[way]++;
          expect(found, `${q} ${limit}/${offset} ${way}`).toEqual(rows.map((r) => r.id));
        }
      }
    }
    // each way was taken, or this compares nothing
    expect(short.few).toBeGreaterThanOrEqual(15);
    expect(short.walk).toBeGreaterThanOrEqual(10);
  });

  it('a common word among few mails starts from the few, and gives the same page', async () => {
    const { rows: made } = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address)
       SELECT id, 'S', 's@example.org' FROM users WHERE username LIKE 'search-other-%' LIMIT 1 RETURNING id, user_id`,
    );
    const { id: account, user_id: owner } = made[0];
    // 'common' in nine of ten; one mail in 40 starred, one in 50 in Clients, the starred of the oldest third are dense
    await pool.query(
      `INSERT INTO messages (account_id, uid, folder, subject, from_name, body_text, date, is_read, is_starred, has_attachments, is_deleted)
       SELECT $1, g, CASE WHEN g % 50 = 0 THEN 'Clients' ELSE 'INBOX' END, 'mail ' || g, 'sender' || g % 90,
         CASE WHEN g % 10 <> 0 THEN 'common' ELSE 'other' END || CASE WHEN g % 1000 = 1 THEN ' rareword' ELSE '' END,
         CASE WHEN g % 97 = 0 THEN NULL ELSE '2026-01-01'::timestamptz - (g / 3) * interval '1 hour' END,
         g % 2 = 0, g % 40 = 1 OR g > 3000 AND g % 4 = 1, false, g % 60 = 0
       FROM generate_series(1, 4000) g`,
      [account],
    );
    await pool.query('ANALYZE messages');
    let taken = 0;
    for (const q of [
      'common is:starred',
      'common in:clients',
      'common from:sender17',
      'common subject:"mail 39"',
      'common is:starred is:unread',
      'common is:starred before:2025-12-20',
      'common -other is:starred',
      'common to:nobody',
      'rareword is:starred',
      'common is:starred in:clients',
    ]) {
      const plan = await planSearch(db, { userId: owner, accountId: account, q });
      if (plan.kind !== 'ready' || !plan.words) throw new Error(q);
      for (const [limit, offset] of [
        [10, 0],
        [50, 0],
        [50, 50],
        [200, 200],
      ] as const) {
        const { rows } = await sql<{ id: string }>`SELECT m.id FROM messages m WHERE ${plan.where}
          ORDER BY ${SEARCH_ORDER} LIMIT ${limit} OFFSET ${offset}`.execute(db);
        const found = await db
          .transaction()
          .execute((trx) => findPage(trx, async () => {}, plan.words as SearchWords, limit, offset, 60, 5));
        if (found === null) continue;
        taken++;
        expect(found, `${q} ${limit}/${offset}`).toEqual(rows.map((r) => r.id));
      }
    }
    // is:starred, in:, from:, subject: and their mixes; never to: nor a word left out
    expect(taken).toBeGreaterThanOrEqual(24);
    const costly = await planSearch(db, { userId: owner, accountId: account, q: 'common to:nobody' });
    expect(costly.kind === 'ready' && costly.words?.cheap).toBe(false);
  });

  it('finds the same recipients with and without their index', async () => {
    const { rows: made } = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address)
       SELECT id, 'R', 'r@example.org' FROM users WHERE username LIKE 'search-other-%' LIMIT 1 RETURNING id, user_id`,
    );
    const { id: account, user_id: owner } = made[0];
    await pool.query(
      `INSERT INTO messages (account_id, uid, folder, subject, body_text, to_addresses, cc_addresses, date)
       SELECT $1, g, 'INBOX', 'mail ' || g, 'common', jsonb_build_array(jsonb_build_object('name',
           CASE WHEN g % 100 = 0 THEN 'Léa Dupré' ELSE 'Person ' || g END, 'email', 'p' || g || '@example.org')),
         CASE WHEN g % 150 = 0 THEN '[{"name":"Copy","email":"Lea@Client.test"}]'::jsonb END,
         '2026-01-01'::timestamptz - g * interval '1 hour' FROM generate_series(1, 3000) g`,
      [account],
    );
    await pool.query('ANALYZE messages');
    const all = [
      'to:lea',
      'to:dupre',
      'to:lea@client.test',
      'to:"léa dupré"',
      'common to:lea',
      'to:p2999@',
      '-to:lea',
      'to:nobodyhere',
    ];
    const ask = async (trx: typeof db) => {
      const out: string[][] = [];
      for (const q of all) {
        const plan = await planSearch(trx, { userId: owner, accountId: account, q });
        if (plan.kind !== 'ready') throw new Error(q);
        const { rows } = await sql<{ id: string }>`SELECT m.id FROM messages m WHERE ${plan.where}
          ORDER BY ${SEARCH_ORDER} LIMIT 50`.execute(trx);
        out.push(rows.map((r) => r.id));
      }
      return out;
    };
    const plan = await planSearch(db, { userId: owner, accountId: account, q: 'to:lea@client.test' });
    if (plan.kind !== 'ready') throw new Error('no plan');
    let withIt: string[][] = [];
    let without: string[][] = [];
    await db
      .transaction()
      .execute(async (trx) => {
        // so few mails would be read one by one: folding their recipients is made to look as dear as it is on many
        await sql`SELECT set_config('cpu_operator_cost', '0.1', true)`.execute(trx);
        const { rows: explained } = await sql<{ 'QUERY PLAN': string }>`
          EXPLAIN SELECT m.id FROM messages m WHERE ${plan.where}`.execute(trx);
        expect(explained.map((r) => r['QUERY PLAN']).join()).toContain('idx_messages_search_recipients');
        withIt = await ask(trx);
        await sql`DROP INDEX idx_messages_search_recipients`.execute(trx);
        without = await ask(trx);
        throw new Error('put it back');
      })
      .catch((err: Error) => expect(err.message).toBe('put it back'));
    expect(withIt).toEqual(without);
    expect(withIt.map((ids) => ids.length)).toEqual([40, 30, 20, 30, 40, 1, 50, 0]);
  });

  it('asks nothing of the text index for one or two letters, which it cannot look up, and finds the same', async () => {
    const found = await db.transaction().execute(async (trx) => {
      // the index is taken wherever it can be: every other way looks far too dear
      await sql`SELECT set_config('enable_seqscan', 'off', true), set_config('enable_indexscan', 'off', true),
        set_config('cpu_operator_cost', '1', true)`.execute(trx);
      const uses = async (q: string) => {
        const plan = await planSearch(trx, { userId, q });
        if (plan.kind !== 'ready') throw new Error(q);
        const { rows } = await sql<{ 'QUERY PLAN': string }>`
          EXPLAIN SELECT m.id FROM messages m WHERE ${plan.where}`.execute(trx);
        return rows.some((r) => r['QUERY PLAN'].includes('idx_messages_search_trgm'));
      };
      const out: Record<string, boolean> = {};
      for (const q of ['xq', 'éà', '会议', 'xqr', 'xq lunch']) out[q] = await uses(q);
      return out;
    });
    expect(found).toEqual({ xq: false, éà: false, 会议: false, xqr: true, 'xq lunch': true });
    // as a plain look at each mail finds them
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM messages WHERE account_id = $1 AND NOT is_deleted AND folder <> 'Trash'
        AND public.plimail_search_text(subject, from_name, from_email, snippet, body_text) LIKE '%le%'`,
      [accountId],
    );
    expect((await search('le'))?.length).toBe(rows[0].n);
  });
});
