// diagnostics.report (specs/api/system.md#diagnosticsreport).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { accountRef, DIAGNOSTICS_MAX, providerOf, registerDiagnosticsRoutes } from './diagnostics.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];

async function insert(table: string, row: Row): Promise<string> {
  const cols = Object.keys(row);
  const [r] = await q(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(row),
  );
  return r?.id as string;
}

const SALT = 'ab12cd34ef56ab12cd34ef56ab12cd34';

async function world() {
  const deps: TestDeps = createTestDeps();
  deps.db = t.db;
  const { app } = createTestApp(deps, { routes: [registerDiagnosticsRoutes] });
  async function user() {
    const tag = `d-${++n}-${randomUUID().slice(0, 8)}`;
    const userId = await insert('users', { username: tag, password_hash: 'x' });
    deps.users.add(userId);
    const cookie = await loginCookie(deps, { userId });
    const account = (extra: Row = {}) =>
      insert('email_accounts', {
        user_id: userId,
        name: `Name of ${tag}`,
        email_address: `${tag}@private.example`,
        imap_host: `imap.${tag}.example`,
        auth_user: `login-${tag}`,
        auth_pass: `secret-${tag}`,
        ...extra,
      });
    return { userId, cookie, tag, account };
  }
  const post = (cookie: string, body: unknown = { salt: SALT }) =>
    app.request('/api/diagnostics/report', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify(body),
    });
  return { deps, user, post, app };
}

describe('diagnostics.report', () => {
  it('needs a session', async () => {
    const w = await world();
    expect((await w.post('')).status).toBe(401);
  });

  it('reports the own accounts with counters and the engine state, by pseudonym', async () => {
    const w = await world();
    const ann = await w.user();
    const id = await ann.account({ sort_order: 0, imap_host: 'imap.gmail.com' });
    const off = await ann.account({ sort_order: 1, enabled: false });
    await q("INSERT INTO folders (account_id, name, path) VALUES ($1, 'INBOX', 'INBOX'), ($1, 'X', 'X')", [
      id,
    ]);
    await q("INSERT INTO messages (account_id, uid, subject) VALUES ($1, 1, 'a'), ($1, 2, 'b')", [id]);
    await q('INSERT INTO messages (account_id, uid, is_deleted) VALUES ($1, 3, true)', [id]);
    await q(
      "INSERT INTO pending_flag_pushes (account_id, folder, uid, add_flags) VALUES ($1, 'INBOX', 1, '{\\Seen}')",
      [id],
    );
    await w.deps.engine.start(id);
    w.deps.engine.fail(id, 'boom');
    w.deps.engine.fail(id, 'boom 2');

    const res = await w.post(ann.cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.salt).toBe(SALT);
    expect(body.database).toMatchObject({ ok: true });
    expect(body.database.migrations.count).toBeGreaterThan(0);
    expect(body.totals).toEqual({ accounts: 2, folders: 2, messages: 2, pendingFlagPushes: 1 });
    const [a, b] = body.accounts;
    expect(a).toMatchObject({
      ref: accountRef(SALT, id),
      provider: 'gmail',
      authType: 'password',
      state: 'failed',
      connected: false,
      folders: 2,
      messages: 2,
      pendingFlagPushes: 1,
      recentErrors: { connection: 2 },
    });
    expect(b).toMatchObject({ ref: accountRef(SALT, off), enabled: false, state: 'stopped', folders: 0 });
    expect(a.ref).not.toBe(accountRef('ff'.repeat(16), id));
  });

  it("never shows another user's accounts", async () => {
    const w = await world();
    const ann = await w.user();
    const bob = await w.user();
    const bobs = await bob.account();
    await ann.account();
    await q('INSERT INTO messages (account_id, uid) VALUES ($1, 1)', [bobs]);
    const body = (await (await w.post(ann.cookie)).json()) as any;
    expect(body.accounts).toHaveLength(1);
    expect(body.totals.messages).toBe(0);
    expect(JSON.stringify(body)).not.toContain(accountRef(SALT, bobs));
  });

  it('carries no address, name, host, login, password, id, folder, subject nor error text', async () => {
    const w = await world();
    const ann = await w.user();
    const id = await ann.account({
      sync_error: 'LOGIN failed for x@private.example',
      sync_error_code: 'auth_failed',
    });
    await q(
      "INSERT INTO folders (account_id, name, path) VALUES ($1, 'Client Secret Invoices', 'Client Secret Invoices')",
      [id],
    );
    await q(
      "INSERT INTO messages (account_id, uid, subject, from_email, from_name) VALUES ($1, 1, 'Quarterly layoffs', 'boss@corp.example', 'The Boss')",
      [id],
    );
    await w.deps.engine.start(id);
    w.deps.engine.fail(id, `AUTHENTICATIONFAILED imap.${ann.tag}.example 10.1.2.3 secret-${ann.tag}`);

    // salt absent: the server draws one
    const res = await w.post(ann.cookie, {});
    const text = await res.text();
    const known = [
      ann.userId,
      id,
      ann.tag,
      `Name of ${ann.tag}`,
      `${ann.tag}@private.example`,
      `imap.${ann.tag}.example`,
      `login-${ann.tag}`,
      `secret-${ann.tag}`,
      'private.example',
      'Client Secret Invoices',
      'Quarterly layoffs',
      'boss@corp.example',
      'The Boss',
      '10.1.2.3',
      'AUTHENTICATIONFAILED',
    ];
    for (const v of known) expect(text, v).not.toContain(v);
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.-]+/);
    expect((JSON.parse(text) as any).accounts[0]).toMatchObject({
      provider: 'imap',
      syncErrorCode: 'auth_failed',
    });
  });

  it('refuses a malformed salt', async () => {
    const w = await world();
    const ann = await w.user();
    expect((await w.post(ann.cookie, { salt: 'short' })).status).toBe(400);
    expect((await w.post(ann.cookie, { salt: 'z'.repeat(20) })).status).toBe(400);
  });

  it('limits one user, not the others', async () => {
    const w = await world();
    const ann = await w.user();
    const bob = await w.user();
    for (let i = 0; i < DIAGNOSTICS_MAX; i++) expect((await w.post(ann.cookie)).status).toBe(200);
    expect((await w.post(ann.cookie)).status).toBe(429);
    expect((await w.post(bob.cookie)).status).toBe(200);
  });
});

describe('accountRef', () => {
  it('is HMAC-SHA256 keyed by the salt, 10 hex characters (the web computes the same)', () => {
    // Same vector as diagnostics.test.ts in apps/web/src/settings/system
    expect(accountRef(SALT, 'acct-1')).toBe('d6efe77320');
  });
});

describe('providerOf', () => {
  it('labels a known host and hides any other', () => {
    expect(providerOf('imap.gmail.com', null)).toBe('gmail');
    expect(providerOf(null, 'microsoft')).toBe('outlook');
    expect(providerOf('mail.my-company.example', null)).toBe('imap');
    expect(providerOf(null, null)).toBe('unknown');
  });
});
