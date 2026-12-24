// The read queries must keep answering exactly what they answered before they were rewritten for speed
// (Postgres plans, see test/perf/README.md). Each block runs the current code and a verbatim copy of the
// earlier SQL on the same small, awkward data set (ties, drafts, copies across folders, threads across
// accounts, snoozed rows) and compares the answers.
import { type RawBuilder, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  CONTACT_PHOTO,
  LIST_EXTRA,
  type ListOptions,
  listMessages,
  ROW_COLUMNS,
  SNOOZED_FOLDER,
} from './lists.ts';
import { searchMessages } from './search.ts';
import { IS_DRAFT, NOT_PLACEHOLDER } from './store.ts';

const USER = '00000000-0000-4000-8000-000000000001';
const A1 = '00000000-0000-4000-8000-0000000000a1';
const A2 = '00000000-0000-4000-8000-0000000000a2';

let t: TestDb;

type Msg = {
  acc?: string;
  folder?: string;
  n: number;
  mid?: string | null;
  thread?: string | null;
  subject?: string;
  body?: string;
  read?: boolean;
  star?: boolean;
  del?: boolean;
  draft?: boolean;
  min?: number;
};

async function insert(m: Msg) {
  const mid = m.mid === undefined ? `<m${m.n}@x>` : m.mid;
  await t.pool.query(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_name, from_email, date, snippet,
       body_text, is_read, is_starred, is_deleted, flags, thread_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now() - ($8 || ' minutes')::interval, $9, $10, $11, $12, $13, $14::jsonb, $15)`,
    [
      m.acc ?? A1,
      m.n,
      m.folder ?? 'INBOX',
      mid,
      m.subject ?? `Subject ${m.n % 7}`,
      `Sender ${m.n % 5}`,
      `s${m.n % 5}@example.org`,
      String(m.min ?? m.n * 3),
      `snippet ${m.n}`,
      m.body ?? `plain body ${m.n}`,
      m.read ?? m.n % 3 === 0,
      m.star ?? m.n % 11 === 0,
      m.del ?? false,
      m.draft ? '["\\\\Draft"]' : '[]',
      m.thread === undefined ? null : m.thread,
    ],
  );
}

beforeAll(async () => {
  t = await createTestDb();
  const q = (text: string, v: unknown[] = []) => t.pool.query(text, v);
  await q(`INSERT INTO users (id, username) VALUES ($1, 'perf')`, [USER]);
  await q(
    `INSERT INTO email_accounts (id, user_id, name, email_address, sort_order) VALUES ($1,$3,'One','one@x.org',1), ($2,$3,'Two','two@x.org',2)`,
    [A1, A2, USER],
  );
  for (const acc of [A1, A2]) {
    for (const [path, su] of [
      ['INBOX', null],
      ['Sent', '\\Sent'],
      ['Drafts', '\\Drafts'],
      ['Archive', '\\Archive'],
    ]) {
      await q(
        `INSERT INTO folders (account_id, path, name, delimiter, special_use, total_count, unread_count) VALUES ($1,$2,$2,'/',$3, 7, 3)`,
        [acc, path, su],
      );
    }
  }
  let n = 1;
  // 24 threads of 1 to 4 messages: INBOX, a Sent reply, an Archive copy of the same email, a draft, a deleted one.
  for (let th = 0; th < 24; th++) {
    const key = `th-${th}`;
    await insert({ n: n++, thread: key, min: th * 10 });
    if (th % 2 === 0) await insert({ n: n++, thread: key, folder: 'Sent', min: th * 10 - 1 });
    if (th % 3 === 0)
      await insert({ n: n++, thread: key, folder: 'Archive', mid: `<m${n - 3}@x>`, min: th * 10 });
    if (th % 4 === 0) await insert({ n: n++, thread: key, folder: 'Drafts', draft: true, min: th * 10 - 2 });
    if (th % 5 === 0) await insert({ n: n++, thread: key, del: true, min: th * 10 + 1 });
    if (th % 6 === 0) await insert({ n: n++, thread: key, acc: A2, min: th * 10 + 2 });
  }
  // Rows without a thread id (their own thread), without Message-ID, with equal dates, placeholders.
  for (let i = 0; i < 6; i++) await insert({ n: n++, thread: null, min: 500 });
  await insert({ n: n++, thread: 'th-nomid', mid: null, min: 520 });
  await insert({ n: n++, thread: 'th-nomid', mid: null, min: 521 });
  await q(
    `INSERT INTO messages (account_id, uid, folder, subject, snippet) VALUES ($1, 9999, 'INBOX', NULL, '')`,
    [A1],
  );
  for (let i = 0; i < 8; i++) await insert({ n: n++, acc: A2, thread: `th-b${i % 4}`, min: 600 + i });
  // Search targets.
  await insert({ n: n++, subject: 'Quarterly budget', body: 'nothing here', min: 700 });
  await insert({ n: n++, body: 'the roadmap covers budgets and holidays', min: 701 });
  await insert({ n: n++, body: 'the and of to', min: 702 });
  await insert({ n: n++, body: 'xylophone', min: 703, folder: 'Archive' });
  // Snoozed: a row in the Snoozed folder, one left in INBOX, one in Archive of the other account.
  await q(`INSERT INTO folders (account_id, path, name, delimiter) VALUES ($1,'Snoozed','Snoozed','/')`, [
    A1,
  ]);
  await insert({ n: n++, folder: 'Snoozed', mid: '<snz1@x>', min: 800 });
  await insert({ n: n++, mid: '<snz2@x>', min: 801 });
  await insert({ n: n++, acc: A2, folder: 'Archive', mid: '<snz3@x>', min: 802 });
  await insert({ n: n++, folder: 'Snoozed', mid: '<snz4@x>', min: 803, del: true });
  const snz = (acc: string, mid: string, orig: string, snoozed: string, h: number) =>
    q(
      `INSERT INTO snoozed_messages (user_id, account_id, message_id_header, original_folder, snooze_until, snoozed_folder)
       VALUES ($1,$2,$3,$4, now() + ($5 || ' hours')::interval, $6)`,
      [USER, acc, mid, orig, String(h), snoozed],
    );
  await snz(A1, '<snz1@x>', 'INBOX', 'Snoozed', 5);
  await snz(A1, '<snz2@x>', 'INBOX', 'INBOX', 2);
  await snz(A2, '<snz3@x>', 'Archive', 'Archive', 9);
  await snz(A1, '<ghost@x>', 'INBOX', 'INBOX', 1); // no such message
  await q('ANALYZE');
}, 120_000);

afterAll(() => t?.close());

const base: ListOptions = {
  userId: USER,
  folder: 'INBOX',
  limit: 5,
  offset: 0,
  unreadOnly: false,
  threaded: false,
  sort: 'date',
  dir: 'desc',
  starredFirst: false,
};

// ── Earlier SQL, verbatim ─────────────────────────────────────────────────────────────────────

const legacyOrder = (o: ListOptions): RawBuilder<unknown> => {
  const SENDER = sql`nullif(lower(coalesce(nullif(m.from_name, ''), m.from_email)), '')`;
  const SUBJECT = sql`nullif(m.normalized_subject, '')`;
  const dir = o.dir === 'asc' ? sql`ASC` : sql`DESC`;
  const keys: RawBuilder<unknown>[] = [];
  if (o.starredFirst) keys.push(sql`bool_or(coalesce(m.is_starred, false)) DESC`);
  if (o.sort === 'from' || o.sort === 'subject') {
    const col = o.sort === 'from' ? SENDER : SUBJECT;
    keys.push(sql`(array_agg(${col} ORDER BY m.date ASC, m.id))[1] ${dir} NULLS LAST`);
    keys.push(sql`max(m.date) DESC`);
  } else keys.push(sql`max(m.date) ${dir}`);
  keys.push(sql`m.thread_key`);
  return sql.join(keys);
};

async function legacyThreaded(o: ListOptions, accountId: string | null) {
  const ids = accountId ? [accountId] : [A1, A2];
  const conds: RawBuilder<unknown>[] = [sql`m.is_deleted = false`];
  if (accountId) conds.push(sql`m.account_id = ${accountId}`, sql`m.folder = ${o.folder}`);
  else conds.push(sql`m.account_id = ANY(${ids}::uuid[])`, sql`m.folder = 'INBOX'`);
  if (o.unreadOnly) conds.push(sql`m.is_read = false`);
  conds.push(NOT_PLACEHOLDER);
  const where = sql.join(conds, sql` AND `);
  const order = legacyOrder(o);
  const { rows } = await sql<Record<string, unknown>>`
    WITH page AS (
      SELECT m.thread_key AS tk,
             count(*) FILTER (WHERE m.is_starred)::int AS starred,
             row_number() OVER (ORDER BY ${order}) AS pos
      FROM messages m WHERE ${where}
      GROUP BY m.thread_key
      ORDER BY ${order}
      LIMIT ${o.limit} OFFSET ${o.offset}
    ),
    listed AS MATERIALIZED (
      SELECT DISTINCT ON (m.account_id, m.thread_key, coalesce(m.message_id, m.id::text))
             ${ROW_COLUMNS}, ${LIST_EXTRA}, m.thread_key, ${CONTACT_PHOTO} AS has_contact_photo
      FROM messages m JOIN email_accounts a ON a.id = m.account_id
      WHERE ${where} AND m.thread_key IN (SELECT tk FROM page)
      ORDER BY m.account_id, m.thread_key, coalesce(m.message_id, m.id::text), (m.folder <> 'INBOX'), m.date ASC
    ),
    totals AS (
      SELECT m.thread_key AS tk, count(DISTINCT (m.account_id, m.message_id))::int AS n
      FROM messages m
      WHERE m.account_id = ANY(${ids}::uuid[]) AND m.is_deleted = false
        AND m.message_id IS NOT NULL AND NOT ${IS_DRAFT} AND m.thread_key IN (SELECT tk FROM page)
      GROUP BY m.thread_key
    ),
    ranked AS (
      SELECT l.*,
             count(*) FILTER (WHERE NOT l.is_read) OVER (PARTITION BY l.thread_key)::int AS unread_count,
             first_value(l.subject) OVER opener AS opener_subject,
             first_value(l.from_name) OVER opener AS opener_from_name,
             first_value(l.from_email) OVER opener AS opener_from_email,
             first_value(l.has_contact_photo) OVER opener AS opener_photo,
             row_number() OVER (PARTITION BY l.thread_key ORDER BY l.date DESC NULLS LAST, l.is_read ASC, l.id) AS rn
      FROM listed l
      WINDOW opener AS (PARTITION BY l.thread_key ORDER BY l.date ASC NULLS LAST, l.id)
    )
    SELECT r.id, r.uid, r.folder, r.message_id, r.thread_key AS thread_id,
           r.opener_subject AS subject, r.opener_from_name AS from_name, r.opener_from_email AS from_email,
           r.from_name AS reply_from_name, r.from_email AS reply_from_email, r.subject AS reply_subject,
           r.to_addresses, r.cc_addresses, r.reply_to, r.in_reply_to, r.thread_references, r.date, r.snippet,
           r.is_read, r.is_starred, r.has_attachments, r.account_id, r.account_name, r.account_email,
           r.account_color, r.delivery_addresses, r.labels, r.category, r.list_unsubscribe, r.list_unsubscribe_post,
           r.is_bulk, r.reaction_emoji, r.is_pinned, r.is_muted, r.is_answered, r.is_forwarded, r.is_replied_all, r.opener_photo AS has_contact_photo,
           coalesce(t.n, 1) AS message_count, r.unread_count,
           (p.starred - CASE WHEN r.is_starred THEN 1 ELSE 0 END) > 0 AS others_starred
    FROM ranked r
    JOIN page p ON p.tk = r.thread_key
    LEFT JOIN totals t ON t.tk = r.thread_key
    WHERE r.rn = 1
    ORDER BY p.pos`.execute(t.db);
  const counted = await sql<{ n: number }>`
    SELECT count(DISTINCT m.thread_key)::int AS n FROM messages m WHERE ${where}`.execute(t.db);
  return { messages: rows, total: counted.rows[0]?.n ?? 0, threaded: true };
}

describe('threaded lists', () => {
  const variants: [string, Partial<ListOptions>][] = [
    ['date desc', {}],
    ['date asc', { dir: 'asc' }],
    ['unread only', { unreadOnly: true }],
    ['starred first', { starredFirst: true }],
    ['sort from', { sort: 'from' }],
    ['sort subject asc', { sort: 'subject', dir: 'asc' }],
  ];
  for (const [label, extra] of variants) {
    for (const scope of ['unified', 'one account', 'Archive'] as const) {
      it(`${label}, ${scope}: same rows and total on every page, past the end included`, async () => {
        const accountId = scope === 'unified' ? null : A1;
        const folder = scope === 'Archive' ? 'Archive' : 'INBOX';
        for (const offset of [0, 5, 10, 15, 20, 100]) {
          const o = {
            ...base,
            ...extra,
            folder,
            offset,
            threaded: true,
            ...(accountId ? { accountId } : {}),
          };
          // The earlier query had neither `nextCursor` nor the verdicts on the sender: compare the rest.
          const { nextCursor: _next, ...now } = await listMessages(t.db, o);
          const messages = (now.messages as Record<string, unknown>[]).map((row) => {
            const { sender_verified, reply_sender_verified, sender_failed, reply_sender_failed, ...rest } =
              row;
            expect([sender_verified, reply_sender_verified, sender_failed, reply_sender_failed]).toEqual([
              null,
              null,
              null,
              null,
            ]);
            return rest;
          });
          expect({ ...now, messages }).toEqual(await legacyThreaded(o, accountId));
        }
      });
    }
  }

  it('has threads to compare (the data set is not trivially empty)', async () => {
    const r = await listMessages(t.db, { ...base, threaded: true, limit: 500 });
    expect('total' in r && r.total).toBeGreaterThan(25);
    expect(r.messages.some((m) => Number(m.message_count) > 2)).toBe(true);
  });
});

// ── Snoozed view ────────────────────────────────────────────────────────────────────────────

describe('snoozed view', () => {
  const legacyElsewhere = (ids: string[]) => sql`EXISTS (SELECT 1 FROM snoozed_messages own
    WHERE own.account_id = m.account_id AND own.account_id = ANY(${ids}::uuid[])
      AND own.message_id_header = m.message_id AND own.snoozed_folder = m.folder)`;

  it('lists the Snoozed folder and snoozed mail left elsewhere, as the earlier condition did', async () => {
    const { rows } = await sql<{ id: string }>`
      SELECT m.id FROM messages m
      WHERE m.is_deleted = false AND m.account_id = ANY(${[A1, A2]}::uuid[])
        AND (m.folder = ${SNOOZED_FOLDER} OR ${legacyElsewhere([A1, A2])}) AND ${NOT_PLACEHOLDER}`.execute(
      t.db,
    );
    const r = await listMessages(t.db, { ...base, folder: SNOOZED_FOLDER, limit: 500 });
    expect(r.messages.map((m) => m.id).sort()).toEqual(rows.map((x) => x.id).sort());
    expect(r.messages).toHaveLength(3); // snz1, snz2, snz3; the deleted snz4 and the ghost record are out
    expect(r.messages.map((m) => m.message_id)).toEqual(['<snz2@x>', '<snz1@x>', '<snz3@x>']); // by snooze_until
    // total = the Snoozed folder's cached counter (0 here) plus the snoozed rows left in other folders (2)
    expect('total' in r && r.total).toBe(2);
  });
});

// ── Search ──────────────────────────────────────────────────────────────────────────────────

describe('search', () => {
  const legacy = (word: string) => sql`(m.from_name ILIKE ${`%${word}%`} OR m.from_email ILIKE ${`%${word}%`}
    OR m.subject ILIKE ${`%${word}%`} OR m.search_vector @@ plainto_tsquery('english', ${word})
    OR CASE WHEN numnode(plainto_tsquery('english', ${word})) > 0
      THEN to_tsvector('english', left(coalesce(m.body_text, ''), 600000)) @@ plainto_tsquery('english', ${word})
      ELSE to_tsvector('simple', left(coalesce(m.body_text, ''), 600000)) @@ plainto_tsquery('simple', ${word})
    END)`;

  for (const word of ['budget', 'holiday', 'roadmap', 'the', 'xylophone', 'plain', 'zzzz', 'Sender']) {
    it(`finds the same messages for "${word}" as the earlier condition`, async () => {
      const { rows } = await sql<{ id: string }>`
        SELECT m.id FROM messages m
        WHERE m.account_id = ANY(${[A1, A2]}::uuid[]) AND m.is_deleted = false AND ${legacy(word)}
        ORDER BY m.date DESC NULLS LAST, m.id`.execute(t.db);
      const got = await searchMessages(t.db, { userId: USER, q: word, limit: 500, offset: 0 });
      expect(got?.map((m) => m.id)).toEqual(rows.map((x) => x.id));
    });
  }

  it('really matches something (budget in a subject and in a body)', async () => {
    const got = await searchMessages(t.db, { userId: USER, q: 'budget', limit: 50, offset: 0 });
    expect(got?.length).toBeGreaterThanOrEqual(2);
  });
});

// ── Search parity with the SQL search it replaced ──────────────────────────────────────────

describe('search parity with the earlier SQL search', () => {
  // A verbatim copy of the WHERE clause main built before the engine search (operators, words, scope),
  // itself held to the old backend by G2. Same parser: it lived in this file's sibling, now in @plimail/imap.
  const like = (v: string) => `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const not = (c: RawBuilder<unknown>, neg: boolean) => (neg ? sql`NOT coalesce((${c}), false)` : c);
  const word = (v: string, neg: boolean) =>
    not(
      sql`(m.from_name ILIKE ${like(v)} OR m.from_email ILIKE ${like(v)} OR m.subject ILIKE ${like(v)}
      OR m.search_vector @@ plainto_tsquery('english', ${v})
      OR CASE WHEN numnode(plainto_tsquery('english', ${v})) > 0
        THEN to_tsvector('english', coalesce(m.body_text, '')) @@ plainto_tsquery('english', ${v})
        ELSE to_tsvector('simple', left(coalesce(m.body_text, ''), 600000)) @@ plainto_tsquery('simple', ${v})
      END)`,
      neg,
    );
  const filter = (key: string, v: string, neg: boolean): RawBuilder<unknown> | null => {
    if (key === 'from') return not(sql`(m.from_name ILIKE ${like(v)} OR m.from_email ILIKE ${like(v)})`, neg);
    if (key === 'subject') return not(sql`m.subject ILIKE ${like(v)}`, neg);
    if (key === 'is' && v === 'unread') return not(sql`m.is_read = false`, neg);
    if (key === 'is' && v === 'starred') return not(sql`m.is_starred = true`, neg);
    return null;
  };
  const TRASH = sql`NOT EXISTS (SELECT 1 FROM folders f WHERE f.account_id = m.account_id AND f.path = m.folder
    AND (f.special_use = '\\Trash' OR lower(f.name) LIKE '%trash%' OR lower(f.name) LIKE '%deleted%'))`;

  async function earlier(q: string): Promise<string[]> {
    const conds: RawBuilder<unknown>[] = [];
    let scope: RawBuilder<unknown> = TRASH;
    const rest = q.replace(
      /(-?)\b(from|subject|is|in):(\S+)/gi,
      (_a, neg: string, key: string, v: string) => {
        const value = v.toLowerCase();
        if (key === 'in') {
          scope =
            value === 'all'
              ? TRASH
              : sql`(lower(m.folder) = ${value} OR lower(m.folder) LIKE ${`%/${value}`})`;
        } else {
          const c = filter(key, value, neg === '-');
          if (c) conds.push(c);
        }
        return ' ';
      },
    );
    const words = rest.split(/\s+/).filter((w) => w && w !== '-');
    for (const w of words.slice(0, 10)) {
      const neg = w.startsWith('-');
      const v = neg ? w.slice(1) : w;
      if (v.length > 1) conds.push(word(v, neg));
    }
    if (conds.length === 0) return [];
    const { rows } = await sql<{ id: string }>`
      SELECT m.id FROM messages m
      WHERE m.account_id = ANY(${[A1, A2]}::uuid[]) AND m.is_deleted = false AND ${scope}
        AND ${sql.join(conds, sql` AND `)}
      ORDER BY m.date DESC NULLS LAST, m.id`.execute(t.db);
    return rows.map((r) => r.id);
  }
  const now = async (q: string) =>
    ((await searchMessages(t.db, { userId: USER, q, limit: 500, offset: 0 })) ?? []).map(
      (m) => m.id as string,
    );

  // Same answer, page order included: whole words, operators, negations, scope, stop words, short words.
  for (const q of [
    'budget',
    'Quarterly budget',
    'the',
    'and',
    'xylophone',
    'in:archive xylophone',
    'in:all xylophone',
    'subject:quarterly',
    'subject:budget -nothing',
    'from:sender',
    'is:unread budget',
    '-budget subject:quarterly',
    'Sender 3',
    'a b c d e f g h i j budget',
    'zzzz',
  ]) {
    it(`answers "${q}" as before`, async () => {
      expect(await now(q)).toEqual(await earlier(q));
    });
  }

  it('finds more where the old one needed a whole word, never less (substring, stems)', async () => {
    // "budg" is no English word: the old full text found nothing in bodies, the substring finds both.
    for (const q of ['budg', 'roadm', 'holiday', 'budgets']) {
      const before = await earlier(q);
      const after = await now(q);
      expect(after, q).toEqual(expect.arrayContaining(before));
    }
    expect((await now('budg')).length).toBeGreaterThan((await earlier('budg')).length);
  });

  it('excludes at least what the old one excluded for a negated word', async () => {
    for (const q of ['-budget', '-the', '-plain']) {
      const before = new Set(await earlier(q));
      for (const id of await now(q)) expect(before.has(id), q).toBe(true);
    }
  });
});
