// The accounts store and routes against a real PostgreSQL holding the production schema (the lab's, port 5433).
// Skipped unless PLIMAIL_TEST_DATABASE_URL is set; the Lab workflow sets it. See test/README.md.
import { randomUUID } from 'node:crypto';
import { createLogger, decrypt } from '@plimail/core';
import { PushStore } from '@plimail/push';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryAccountStore } from '../src/accounts/memoryStore.ts';
import { PgAccountStore } from '../src/accounts/pgStore.ts';
import type { AccountStore, NewAccount } from '../src/accounts/store.ts';
import { ConnectionPolicy } from '../src/accounts/support.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  testAccountsDeps,
} from '../src/testing.ts';
import { PgUserDirectory } from '../src/users.ts';

const url = testDatabaseUrl();
// Top-level await: the database is needed while the suites are being declared. Skipped without a server.
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);

const newAccount = (over: Partial<NewAccount> = {}): NewAccount => ({
  name: 'Work',
  sender_name: null,
  email_address: 'me@example.org',
  color: '#6366f1',
  icon: null,
  protocol: 'imap',
  imap_host: 'imap.example.org',
  imap_port: 993,
  imap_tls: true,
  imap_skip_tls_verify: false,
  smtp_host: 'smtp.example.org',
  smtp_port: 587,
  smtp_tls: 'STARTTLS',
  auth_user: 'me',
  auth_pass: 'enc:v1:aa:bb:cc',
  smtp_auth_user: null,
  smtp_auth_pass: null,
  signature: null,
  signature_enabled: true,
  ...over,
});

