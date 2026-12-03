// Settings > Categories on PGlite with the real schema, the fake engine writing categories with
// packages/imap's own queries. specs/api/categories.md.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FetchOutcome } from '../accounts/safeFetch.ts';
import { parseDomainList } from '../categories/sources.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { CategoryTasks, categoryRoutes, MAX_LISTED_SOURCES } from './categories.ts';

const XRW = { 'X-Requested-With': 'Plimail', 'content-type': 'application/json' };
const NO_ID = '6f1c1a54-8c7e-4c55-9d43-1b1f0b6a7f10';

let t: TestDb;
let deps: TestDeps;
let tasks: CategoryTasks;
let app: ReturnType<typeof createTestApp>['app'];
let cookie = '';
let userId = '';
let otherCookie = '';
let fetched: string[] = [];
let answer: FetchOutcome = { ok: true, text: '' };
let n = 0;

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

async function addUser(prefs: object = {}): Promise<string> {
  const [row] = await q('INSERT INTO users (username, preferences) VALUES ($1, $2::jsonb) RETURNING id', [
    `u${++n}`,
    JSON.stringify(prefs),
  ]);
  deps.users.add(row.id);
  return row.id;
}

async function addAccount(owner: string, categorization = false): Promise<string> {
  const [row] = await q(
    `INSERT INTO email_accounts (user_id, name, email_address, categorization_enabled)
     VALUES ($1, 'Work', $2, $3) RETURNING id`,
    [owner, `w${++n}@example.org`, categorization],
  );
  return row.id;
}

async function addMessage(
  accountId: string,
  fromEmail: string,
  extra: { bulk?: boolean; category?: string } = {},
) {
  const [row] = await q(
    `INSERT INTO messages (account_id, uid, folder, message_id, subject, from_email, date, is_bulk, category)
     VALUES ($1, $2, 'INBOX', $3, 'Hello', $4, now(), $5, $6) RETURNING id`,
    [accountId, ++n, `<m${n}@x>`, fromEmail, extra.bulk ?? false, extra.category ?? null],
  );
  return row.id as string;
}

