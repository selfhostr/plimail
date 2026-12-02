import { createDb } from '@plimail/core';
import type { ImapFlow, ListResponse } from 'imapflow';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WsEvent } from '../../events/index.ts';
import { syncFolderList } from './folderList.ts';
import type { SyncDeps } from './types.ts';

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

const entry = (path: string, specialUse?: string): ListResponse =>
  ({ path, name: path, delimiter: '/', specialUse, flags: new Set<string>() }) as unknown as ListResponse;

describe.skipIf(!url)('syncFolderList events (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let listed: ListResponse[];
  let events: WsEvent[];
  let deps: SyncDeps;

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('folder-list-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 't', 't@e.test') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  });
  beforeEach(async () => {
    await pool.query('DELETE FROM folders WHERE account_id = $1', [accountId]);
    listed = [entry('INBOX'), entry('Archive', '\\Archive')];
    events = [];
    deps = {
      db,
      log: silent,
      emit: (_a, e) => events.push(e),
      withClient: async (_a, fn) => fn({ list: async () => listed } as unknown as ImapFlow),
    };
  });
  afterAll(async () => {
    await pool.end();
  });

  const synced = () => events.filter((e) => e.type === 'folders_synced').length;

  it('emits folders_synced when the list changed, not on a LIST that changed nothing', async () => {
    await pool.query(`INSERT INTO folders (account_id, path, name) VALUES ($1, 'INBOX', 'INBOX')`, [
      accountId,
    ]);
    expect(await syncFolderList(deps, accountId)).toMatchObject({ changed: true });
    expect(synced()).toBe(1);

    expect(await syncFolderList(deps, accountId)).toMatchObject({ changed: false });
    expect(synced()).toBe(1);

    listed.push(entry('Projects'));
    await syncFolderList(deps, accountId);
    expect(synced()).toBe(2);

    listed = [entry('INBOX'), entry('Archive'), entry('Projects')];
    await syncFolderList(deps, accountId);
    expect(synced()).toBe(3);

    listed = [entry('INBOX'), entry('Archive')];
    expect(await syncFolderList(deps, accountId)).toMatchObject({ changed: true, pruned: ['Projects'] });
    expect(synced()).toBe(4);
  });

  it("does not announce a new account's first LIST, as the old engine's connect did not", async () => {
    expect(await syncFolderList(deps, accountId)).toMatchObject({ changed: true });
    expect(synced()).toBe(0);

    listed.push(entry('Projects'));
    await syncFolderList(deps, accountId);
    expect(synced()).toBe(1);
  });
});