/** What every AccountStore must do, run on the Map store and on Postgres. */
function storeSuite(name: string, make: () => Promise<{ store: AccountStore; a: string; b: string }>) {
  describe(`account store: ${name}`, () => {
    it('keeps the notification folders: INBOX by default, set, replaced, and with other columns', async () => {
      const { store, a, b } = await make();
      const one = await store.insert(a, newAccount());
      expect(one.notification_folders).toEqual(['INBOX']);
      const set = await store.update(a, one.id, { notification_folders: ['INBOX', 'Work'] });
      expect(set?.notification_folders).toEqual(['INBOX', 'Work']);
      const both = await store.update(a, one.id, { notification_folders: [], name: 'Renamed' });
      expect([both?.name, both?.notification_folders]).toEqual(['Renamed', []]);
      const plain = await store.update(a, one.id, { name: 'Again' });
      expect(plain?.notification_folders).toEqual([]);
      expect((await store.find(a, one.id))?.notification_folders).toEqual([]);
      expect(await store.update(b, one.id, { notification_folders: ['INBOX'] })).toBeNull();
      expect((await store.find(a, one.id))?.notification_folders).toEqual([]);
    });

    it('inserts at the end of the user sidebar and applies the defaults', async () => {
      const { store, a, b } = await make();
      const one = await store.insert(a, newAccount());
      const two = await store.insert(a, newAccount({ name: 'Two' }));
      const foreign = await store.insert(b, newAccount({ name: 'Foreign' }));
      expect([one.sort_order, two.sort_order, foreign.sort_order]).toEqual([0, 1, 0]);
      expect(one).toMatchObject({
        enabled: true,
        include_in_unified_inbox: true,
        notifications_muted: false,
        folder_mappings: {},
        auto_cc_addresses: [],
        auto_bcc_addresses: [],
        categorization_enabled: false,
        oauth_provider: null,
        sync_error: null,
      });
      expect(one.created_at).toBeInstanceOf(Date);
      expect((await store.list(a)).map((r) => r.id)).toEqual([one.id, two.id]);
      expect(await store.find(b, one.id)).toBeNull();
    });

    it('updates a patch, scoped to the owner, with arrays and JSON', async () => {
      const { store, a, b } = await make();
      const acc = await store.insert(a, newAccount());
      const patch = {
        name: 'New',
        folder_mappings: { sent: 'Sent Items' },
        auto_cc_addresses: ['x@y.co'],
        notifications_muted: true,
      };
      expect(await store.update(b, acc.id, patch)).toBeNull();
      const updated = await store.update(a, acc.id, patch);
      expect(updated).toMatchObject(patch);
      expect(await store.find(a, acc.id)).toMatchObject(patch);
    });

    it('reorders only with exactly the owner accounts, in one go', async () => {
      const { store, a, b } = await make();
      const [x, y, z] = [
        await store.insert(a, newAccount()),
        await store.insert(a, newAccount()),
        await store.insert(a, newAccount()),
      ];
      const foreign = await store.insert(b, newAccount());
      expect(await store.setOrder(a, [x.id, y.id])).toBe(false);
      expect(await store.setOrder(a, [x.id, y.id, y.id])).toBe(false);
      expect(await store.setOrder(a, [x.id, y.id, foreign.id])).toBe(false);
      expect((await store.list(a)).map((r) => r.id)).toEqual([x.id, y.id, z.id]);
      expect(await store.setOrder(a, [z.id, x.id, y.id])).toBe(true);
      expect((await store.list(a)).map((r) => [r.id, r.sort_order])).toEqual([
        [z.id, 0],
        [x.id, 1],
        [y.id, 2],
      ]);
      expect((await store.find(b, foreign.id))?.sort_order).toBe(0);
    });

    it('records and clears the sync error', async () => {
      const { store, a } = await make();
      const acc = await store.insert(a, newAccount());
      await store.setSyncError(acc.id, 'boom', 'auth_failed');
      expect(await store.find(a, acc.id)).toMatchObject({
        sync_error: 'boom',
        sync_error_code: 'auth_failed',
      });
      await store.setSyncError(acc.id, null, null);
      expect(await store.find(a, acc.id)).toMatchObject({ sync_error: null, sync_error_code: null });
    });

    it('keeps aliases per account, oldest first, owner scoped, and deletes them with the account', async () => {
      const { store, a, b } = await make();
      const acc = await store.insert(a, newAccount());
      const other = await store.insert(a, newAccount());
      const one = await store.insertAlias(acc.id, {
        name: 'One',
        email: '1@x.co',
        reply_to: null,
        signature: null,
      });
      const two = await store.insertAlias(acc.id, {
        name: 'Two',
        email: '2@x.co',
        reply_to: 'r@x.co',
        signature: null,
      });
      await store.insertAlias(other.id, { name: 'Other', email: 'o@x.co', reply_to: null, signature: null });
      expect((await store.aliasesOf([acc.id])).map((r) => r.id)).toEqual([one.id, two.id]);
      expect(await store.findAlias(b, acc.id, one.id)).toBeNull();
      expect(await store.findAlias(a, other.id, one.id)).toBeNull();
      expect(await store.findAlias(a, acc.id, one.id)).toMatchObject({ name: 'One' });
      expect(await store.updateAlias(one.id, { name: 'Uno', email: 'u@x.co', reply_to: null })).toMatchObject(
        { name: 'Uno', email: 'u@x.co' },
      );
      expect(await store.deleteAlias(two.id)).toBe(true);
      expect(await store.deleteAlias(two.id)).toBe(false);
      expect(await store.delete(b, acc.id)).toBe(false);
      expect(await store.delete(a, acc.id)).toBe(true);
      expect(await store.aliasesOf([acc.id])).toEqual([]);
      expect(await store.find(a, acc.id)).toBeNull();
      expect((await store.aliasesOf([other.id])).length).toBe(1);
    });

    it('adopts a signature into the library and assigns it, to an account or an alias', async () => {
      const { store, a } = await make();
      const acc = await store.insert(a, newAccount({ signature: '<p>Hi</p>' }));
      const alias = await store.insertAlias(acc.id, {
        name: 'A',
        email: 'a@x.co',
        reply_to: null,
        signature: '<p>Al</p>',
      });
      const forAccount = await store.adoptSignature(
        a,
        { accountId: acc.id },
        { name: 'Work (me@example.org)', html: '<p>Hi</p>' },
      );
      const forAlias = await store.adoptSignature(
        a,
        { accountId: acc.id, aliasId: alias.id },
        { name: 'A (a@x.co)', html: '<p>Al</p>' },
      );
      expect(forAccount).toEqual({ id: expect.any(String), html: '<p>Hi</p>' });
      expect(await store.find(a, acc.id)).toMatchObject({
        signature_id: forAccount?.id,
        signature: '<p>Hi</p>',
      });
      expect((await store.aliasesOf([acc.id]))[0]).toMatchObject({ signature_id: forAlias?.id });
      expect(await store.adoptSignature(a, { accountId: acc.id }, { name: 'Empty', html: '  ' })).toBeNull();
    });
  });
}