const call = (method: string, path: string, body?: unknown, as = cookie) =>
  app.request(path, {
    method,
    headers: { cookie: as, ...XRW },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const invalidations = () => deps.engine.calls.filter((c) => c.method === 'invalidateCategories').length;

beforeAll(async () => {
  t = await createTestDb({ backend: 'pglite' });
});
afterAll(() => t.close());

beforeEach(async () => {
  deps = createTestDeps({}, t.db);
  deps.engine.useDatabase(t.db);
  fetched = [];
  answer = { ok: true, text: '' };
  deps.categoryLists = {
    fetchList: async (url) => {
      fetched.push(url);
      return answer;
    },
    resolveHost: async (host) => (host.endsWith('.internal.test') ? ['10.0.0.7'] : ['93.184.216.34']),
  };
  tasks = new CategoryTasks();
  app = createTestApp(deps, { routes: [categoryRoutes(tasks)] }).app;
  userId = await addUser();
  cookie = await loginCookie(deps, { userId });
  otherCookie = await loginCookie(deps, { userId: await addUser() });
});

describe('category sources', () => {
  it('lists none, with the built-in set names of the engine', async () => {
    const res = await call('GET', '/api/categories/sources');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      sources: [],
      builtinSets: ['social_networks', 'developer_platforms'],
    });
  });

  it('refuses a bad source with the old messages, and stores nothing', async () => {
    const cases: Array<[unknown, string]> = [
      [{ sourceType: 'feed', value: 'x.org' }, 'Invalid sourceType'],
      [{ value: 'x.org' }, 'Invalid sourceType'],
      [{ sourceType: 'manual', value: '  ' }, 'value is required'],
      [{ sourceType: 'manual', value: 3 }, 'value is required'],
      [{ sourceType: 'manual', value: 'not a domain' }, 'Invalid domain or email address'],
      [{ sourceType: 'manual', value: `${'a'.repeat(2050)}.org` }, 'value is too long'],
      [{ sourceType: 'builtin', value: 'Gaming' }, 'Unknown built-in set: gaming'],
      [{ sourceType: 'builtin', value: 'constructor' }, 'Unknown built-in set: constructor'],
      [{ sourceType: 'url', value: 'not a url' }, 'Invalid URL'],
      [{ sourceType: 'url', value: 'http://lists.example.org/a.txt' }, 'URL must use HTTPS'],
      [{ sourceType: 'url', value: 'https://127.0.0.1/a.txt' }, 'URL host not allowed'],
      [{ sourceType: 'url', value: 'https://lists.internal.test/a.txt' }, 'URL host not allowed'],
      [{ sourceType: 'manual', value: 'x.org', label: 'l'.repeat(201) }, 'Invalid label'],
      [{ sourceType: 'manual', value: 'x.org', label: 5 }, 'Invalid label'],
    ];
    for (const [body, error] of cases) {
      const res = await call('POST', '/api/categories/sources', body);
      expect([JSON.stringify(body).slice(0, 60), res.status, await res.json()]).toEqual([
        JSON.stringify(body).slice(0, 60),
        400,
        { error },
      ]);
    }
    expect(await q('SELECT 1 FROM category_list_sources WHERE user_id = $1', [userId])).toEqual([]);
    expect(invalidations()).toBe(0);
  });

  it('adds a manual source lowercased, turns a duplicate back on, and invalidates the engine cache', async () => {
    const res = await call('POST', '/api/categories/sources', {
      sourceType: 'manual',
      value: ' News@Social.Example ',
    });
    expect(res.status).toBe(201);
    const { source } = (await res.json()) as { source: Record<string, unknown> };
    expect(source).toMatchObject({
      source_type: 'manual',
      value: 'news@social.example',
      label: null,
      enabled: true,
    });
    expect(source).not.toHaveProperty('domain_count');
    expect(invalidations()).toBe(1);
    expect(deps.engine.calls.at(-1)?.args).toEqual([userId]);

    await call('PATCH', `/api/categories/sources/${source.id}`, { enabled: false });
    const again = await call('POST', '/api/categories/sources', {
      sourceType: 'manual',
      value: 'news@social.example',
    });
    expect(again.status).toBe(201);
    expect(((await again.json()) as { source: { id: string; enabled: boolean } }).source).toMatchObject({
      id: source.id,
      enabled: true,
    });
    const list = (await (await call('GET', '/api/categories/sources')).json()) as { sources: unknown[] };
    expect(list.sources).toEqual([{ ...source, domain_count: null }]);
  });

  it('adds a built-in set by name', async () => {
    const res = await call('POST', '/api/categories/sources', {
      sourceType: 'builtin',
      value: 'social_networks',
    });
    expect(res.status).toBe(201);
  });

  it('fetches a URL list after the answer and stores its domains', async () => {
    answer = { ok: true, text: '# social\nFacebookMail.com\nnot a domain\nlinkedin.com # pro\n\n' };
    const res = await call('POST', '/api/categories/sources', {
      sourceType: 'url',
      value: 'https://Lists.Example.org/Social.txt',
    });
    expect(res.status).toBe(201);
    await tasks.idle();
    expect(fetched).toEqual(['https://lists.example.org/social.txt']);
    const [row] = await q(
      'SELECT resolved_domains, fetch_ok, fetch_error FROM category_list_sources WHERE user_id = $1',
      [userId],
    );
    expect(row).toEqual({
      resolved_domains: ['facebookmail.com', 'linkedin.com'],
      fetch_ok: true,
      fetch_error: null,
    });
    expect(invalidations()).toBe(2);
    const list = (await (await call('GET', '/api/categories/sources')).json()) as {
      sources: Array<{ domain_count: number; last_fetched_at: string }>;
    };
    expect(list.sources[0]?.domain_count).toBe(2);
    expect(typeof list.sources[0]?.last_fetched_at).toBe('string');
  });

  it('refreshes a URL source, a failed fetch still 200 with its reason', async () => {
    const add = await call('POST', '/api/categories/sources', {
      sourceType: 'url',
      value: 'https://l.example.org/a',
    });
    const { source } = (await add.json()) as { source: { id: string } };
    await tasks.idle();
    answer = { ok: false, error: 'HTTP 404' };
    const res = await call('POST', `/api/categories/sources/${source.id}/refresh`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, domainCount: 0, error: 'HTTP 404' });
    const [row] = await q(
      'SELECT resolved_domains, fetch_ok, fetch_error FROM category_list_sources WHERE user_id = $1',
      [userId],
    );
    expect(row).toEqual({ resolved_domains: [], fetch_ok: false, fetch_error: 'HTTP 404' });

    answer = { ok: true, text: 'a.example\nb.example\n' };
    const ok = await call('POST', `/api/categories/sources/${source.id}/refresh`);
    expect(await ok.json()).toEqual({ ok: true, domainCount: 2, error: null });
  });

  it('limits the list fetches a user starts to 10 a minute, adds and refreshes together', async () => {
    const add = await call('POST', '/api/categories/sources', {
      sourceType: 'url',
      value: 'https://l.example.org/a',
    });
    const { source } = (await add.json()) as { source: { id: string } };
    for (let i = 0; i < 9; i++) {
      expect((await call('POST', `/api/categories/sources/${source.id}/refresh`)).status).toBe(200);
    }
    const refused = await call('POST', `/api/categories/sources/${source.id}/refresh`);
    expect([refused.status, await refused.json()]).toEqual([
      429,
      { error: 'Too many list fetches, try again in a minute' },
    ]);
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
    const another = await call('POST', '/api/categories/sources', {
      sourceType: 'url',
      value: 'https://l.example.org/b',
    });
    expect(another.status).toBe(429);
    await tasks.idle();
    expect(fetched).toHaveLength(10);
    expect(await q('SELECT value FROM category_list_sources WHERE user_id = $1', [userId])).toEqual([
      { value: 'https://l.example.org/a' },
    ]);
    // Another user has a budget of their own; a manual source never counts.
    const other = await call('POST', '/api/categories/sources', { sourceType: 'manual', value: 'm.org' });
    expect(other.status).toBe(201);
    const theirs = await call(
      'POST',
      '/api/categories/sources',
      { sourceType: 'url', value: 'https://l.example.org/c' },
      otherCookie,
    );
    expect(theirs.status).toBe(201);
  });

  it('keeps at most 50 URL sources per user, re-adding one of them still works', async () => {
    await q(
      `INSERT INTO category_list_sources (user_id, source_type, value)
       SELECT $1, 'url', 'https://l.example.org/' || g FROM generate_series(1, 50) g`,
      [userId],
    );
    const res = await call('POST', '/api/categories/sources', {
      sourceType: 'url',
      value: 'https://l.example.org/new',
    });
    expect([res.status, await res.json()]).toEqual([400, { error: 'Too many URL sources (max 50)' }]);
    const again = await call('POST', '/api/categories/sources', {
      sourceType: 'url',
      value: 'https://l.example.org/7',
    });
    expect(again.status).toBe(201);
    await tasks.idle();
  });

  it('keeps at most 5000 manual and built-in sources per user, re-adding one of them still works', async () => {
    await q(
      `INSERT INTO category_list_sources (user_id, source_type, value)
       SELECT $1::uuid, 'manual', 'd' || g || '.example.org' FROM generate_series(1, $2::int - 1) g
       UNION ALL SELECT $1::uuid, 'builtin', 'social_networks'`,
      [userId, MAX_LISTED_SOURCES],
    );
    for (const body of [
      { sourceType: 'manual', value: 'new.example.org' },
      { sourceType: 'builtin', value: 'developer_platforms' },
    ]) {
      const res = await call('POST', '/api/categories/sources', body);
      expect([res.status, await res.json()]).toEqual([400, { error: 'Too many sources (max 5000)' }]);
    }
    const again = await call('POST', '/api/categories/sources', {
      sourceType: 'manual',
      value: 'd7.example.org',
    });
    expect(again.status).toBe(201);
    const set = await call('POST', '/api/categories/sources', {
      sourceType: 'builtin',
      value: 'social_networks',
    });
    expect(set.status).toBe(201);
    // URL sources have their own cap.
    const url = await call('POST', '/api/categories/sources', {
      sourceType: 'url',
      value: 'https://l.example.org/one',
    });
    expect(url.status).toBe(201);
    await tasks.idle();
  });

  it('refuses to refresh a manual source, and anything not the user', async () => {
    const add = await call('POST', '/api/categories/sources', { sourceType: 'manual', value: 'x.org' });
    const { source } = (await add.json()) as { source: { id: string } };
    const res = await call('POST', `/api/categories/sources/${source.id}/refresh`);
    expect([res.status, await res.json()]).toEqual([400, { error: 'Only URL sources can be refreshed' }]);
    for (const [method, path, body, as] of [
      ['POST', `/api/categories/sources/${source.id}/refresh`, undefined, otherCookie],
      ['PATCH', `/api/categories/sources/${source.id}`, { enabled: false }, otherCookie],
      ['DELETE', `/api/categories/sources/${source.id}`, undefined, otherCookie],
      ['PATCH', '/api/categories/sources/not-a-uuid', { enabled: false }, cookie],
      ['DELETE', '/api/categories/sources/not-a-uuid', undefined, cookie],
      ['POST', '/api/categories/sources/not-a-uuid/refresh', undefined, cookie],
      ['DELETE', `/api/categories/sources/${NO_ID}`, undefined, cookie],
    ] as const) {
      const r = await call(method, path, body, as);
      expect([method, path, r.status, await r.json()]).toEqual([
        method,
        path,
        404,
        { error: 'Source not found' },
      ]);
    }
    expect(fetched).toEqual([]);
  });

  it('toggles and deletes a source', async () => {
    const add = await call('POST', '/api/categories/sources', { sourceType: 'manual', value: 'x.org' });
    const { source } = (await add.json()) as { source: { id: string } };
    const bad = await call('PATCH', `/api/categories/sources/${source.id}`, { enabled: 'no' });
    expect([bad.status, await bad.json()]).toEqual([400, { error: 'enabled must be boolean' }]);
    const off = await call('PATCH', `/api/categories/sources/${source.id}`, { enabled: false });
    const toggled = ((await off.json()) as { source: Record<string, unknown> }).source;
    expect(toggled).toMatchObject({ id: source.id, enabled: false });
    expect(toggled).not.toHaveProperty('created_at');
    const del = await call('DELETE', `/api/categories/sources/${source.id}`);
    expect([del.status, await del.json()]).toEqual([200, { ok: true }]);
    expect(await q('SELECT 1 FROM category_list_sources WHERE user_id = $1', [userId])).toEqual([]);
    expect(invalidations()).toBe(3);
  });
});

