// Settings > Junk filter on PGlite with the real schema. specs/api/junk-filter.md.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { registerJunkFilterRoutes } from './junkFilter.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'content-type': 'application/json' };

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let cookie = '';
let otherCookie = '';
let userId = '';
let accountId = '';
let n = 0;

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

async function addUser(): Promise<string> {
  const [row] = await q('INSERT INTO users (username) VALUES ($1) RETURNING id', [`jf${++n}`]);
  deps.users.add(row.id);
  return row.id;
}

async function addMessage(folder: string, fromEmail: string, daysAgo = 0) {
  const [row] = await q(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_email, date, to_addresses)
     VALUES ($1, $2, $3, $4, 'Hello', $5, now() - make_interval(days => $6), '[{"name":"","email":"me@x.example"}]')
     RETURNING id, message_id`,
    [accountId, ++n, folder, `<m${n}@x>`, fromEmail, daysAgo],
  );
  return row as { id: string; message_id: string };
}

const call = (method: string, path: string, body?: unknown, as = cookie) =>
  app.request(path, {
    method,
    headers: { cookie: as, ...XRW },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeAll(async () => {
  t = await createTestDb({ backend: 'pglite' });
});
afterAll(() => t.close());

beforeEach(async () => {
  deps = createTestDeps({}, t.db);
  app = createTestApp(deps, { routes: [registerJunkFilterRoutes] }).app;
  userId = await addUser();
  cookie = await loginCookie(deps, { userId });
  otherCookie = await loginCookie(deps, { userId: await addUser() });
  const [a] = await q(
    `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'W', 'me@x.example') RETURNING id`,
    [userId],
  );
  accountId = a.id;
  for (const [path, use] of [
    ['INBOX', null],
    ['Junk', '\\Junk'],
  ]) {
    await q('INSERT INTO folders (account_id, path, name, special_use) VALUES ($1, $2, $2, $3)', [
      accountId,
      path,
      use,
    ]);
  }
});

describe('junk filter settings', () => {
  it('is off with the default threshold until the user changes it, and keeps what is not sent', async () => {
    const first = await call('GET', '/api/junk-filter/settings');
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      enabled: false,
      threshold: 0.95,
      model: { spamExamples: 0, hamExamples: 0, minExamples: 10, learned: false, lastLearnedAt: null },
    });
    const on = await call('PUT', '/api/junk-filter/settings', { enabled: true });
    expect(await on.json()).toMatchObject({ enabled: true, threshold: 0.95 });
    const lower = await call('PUT', '/api/junk-filter/settings', { threshold: 0.8 });
    expect(await lower.json()).toMatchObject({ enabled: true, threshold: 0.8 });
    // another user's settings are their own
    expect(
      await (await call('GET', '/api/junk-filter/settings', undefined, otherCookie)).json(),
    ).toMatchObject({
      enabled: false,
    });
  });

  it('refuses a threshold out of range, a wrong type and an unknown field', async () => {
    for (const body of [
      { threshold: 0.5 },
      { threshold: 1 },
      { enabled: 'yes' },
      { enabled: true, extra: 1 },
    ]) {
      const res = await call('PUT', '/api/junk-filter/settings', body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Invalid junk filter settings' });
    }
    expect(await (await call('GET', '/api/junk-filter/settings')).json()).toMatchObject({ enabled: false });
  });

  it('learns from the folders, then forgets', async () => {
    await addMessage('Junk', 'promo@deals.example');
    await addMessage('INBOX', 'friend@home.example', 10);
    await addMessage('INBOX', 'fresh@home.example', 0);
    const learned = await call('POST', '/api/junk-filter/learn');
    expect(learned.status).toBe(200);
    expect(await learned.json()).toMatchObject({
      added: { spam: 1, ham: 1 },
      model: { spamExamples: 1, hamExamples: 1, learned: false },
    });
    expect(await (await call('POST', '/api/junk-filter/learn')).json()).toMatchObject({
      added: { spam: 0, ham: 0 },
    });
    const forgot = await call('DELETE', '/api/junk-filter/model');
    expect(await forgot.json()).toMatchObject({
      model: { spamExamples: 0, hamExamples: 0, lastLearnedAt: null },
    });
  });
});

describe('junk filter journal and verdict', () => {
  async function journal(row: { id: string; message_id: string }, outcome = 'moved', overturned = false) {
    await q(
      `INSERT INTO spam_log (user_id, account_id, message_row_id, message_id, from_email, subject, score, outcome,
         folder, overturned_at)
       VALUES ($1, $2, $3, $4, 'promo@deals.example', 'Hello', 0.973, $5, 'Junk', $6)`,
      [userId, accountId, row.id, row.message_id, outcome, overturned ? new Date() : null],
    );
  }

  it("lists the journal newest first, the user's own only", async () => {
    const a = await addMessage('Junk', 'promo@deals.example');
    await journal(a, 'move_failed');
    await journal(a);
    const res = await call('GET', '/api/junk-filter/log?limit=10');
    const { entries } = (await res.json()) as { entries: Array<Record<string, unknown>> };
    expect(entries.map((e) => e.outcome)).toEqual(['moved', 'move_failed']);
    expect(entries[0]).toMatchObject({
      accountId,
      messageId: a.id,
      fromEmail: 'promo@deals.example',
      score: 0.973,
      folder: 'Junk',
      overturnedAt: null,
    });
    const other = (await (await call('GET', '/api/junk-filter/log', undefined, otherCookie)).json()) as {
      entries: unknown[];
    };
    expect(other.entries).toEqual([]);
    expect((await call('GET', '/api/junk-filter/log?limit=0')).status).toBe(400);
  });

  it('tells whether the filter moved a message, until the user says "not spam"', async () => {
    const moved = await addMessage('Junk', 'promo@deals.example');
    const marked = await addMessage('Junk', 'promo@deals.example');
    const untouched = await addMessage('Junk', 'promo@deals.example');
    await journal(moved);
    await journal(marked, 'moved', true);
    const verdict = async (id: string, as = cookie) =>
      call('GET', `/api/junk-filter/messages/${id}`, undefined, as);
    expect(await (await verdict(moved.id)).json()).toMatchObject({ autoJunk: { score: 0.973 } });
    expect(await (await verdict(marked.id)).json()).toEqual({ autoJunk: null });
    expect(await (await verdict(untouched.id)).json()).toEqual({ autoJunk: null });
    expect((await verdict(moved.id, otherCookie)).status).toBe(404);
    expect((await verdict('nope')).status).toBe(400);
  });

  it('finds the verdict of a message the Junk sync wrote again under a new row', async () => {
    const before = await addMessage('Junk', 'promo@deals.example');
    await journal(before);
    // the move's new UID was unknown: the row was dropped and the Junk folder's sync wrote a new one
    await q('DELETE FROM messages WHERE id = $1', [before.id]);
    const [again] = await q(
      `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_email, date)
       VALUES ($1, 9999, 'Junk', $2, 'Hello', 'promo@deals.example', now()) RETURNING id`,
      [accountId, before.message_id],
    );
    expect(await (await call('GET', `/api/junk-filter/messages/${again.id}`)).json()).toMatchObject({
      autoJunk: { score: 0.973 },
    });
  });
});