storeSuite('memory', async () => ({ store: new MemoryAccountStore(), a: randomUUID(), b: randomUUID() }));

describe.skipIf(!url)('postgres', () => {
  const log = createLogger({ logLevel: 'silent' });
  const { db, pool, close } = testDb;
  const pg = new PgAccountStore(db);
  const created: string[] = [];

  const makeUser = async () => {
    const r = await pool.query(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [
      `acc-test-${randomUUID()}`,
    ]);
    created.push(r.rows[0].id);
    return r.rows[0].id as string;
  };

  afterAll(async () => {
    // Accounts, aliases and signatures go with their user.
    if (created.length) await pool.query('DELETE FROM users WHERE id = ANY($1)', [created]);
    await close();
  });

  storeSuite('postgres', async () => ({ store: pg, a: await makeUser(), b: await makeUser() }));

  describe('postgres only', () => {
    it('gives the push store the same folders, and removes them with the account', async () => {
      const user = await makeUser();
      const acc = await pg.insert(user, newAccount());
      const push = new PushStore(db);
      expect((await push.accountState(acc.id))?.folders).toEqual(['INBOX']);
      await pg.update(user, acc.id, { notification_folders: ['Work', 'Lists/News'] });
      expect(await push.accountState(acc.id)).toMatchObject({
        userId: user,
        folders: ['Work', 'Lists/News'],
      });
      await pg.delete(user, acc.id);
      expect(
        (await pool.query('SELECT 1 FROM account_notification_folders WHERE account_id = $1', [acc.id])).rows,
      ).toEqual([]);
    });

    it('lists the selectable folders by path', async () => {
      const user = await makeUser();
      const acc = await pg.insert(user, newAccount());
      await pool.query(
        `INSERT INTO folders (account_id, name, path, no_select) VALUES ($1,'INBOX','INBOX',false), ($1,'Zed','Zed',false), ($1,'[Gmail]','[Gmail]',true)`,
        [acc.id],
      );
      expect(await pg.selectableFolders(acc.id)).toEqual(['INBOX', 'Zed']);
    });

    it('cascades the delete to folders and messages', async () => {
      const user = await makeUser();
      const acc = await pg.insert(user, newAccount());
      await pool.query(`INSERT INTO folders (account_id, name, path) VALUES ($1,'INBOX','INBOX')`, [acc.id]);
      await pool.query(
        `INSERT INTO messages (account_id, uid, folder, subject) VALUES ($1, 1, 'INBOX', 's')`,
        [acc.id],
      );
      expect(await pg.delete(user, acc.id)).toBe(true);
      for (const t of ['folders', 'messages']) {
        const r = await pool.query(`SELECT count(*)::int AS n FROM ${t} WHERE account_id = $1`, [acc.id]);
        expect([t, r.rows[0].n]).toEqual([t, 0]);
      }
    });

    it('reads the connection settings from system_settings, absent means off', async () => {
      const keys = ['allow_private_hosts', 'allow_nonstandard_ports', 'allow_insecure_tls'];
      const saved = await pool.query('SELECT key, value FROM system_settings WHERE key = ANY($1)', [keys]);
      try {
        await pool.query('DELETE FROM system_settings WHERE key = ANY($1)', [keys]);
        expect(await pg.connectionSettings()).toEqual({
          allowPrivateHosts: false,
          allowInsecureTls: false,
          allowNonstandardPorts: false,
        });
        await pool.query(
          `INSERT INTO system_settings (key, value) VALUES ('allow_private_hosts','true'), ('allow_nonstandard_ports','false')`,
        );
        expect(await pg.connectionSettings()).toEqual({
          allowPrivateHosts: true,
          allowInsecureTls: false,
          allowNonstandardPorts: false,
        });
      } finally {
        await pool.query('DELETE FROM system_settings WHERE key = ANY($1)', [keys]);
        for (const r of saved.rows)
          await pool.query('INSERT INTO system_settings (key, value) VALUES ($1,$2)', [r.key, r.value]);
      }
    });

    it('serves the routes end to end on the real schema', async () => {
      const user = await makeUser();
      const deps = createTestDeps();
      const accounts = testAccountsDeps();
      deps.users = new PgUserDirectory(db, log) as never;
      Object.assign(deps, {
        mailAccounts: { ...accounts, store: pg, policy: new ConnectionPolicy(() => pg.connectionSettings()) },
      });
      const { app } = createTestApp(deps);
      const cookie = await loginCookie(deps, { userId: user });
      const call = async (method: string, path: string, body?: unknown) => {
        const res = await app.request(path, {
          method,
          headers: { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json', cookie },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: res.status, json: JSON.parse(await res.text()) };
      };

      const made = await call('POST', '/api/accounts', {
        name: 'Lab',
        email_address: 'u5@lab.test',
        imap_host: 'imap.example.org',
        smtp_host: 'smtp.example.org',
        auth_user: 'u5',
        auth_pass: 'p@ss',
        icon: '🦊',
        signature: '<p>Cheers</p>',
      });
      expect(made.status).toBe(200);
      expect(made.json).toMatchObject({ sort_order: 0, imap_tls: true, icon: '🦊', enabled: true });
      expect(made.json.signature_id).toMatch(/^[0-9a-f-]{36}$/);
      const row = await pool.query('SELECT auth_pass FROM email_accounts WHERE id = $1', [made.json.id]);
      expect(row.rows[0].auth_pass).toMatch(/^enc:v1:/);
      expect(decrypt(row.rows[0].auth_pass, TEST_ENCRYPTION_KEY)).toBe('p@ss');

      const second = await call('POST', '/api/accounts', { name: 'Two', email_address: 'two@lab.test' });
      expect(second.json.sort_order).toBe(1);
      expect(
        (await call('PATCH', '/api/accounts/order', { ids: [second.json.id, made.json.id] })).status,
      ).toBe(200);
      const put = await call('PUT', `/api/accounts/${made.json.id}`, {
        imap_port: 143,
        auth_pass: 'p@ss',
        auto_bcc_addresses: ['b@x.co'],
        folder_mappings: { sent: 'Sent' },
      });
      expect(put.json).toMatchObject({
        imap_tls: false,
        auto_bcc_addresses: ['b@x.co'],
        folder_mappings: { sent: 'Sent' },
      });
      const al = await call('POST', `/api/accounts/${made.json.id}/aliases`, {
        name: 'Al',
        email: 'al@lab.test',
      });
      const list = await call('GET', '/api/accounts');
      expect(list.json.map((a: any) => a.id)).toEqual([second.json.id, made.json.id]);
      expect(list.json[1].aliases.map((a: any) => a.id)).toEqual([al.json.id]);
      expect((await call('DELETE', `/api/accounts/${made.json.id}`)).json).toEqual({ ok: true });
      expect((await call('GET', '/api/accounts')).json).toHaveLength(1);
    });
  });
});