describe('recategorize', () => {
  it('refuses an account that is not the user, not a UUID, or with categorization off', async () => {
    const off = await addAccount(userId, false);
    const others = await addAccount(await addUser({ categorizationEnabled: true }), true);
    for (const id of [off, others, 'nope', NO_ID]) {
      const res = await call('POST', `/api/categories/recategorize/${id}`);
      expect([id, res.status, await res.json()]).toEqual([
        id,
        404,
        { error: 'Account not found or categorization not enabled' },
      ]);
    }
    expect(deps.engine.calls.filter((c) => c.method === 'recategorize')).toEqual([]);
  });

  it('answers 202 at once and fills the NULL rows in the background, database only', async () => {
    await q(`UPDATE users SET preferences = '{"categorizationEnabled": true}' WHERE id = $1`, [userId]);
    const acc = await addAccount(userId, false);
    await call('POST', '/api/categories/sources', { sourceType: 'manual', value: 'friends.example' });
    const social = await addMessage(acc, 'ann@friends.example');
    const bulk = await addMessage(acc, 'news@shop.example', { bulk: true });
    const chosen = await addMessage(acc, 'bob@friends.example', { category: 'primary' });
    const plain = await addMessage(acc, 'bob@work.example');
    deps.engine.calls.length = 0;

    const res = await call('POST', `/api/categories/recategorize/${acc}`);
    expect([res.status, await res.json()]).toEqual([202, { ok: true }]);
    await tasks.idle();
    const rows = await q('SELECT id, category FROM messages WHERE account_id = $1', [acc]);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.category]));
    expect(byId).toEqual({ [social]: 'social', [bulk]: 'newsletter', [chosen]: 'primary', [plain]: null });
    // Nothing but the category write reached the engine: no IMAP call.
    expect(deps.engine.calls.map((c) => c.method)).toEqual(['recategorize']);
  });

  it('joins a run under way instead of starting another', async () => {
    const acc = await addAccount(userId, true);
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const real = deps.engine.recategorize.bind(deps.engine);
    deps.engine.recategorize = async (id) => {
      await gate;
      return real(id);
    };
    expect((await call('POST', `/api/categories/recategorize/${acc}`)).status).toBe(202);
    expect((await call('POST', `/api/categories/recategorize/${acc}`)).status).toBe(202);
    release();
    await tasks.idle();
    expect(deps.engine.calls.filter((c) => c.method === 'recategorize')).toHaveLength(1);
    expect(tasks.recategorizing.size).toBe(0);
  });
});

