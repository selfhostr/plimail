import { randomUUID } from 'node:crypto';
import { saveFilters } from '@plimail/sieve';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { AccountRow } from '../accounts/store.ts';
import { deleteUserAccount } from '../auth/accountDeletion.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from '../testing.ts';
import { appSieve } from './accountSieve.ts';
import { type FakeSieve, startFakeSieve } from './fakeManageSieve.ts';

let pg: TestDb;
let sieve: FakeSieve | null = null;
beforeAll(async () => {
  pg = await createTestDb();
});
afterAll(() => pg.close());
afterEach(async () => {
  await sieve?.close();
  sieve = null;
});

const MINE = 'keep;\r\n';

/** A user with one account whose mail server runs their own script, with Plimail's included in it. */
async function setup() {
  const server = await startFakeSieve({
    extensions: ['fileinto', 'include', 'vacation'],
    scripts: { mine: MINE },
    active: 'mine',
  });
  sieve = server;
  const deps = createTestDeps();
  deps.db = pg.db;
  deps.sieve = { port: server.port, timeoutMs: 1000 };
  const store = deps.mailAccounts.store;
  store.settings = { allowPrivateHosts: true, allowInsecureTls: true, allowNonstandardPorts: true };
  const name = `u${randomUUID().slice(0, 8)}`;
  const user = await pg.db
    .insertInto('users')
    .values({ username: name, password_hash: 'x' })
    .returning('id')
    .executeTakeFirstOrThrow();
  deps.users.add(user.id);
  const { app } = createTestApp(deps);
  const cookie = await loginCookie(deps, { userId: user.id });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'test' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  const made = await call('POST', '/api/accounts', {
    name: 'Ann',
    email_address: 'ann@example.org',
    imap_host: '127.0.0.1',
    auth_user: 'ann@example.org',
    auth_pass: 'secret',
  });
  const id = made.json.id as string;
  const row = store.accounts.get(id) as AccountRow;
  await pg.db
    .insertInto('email_accounts')
    .values({ id, user_id: user.id, name: 'Ann', email_address: 'ann@example.org' })
    .execute();
  await appSieve(deps).run(row, (s) =>
    saveFilters(s, {
      rules: [],
      vacation: { enabled: true, subject: 'Away', body: 'x', start: null, end: null, days: 3, addresses: [] },
    } as never),
  );
  expect(server.scripts.get('mine')).toContain('include');
  server.connections = 0;
  return { server, deps, store, call, id, userId: user.id };
}

it('asks nothing of the mail server unless the request says so', async () => {
  const { server, call, id } = await setup();
  expect((await call('DELETE', `/api/accounts/${id}`)).json).toEqual({ ok: true });
  expect(server.connections).toBe(0);
  expect(server.scripts.get('mine')).toContain('include');
});

it('stops the filters once the account is gone', async () => {
  const { server, store, call, id } = await setup();
  const r = await call('DELETE', `/api/accounts/${id}?serverFilters=off`);
  expect(r).toEqual({ status: 200, json: { ok: true, serverFilters: 'off' } });
  expect(store.accounts.has(id)).toBe(false);
  expect(server.scripts.get('mine')).toBe(MINE);
  expect(server.active).toBe('mine');
});

it('removes the account when the server does not answer, and says so when a reply is known to run there', async () => {
  for (const known of [false, true]) {
    const { server, store, call, id } = await setup();
    if (known)
      await sql`INSERT INTO mail_autoreply_settings (account_id, user_id, enabled, engine)
        SELECT id, user_id, true, 'sieve' FROM email_accounts WHERE id = ${id}`.execute(pg.db);
    await server.close();
    sieve = null;
    const r = await call('DELETE', `/api/accounts/${id}?serverFilters=off`);
    expect(r).toEqual({ status: 200, json: { ok: true, serverFilters: known ? 'failed' : 'unknown' } });
    expect(store.accounts.has(id)).toBe(false);
  }
});

it('refuses another value and removes nothing', async () => {
  const { store, call, id } = await setup();
  expect((await call('DELETE', `/api/accounts/${id}?serverFilters=on`)).status).toBe(400);
  expect(store.accounts.has(id)).toBe(true);
});

it('stops them when the user goes, deleted by an administrator or by themselves', async () => {
  const admin = await pg.db
    .insertInto('users')
    .values({ username: `a${randomUUID().slice(0, 8)}`, password_hash: 'x', is_admin: true })
    .returning('id')
    .executeTakeFirstOrThrow();
  for (const opts of [{ by: admin.id }, {}]) {
    const { server, deps, userId } = await setup();
    const info = vi.spyOn(deps.log, 'info');
    expect(await deleteUserAccount(deps, userId, opts)).toMatchObject({ outcome: 'deleted' });
    await vi.waitFor(() => expect(server.scripts.get('mine')).toBe(MINE));
    await vi.waitFor(() =>
      expect(info).toHaveBeenCalledWith(expect.objectContaining({ result: 'off' }), expect.any(String)),
    );
    await server.close();
  }
});

it('deletes the user although the mail server does not answer', async () => {
  const { server, deps, userId } = await setup();
  await server.close();
  sieve = null;
  expect(await deleteUserAccount(deps, userId)).toMatchObject({ outcome: 'deleted' });
});
