// accounts.setSyncedFolders (specs/api/accounts.md#accountssetsyncedfolders) and the `synced` field of
// mail.listFolders, on a real schema (PGlite, or the lab Postgres with PLIMAIL_TEST_DATABASE_URL).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';

const JSON_H = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

let n = 0;
async function setup() {
  const deps: TestDeps = createTestDeps({}, t.db);
  const { app } = createTestApp(deps);
  const user = async () => {
    const { rows } = await t.pool.query(
      'INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id',
      [`sync-${++n}-${Date.now()}`, 'x'],
    );
    const userId = rows[0].id as string;
    deps.users.add(userId);
    const { rows: acc } = await t.pool.query(
      "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'w', 'w@example.org') RETURNING id",
      [userId],
    );
    const accountId = acc[0].id as string;
    for (const path of ['INBOX', 'Sent', 'Archive', 'Archive/2025', 'Big'])
      await t.pool.query("INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, $2, $2, '/')", [
        accountId,
        path,
      ]);
    return { userId, accountId, cookie: await loginCookie(deps, { userId }) };
  };
  const call = async (cookie: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { ...JSON_H, cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  const excluded = async (accountId: string) =>
    (
      await t.pool.query('SELECT path FROM folder_sync_exclusions WHERE account_id = $1 ORDER BY path', [
        accountId,
      ])
    ).rows.map((r) => r.path);
  const synced = async (cookie: string, accountId: string) =>
    Object.fromEntries(
      (await call(cookie, 'GET', `/api/accounts/${accountId}/folders`)).json.map(
        (f: { path: string; synced: boolean }) => [f.path, f.synced],
      ),
    );
  return { deps, call, user, excluded, synced };
}

describe('accounts.setSyncedFolders', () => {
  it('every folder is synced until a choice is saved', async () => {
    const s = await setup();
    const ann = await s.user();
    expect(await s.synced(ann.cookie, ann.accountId)).toEqual({
      INBOX: true,
      Sent: true,
      Archive: true,
      'Archive/2025': true,
      Big: true,
    });
  });

  it('leaves out the folders not listed, keeps INBOX, and tells the engine', async () => {
    const s = await setup();
    const ann = await s.user();
    const r = await s.call(ann.cookie, 'PUT', `/api/accounts/${ann.accountId}/synced-folders`, {
      paths: ['Sent', 'Archive', 'Sent'],
    });
    expect(r).toEqual({ status: 200, json: { ok: true } });
    expect(await s.excluded(ann.accountId)).toEqual(['Archive/2025', 'Big']);
    expect(await s.synced(ann.cookie, ann.accountId)).toEqual({
      INBOX: true,
      Sent: true,
      Archive: true,
      'Archive/2025': false,
      Big: false,
    });
    expect(s.deps.engine.calls.filter((c) => c.method === 'reloadSyncSelection')).toEqual([
      { method: 'reloadSyncSelection', args: [ann.accountId] },
    ]);
  });

  it('replaces the previous choice; INBOX alone leaves out everything else', async () => {
    const s = await setup();
    const ann = await s.user();
    const put = (paths: string[]) =>
      s.call(ann.cookie, 'PUT', `/api/accounts/${ann.accountId}/synced-folders`, { paths });
    expect((await put(['INBOX'])).status).toBe(200);
    expect(await s.excluded(ann.accountId)).toEqual(['Archive', 'Archive/2025', 'Big', 'Sent']);
    expect((await put(['inbox', 'Sent', 'Archive', 'Archive/2025', 'Big'])).status).toBe(200);
    expect(await s.excluded(ann.accountId)).toEqual([]);
  });

  it('refuses an unknown folder, an empty or oversized list, without changing the choice', async () => {
    const s = await setup();
    const ann = await s.user();
    const url = `/api/accounts/${ann.accountId}/synced-folders`;
    await s.call(ann.cookie, 'PUT', url, { paths: ['Sent'] });
    const before = await s.excluded(ann.accountId);
    expect(await s.call(ann.cookie, 'PUT', url, { paths: ['Sent', 'Nope'] })).toEqual({
      status: 400,
      json: { error: 'Unknown folder: Nope' },
    });
    const bad = { error: 'paths must be a list of 1 to 2000 folder paths' };
    for (const body of [
      { paths: [] },
      {},
      { paths: 'Sent' },
      { paths: [''] },
      { paths: Array(2001).fill('Sent') },
    ])
      expect(await s.call(ann.cookie, 'PUT', url, body)).toEqual({ status: 400, json: bad });
    expect(await s.call(ann.cookie, 'PUT', '/api/accounts/nope/synced-folders', { paths: ['Sent'] })).toEqual(
      {
        status: 400,
        json: { error: 'Invalid id' },
      },
    );
    expect(await s.excluded(ann.accountId)).toEqual(before);
  });

  it("another user's account is not found and its choice is untouched (INV-24)", async () => {
    const s = await setup();
    const ann = await s.user();
    const bob = await s.user();
    const r = await s.call(ann.cookie, 'PUT', `/api/accounts/${bob.accountId}/synced-folders`, {
      paths: ['INBOX'],
    });
    expect(r).toEqual({ status: 404, json: { error: 'Account not found' } });
    expect(await s.excluded(bob.accountId)).toEqual([]);
    expect(s.deps.engine.calls.filter((c) => c.method === 'reloadSyncSelection')).toEqual([]);
  });

  it('answers 200 when the engine cannot take the choice now: it is saved', async () => {
    const s = await setup();
    const ann = await s.user();
    (s.deps.engine as unknown as { reloadSyncSelection(): Promise<void> }).reloadSyncSelection = async () => {
      throw new Error('db gone');
    };
    const r = await s.call(ann.cookie, 'PUT', `/api/accounts/${ann.accountId}/synced-folders`, {
      paths: ['Sent'],
    });
    expect(r.status).toBe(200);
    expect(await s.excluded(ann.accountId)).toEqual(['Archive', 'Archive/2025', 'Big']);
  });
});

describe('the choice follows mail.deleteFolder and mail.renameFolder', () => {
  it('a deleted left-out folder takes its exclusion along; a renamed one keeps it, subtree included', async () => {
    const s = await setup();
    const ann = await s.user();
    for (const path of ['INBOX', 'Sent', 'Archive', 'Archive/2025', 'Big'])
      s.deps.engine.addFolder(ann.accountId, path);
    await s.call(ann.cookie, 'PUT', `/api/accounts/${ann.accountId}/synced-folders`, { paths: ['Sent'] });
    expect(await s.excluded(ann.accountId)).toEqual(['Archive', 'Archive/2025', 'Big']);
    const reloads = () => s.deps.engine.calls.filter((c) => c.method === 'reloadSyncSelection').length;
    const before = reloads();

    const del = await s.call(ann.cookie, 'POST', '/api/mail/folders/delete', {
      accountId: ann.accountId,
      path: 'Big',
    });
    expect(del.status).toBe(200);
    expect(await s.excluded(ann.accountId)).toEqual(['Archive', 'Archive/2025']);

    const ren = await s.call(ann.cookie, 'POST', '/api/mail/folders/rename', {
      accountId: ann.accountId,
      oldPath: 'Archive',
      newName: 'Old',
    });
    expect(ren.status).toBe(200);
    expect(await s.excluded(ann.accountId)).toEqual(['Old', 'Old/2025']);
    expect(await s.synced(ann.cookie, ann.accountId)).toEqual({
      INBOX: true,
      Sent: true,
      Old: false,
      'Old/2025': false,
    });
    expect(reloads()).toBe(before + 2);
  });
});