describe('CategoryTasks at shutdown', () => {
  const log = { warn: () => {} } as never;

  it('drain waits for a task at most its budget, close aborts it and refuses new ones', async () => {
    vi.useFakeTimers();
    try {
      const t2 = new CategoryTasks();
      let seen: AbortSignal | undefined;
      t2.run(log, 'stuck', (signal) => {
        seen = signal;
        return new Promise<void>((_r, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        );
      });
      const drained = t2.drain(1_000);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await drained).toBe(false);
      expect(t2.pendingCount).toBe(1);
      const closed = t2.close(1_000);
      expect(seen?.aborted).toBe(true);
      expect(await closed).toBe(true);
      expect(t2.pendingCount).toBe(0);
      let started = false;
      t2.run(log, 'late', async () => {
        started = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(started).toBe(false);
      expect(t2.pendingCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('close gives up on a task that ignores the abort after its budget', async () => {
    vi.useFakeTimers();
    try {
      const t2 = new CategoryTasks();
      t2.run(log, 'deaf', () => new Promise<void>(() => {}));
      const closed = t2.close(500);
      await vi.advanceTimersByTimeAsync(500);
      expect(await closed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a list fetch still running at the stop writes nothing once aborted', async () => {
    let release = (_o: FetchOutcome) => {};
    deps.categoryLists.fetchList = async (url) => {
      fetched.push(url);
      return new Promise<FetchOutcome>((r) => {
        release = r;
      });
    };
    const res = await call('POST', '/api/categories/sources', {
      sourceType: 'url',
      value: 'https://lists.example.org/slow.txt',
    });
    expect(res.status).toBe(201);
    await vi.waitFor(() => expect(fetched).toHaveLength(1));
    expect(await tasks.close(1_000)).toBe(true);
    release({ ok: true, text: 'late.example.org\n' });
    await new Promise((r) => setTimeout(r, 10));
    const [row] = await q(
      'SELECT last_fetched_at, resolved_domains FROM category_list_sources WHERE user_id = $1',
      [userId],
    );
    expect(row.last_fetched_at).toBeNull();
  });
});

describe('parseDomainList', () => {
  it('keeps plausible domains of at most 253 characters', () => {
    expect(
      parseDomainList(`A.example\r\n#x.example\n-bad.example\nlocalhost\n${'a'.repeat(250)}.com\nok.io # c`),
    ).toEqual(['a.example', 'ok.io']);
  });
});
