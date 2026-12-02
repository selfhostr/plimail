// The category side of the mail routes on PGlite with the real schema: the stored `category` of a row,
// the category tab filter, the tab badges and the category menu (specs/api/mail-read.md,
// specs/api/mail-actions.md#mailsetcategory). The fake engine writes with packages/imap's own queries.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { mailRoutes } from './mail.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'content-type': 'application/json' };

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let cookie = '';
let userId = '';
let acc = '';
let n = 0;
const ids: Record<string, string> = {};

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

async function addUser(): Promise<string> {
  const [row] = await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [`c${++n}`]);
  deps.users.add(row.id);
  return row.id;
}

async function addAccount(owner: string): Promise<string> {
  const [row] = await q(
    `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'Work', $2) RETURNING id`,
    [owner, `w${++n}@example.org`],
  );
  await q(
    `INSERT INTO folders (account_id, name, path, delimiter, total_count, unread_count)
     VALUES ($1, 'INBOX', 'INBOX', '/', 99, 99)`,
    [row.id],
  );
  return row.id;
}

async function addMessage(accountId: string, category: string | null, read = false, extra = '') {
  const [row] = await q(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_email, date, is_read, category,
       is_deleted)
     VALUES ($1, $2::bigint, 'INBOX', $3, $4, 'a@x.example', now() - make_interval(mins => $2::int), $5, $6, $7)
     RETURNING id`,
    [accountId, ++n, `<m${n}@x>`, `Subject ${n}`, read, category, extra === 'deleted'],
  );
  return row.id as string;
}

const call = (method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { cookie, ...XRW },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const get = async (path: string) => {
  const res = await call('GET', path);
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, any>;
};

beforeAll(async () => {
  t = await createTestDb({ backend: 'pglite' });
});
afterAll(() => t.close());

beforeEach(async () => {
  deps = createTestDeps({}, t.db);
  deps.engine.useDatabase(t.db);
  app = createTestApp(deps, { routes: [mailRoutes()] }).app;
  userId = await addUser();
  cookie = await loginCookie(deps, { userId });
  acc = await addAccount(userId);
  ids.none = await addMessage(acc, null);
  ids.primary = await addMessage(acc, 'primary', true);
  ids.social = await addMessage(acc, 'social');
  ids.news1 = await addMessage(acc, 'newsletter', true);
  ids.news2 = await addMessage(acc, 'newsletter');
  ids.gone = await addMessage(acc, 'social', false, 'deleted');
});

describe('category of a message row', () => {
  it('is the stored one in lists and in the message, null when not chosen', async () => {
    const list = await get(`/api/mail/messages?accountId=${acc}`);
    const byId = Object.fromEntries(list.messages.map((m: any) => [m.id, m.category]));
    expect(byId).toEqual({
      [ids.none as string]: null,
      [ids.primary as string]: 'primary',
      [ids.social as string]: 'social',
      [ids.news1 as string]: 'newsletter',
      [ids.news2 as string]: 'newsletter',
    });
    const threaded = await get(`/api/mail/messages?accountId=${acc}&threaded=true`);
    expect(threaded.messages.find((m: any) => m.id === ids.social).category).toBe('social');
  });
});

describe('category filter of the list', () => {
  it('keeps one category, primary with the NULL rows, and counts the rows as total', async () => {
    const primary = await get(`/api/mail/messages?accountId=${acc}&category=primary`);
    expect(primary.messages.map((m: any) => m.id).sort()).toEqual([ids.none, ids.primary].sort());
    expect(primary.total).toBe(2);
    const news = await get(`/api/mail/messages?category=newsletter`);
    expect(news.messages.map((m: any) => m.id).sort()).toEqual([ids.news1, ids.news2].sort());
    expect(news.total).toBe(2);
    const unread = await get(`/api/mail/messages?category=newsletter&unreadOnly=true`);
    expect([unread.messages.map((m: any) => m.id), unread.total]).toEqual([[ids.news2], 1]);
    const threaded = await get(`/api/mail/messages?category=social&threaded=true`);
    expect([threaded.messages.map((m: any) => m.id), threaded.total]).toEqual([[ids.social], 1]);
  });

  it('ignores an unknown category, as the old backend', async () => {
    const all = await get(`/api/mail/messages?accountId=${acc}&category=spam`);
    expect(all.messages).toHaveLength(5);
    expect(all.total).toBe(99); // the folder counter, as without a filter
  });
});

describe('mail.categoryCounts', () => {
  it('counts unread and all live INBOX rows per category, NULL as primary', async () => {
    const res = await call('GET', '/api/mail/category-counts');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      counts: { primary: 1, social: 1, newsletter: 1 },
      totals: { primary: 2, social: 1, newsletter: 2 },
    });
    const other = await addAccount(userId);
    await addMessage(other, 'promotion');
    expect(await get(`/api/mail/category-counts?accountId=${other}`)).toEqual({
      counts: { promotion: 1 },
      totals: { promotion: 1 },
    });
    expect((await get('/api/mail/category-counts')).totals.promotion).toBe(1);
  });

  it('answers { counts: {} } without totals when no account is in scope', async () => {
    await q('UPDATE email_accounts SET enabled = false WHERE user_id = $1', [userId]);
    expect(await get('/api/mail/category-counts')).toEqual({ counts: {} });
  });
});

describe('mail.setCategory', () => {
  it('stores the chosen category, primary as primary, without any IMAP call', async () => {
    deps.engine.calls.length = 0;
    const res = await call('PATCH', `/api/mail/messages/${ids.none}/category`, { category: 'primary' });
    expect([res.status, await res.json()]).toEqual([200, { ok: true, category: 'primary' }]);
    const [row] = await q('SELECT category FROM messages WHERE id = $1', [ids.none]);
    expect(row.category).toBe('primary');
    await call('PATCH', `/api/mail/messages/${ids.social}/category`, { category: 'promotion' });
    expect((await q('SELECT category FROM messages WHERE id = $1', [ids.social]))[0].category).toBe(
      'promotion',
    );
    expect(deps.engine.calls).toEqual([
      { method: 'setCategory', args: [userId, [ids.none], 'primary'] },
      { method: 'setCategory', args: [userId, [ids.social], 'promotion'] },
    ]);
  });

  it("answers 404 for another user's message and leaves it", async () => {
    const theirs = await addMessage(await addAccount(await addUser()), 'social');
    deps.engine.calls.length = 0;
    const res = await call('PATCH', `/api/mail/messages/${theirs}/category`, { category: 'primary' });
    expect([res.status, await res.json()]).toEqual([404, { error: 'Message not found' }]);
    expect((await q('SELECT category FROM messages WHERE id = $1', [theirs]))[0].category).toBe('social');
    // INV-24: the id never reaches the engine.
    expect(deps.engine.calls).toEqual([]);
  });

  it('refuses an unknown category with the old message', async () => {
    const res = await call('PATCH', `/api/mail/messages/${ids.none}/category`, { category: 'spam' });
    expect([res.status, await res.json()]).toEqual([400, { error: 'Invalid category' }]);
  });
});
