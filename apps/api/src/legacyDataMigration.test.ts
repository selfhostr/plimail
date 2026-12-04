// The G4 data step (scripts/migrate-legacy-data.sql + scripts/resync-sequences.sql, run by
// deploy/cutover/migrate-data.sh) on the real schema of the old backend (PGlite): a synthetic MailFlow
// dataset, then a dry run, a run, a second run, a revert, and the converted preferences read by the API.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { Preferences } from '@plimail/contract';
import type { DB } from '@plimail/core';
import { Kysely } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureBaseSchema } from './baseline.ts';
import { applyMigrations } from './migrations.ts';
import { sequencesBehind } from './sequences.ts';
import { PGLITE_EXTENSIONS } from './testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from './testing.ts';

const migrateSql = readFileSync(new URL('../scripts/migrate-legacy-data.sql', import.meta.url), 'utf8');
const resyncSql = readFileSync(new URL('../scripts/resync-sequences.sql', import.meta.url), 'utf8');

const U1 = '00000000-0000-0000-0000-000000000001';
const U2 = '00000000-0000-0000-0000-000000000002';
const U3 = '00000000-0000-0000-0000-000000000003';
/** Preferences that are not an object (a JSON scalar, a list): left as they are, never a failure. */
const U4 = '00000000-0000-0000-0000-000000000004';
const U5 = '00000000-0000-0000-0000-000000000005';
const ACC = '00000000-0000-0000-0000-0000000000aa';
const ACC2 = '00000000-0000-0000-0000-0000000000bb';

/** Preferences as MailFlow's frontend and backend left them, odd values included. */
const LEGACY_U1 = {
  theme: 'selfhostr',
  hiddenFolders: { [ACC]: ['Junk', 'Archive/2020', 'Junk', 7], [ACC2]: ['Spam'], broken: 'x' },
  autoLockMinutes: 5,
  imageWhitelist: {
    addresses: [' Bob@Example.COM ', 'bob@example.com', 3],
    domains: ['.News.example.org', '@shop.example', '', '@ spaced.example'],
  },
  aiActions: [
    { id: 'a1', label: 'Summarize', prompt: 'Summarize this' },
    { id: '', label: 'no id', prompt: 'dropped' },
    'junk',
  ],
  pageSize: 50,
  sidebarWidth: '240',
  markReadDelay: 3,
  folderSyncInterval: '0900',
  threadedView: 'true',
  showAppBadge: 0,
  listSort: { 'all:INBOX': { sort: 'from' }, 'all:Sent': { sort: 'date' }, 'all:Bad': { sort: 'size' } },
  replyDefault: 'weird',
  markReadBehavior: 'delay',
  hoverActionSet: ['delete', 'star', 'nope'],
  favoriteFolders: [{ accountId: ACC, path: 'INBOX' }],
  recentFolders: null,
  shortcuts: { compose: 'c' },
  expandedAccounts: { [ACC]: true },
  unknownKey: { kept: true },
};
const LEGACY_U2 = { theme: 'nord', pageSize: '75', hiddenFolders: [`${ACC}:Junk`], autoLockMinutes: '15' };

const CONVERTED_U1 = {
  theme: 'selfhostr',
  hiddenFolders: [`${ACC}:Junk`, `${ACC}:Archive/2020`, `${ACC2}:Spam`],
  autoLockMinutes: '5',
  imageWhitelist: {
    addresses: ['bob@example.com'],
    domains: ['news.example.org', 'shop.example', 'spaced.example'],
  },
  aiActions: [{ id: 'a1', label: 'Summarize', prompt: 'Summarize this' }],
  pageSize: '50',
  sidebarWidth: '240',
  markReadDelay: '3',
  folderSyncInterval: '900',
  threadedView: true,
  showAppBadge: false,
  listSort: { 'all:INBOX': { sort: 'from', dir: 'desc', starredFirst: false } },
  markReadBehavior: 'delay',
  hoverActionSet: ['star', 'delete'],
  favoriteFolders: [{ accountId: ACC, path: 'INBOX' }],
  shortcuts: { compose: 'c' },
  expandedAccounts: { [ACC]: true },
  unknownKey: { kept: true },
};

/** What deploy/cutover/migrate-data.sh sends to psql, without the final COMMIT or ROLLBACK. */
function stepSql(mode: 'apply' | 'revert' | 'counts', dry: boolean): string {
  return [
    'BEGIN ISOLATION LEVEL REPEATABLE READ;',
    `SET LOCAL plimail.migrate_mode = '${mode}';`,
    `SET LOCAL plimail.dry_run = '${dry || mode === 'counts' ? 'on' : 'off'}';`,
    migrateSql,
    mode === 'apply' ? resyncSql : '',
  ].join('\n');
}

type Volume = { metric: string; key: string; before: string | null; after: string | null };

describe('G4 data step on a MailFlow database', () => {
  let client: PGlite;
  let db: Kysely<DB>;
  const q = async <T = Record<string, unknown>>(text: string, values?: unknown[]) =>
    (await client.query<T>(text, values)).rows;
  const prefsOf = async (id: string) =>
    (
      await q<{ preferences: Record<string, unknown> }>('SELECT preferences FROM users WHERE id = $1', [id])
    )[0]?.preferences;

  /** Runs the step; the volumes it reports, or the error it raised (the transaction is then rolled back). */
  async function step(mode: 'apply' | 'revert', dry = false, between = ''): Promise<Volume[]> {
    try {
      await client.exec(stepSql(mode, dry));
      if (between) await client.exec(between);
      const rows = await q<Volume>(
        'SELECT metric, key, before::text AS before, after::text AS after FROM pg_temp.plimail_migrate_finish()',
      );
      await client.exec(dry ? 'ROLLBACK' : 'COMMIT');
      return rows;
    } catch (err) {
      await client.exec('ROLLBACK').catch(() => {});
      throw err;
    }
  }

  beforeAll(async () => {
    client = new PGlite({ extensions: PGLITE_EXTENSIONS, parsers: { 20: (v: string) => v } });
    db = new Kysely<DB>({ dialect: new PGliteDialect(client) });
    await ensureBaseSchema(db);
    await applyMigrations(db);
    // A data-only load: rows with their ids and revisions, sequences still at their start.
    await q(
      `INSERT INTO users (id, username, preferences)
       VALUES ($1, $2, $3), ($4, $5, $6), ($7, $8, $9), ($10, 'u4', '"oops"'), ($11, 'u5', '[1, "x"]')`,
      [U1, 'u1', JSON.stringify(LEGACY_U1), U2, 'u2', JSON.stringify(LEGACY_U2), U3, 'u3', '{}', U4, U5],
    );
    await q(
      `INSERT INTO email_accounts (id, user_id, name, email_address)
       VALUES ($1, $2, 'A', 'a@x.org'), ($3, $2, 'B', 'b@x.org')`,
      [ACC, U1, ACC2],
    );
    await q(
      `INSERT INTO folders (account_id, path, name, server_count_revision, status_attempt_revision)
       VALUES ($1, 'INBOX', 'INBOX', 4200, 4100), ($1, 'Junk', 'Junk', 17, 4321)`,
      [ACC],
    );
    for (const [uid, folder] of [
      [1, 'INBOX'],
      [2, 'INBOX'],
      [3, 'Junk'],
      [4, 'INBOX'],
    ] as const) {
      await q('INSERT INTO messages (account_id, uid, folder, message_id) VALUES ($1, $2, $3, $4)', [
        ACC,
        uid,
        folder,
        `<m${uid}@x>`,
      ]);
    }
    await q(
      "INSERT INTO auth_events (id, event_type, success) VALUES (41, 'login', true), (42, 'login', false)",
    );
  });
  afterAll(() => client?.close());

  it('dry run: reports the conversion and the volumes, writes nothing, moves no sequence', async () => {
    const before = await sequencesBehind(db);
    expect(before.map((b) => b.sequence).sort()).toEqual(['auth_events_id_seq', 'folder_status_revision']);
    const volumes = await step('apply', true);
    expect(volumes).toContainEqual({ metric: 'rows', key: 'messages', before: '4', after: '4' });
    expect(volumes).toContainEqual({
      metric: 'messages per folder',
      key: `${ACC}:INBOX`,
      before: '3',
      after: '3',
    });
    expect(volumes).toContainEqual({
      metric: 'email_accounts per user_id',
      key: U1,
      before: '2',
      after: '2',
    });
    expect(await prefsOf(U1)).toEqual(LEGACY_U1);
    expect(await q("SELECT to_regclass('cutover_preferences_backup') AS t")).toEqual([{ t: null }]);
    expect(await sequencesBehind(db)).toEqual(before);
  });

  it('run: converts the preferences, keeps the originals, moves every sequence past its rows', async () => {
    await step('apply');
    expect(await prefsOf(U1)).toEqual(CONVERTED_U1);
    expect(await prefsOf(U2)).toEqual({ ...LEGACY_U2, theme: 'system' });
    expect(await prefsOf(U3)).toEqual({});
    const backup = await q<{ user_id: string; key: string; original: unknown; converted: unknown }>(
      'SELECT user_id, key, original, converted FROM cutover_preferences_backup ORDER BY user_id, key',
    );
    expect(backup.find((b) => b.key === 'hiddenFolders')?.original).toEqual(LEGACY_U1.hiddenFolders);
    expect(backup.find((b) => b.key === 'recentFolders')).toMatchObject({ original: null, converted: null });
    expect(backup.filter((b) => b.user_id === U2).map((b) => b.key)).toEqual(['theme']);
    expect(await sequencesBehind(db)).toEqual([]);
    // Every key of the contract the frontend reads has the contract's shape.
    for (const id of [U1, U2, U3]) {
      const prefs = (await prefsOf(id)) ?? {};
      for (const [key, schema] of Object.entries(Preferences.shape)) {
        if (key in prefs) expect(schema.safeParse(prefs[key]).success, `${id} ${key}`).toBe(true);
      }
    }
  });

  it('second run: nothing left to convert, the backup is kept', async () => {
    const backup = await q('SELECT * FROM cutover_preferences_backup ORDER BY user_id, key');
    await step('apply');
    expect(await prefsOf(U1)).toEqual(CONVERTED_U1);
    expect(await q('SELECT * FROM cutover_preferences_backup ORDER BY user_id, key')).toEqual(backup);
  });

  it('the API reads the converted preferences in the contract shape', async () => {
    const deps = createTestDeps({}, db as never);
    deps.users.add(U1);
    const { app } = createTestApp(deps);
    const Cookie = await loginCookie(deps, { userId: U1 });
    const res = await app.request('/api/auth/preferences', { headers: { Cookie } });
    expect(res.status).toBe(200); // validateResponses: the answer passed the contract
    const body = (await res.json()) as Record<string, unknown>;
    expect(Preferences.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({
      hiddenFolders: CONVERTED_U1.hiddenFolders,
      autoLockMinutes: '5',
      imageWhitelist: CONVERTED_U1.imageWhitelist,
      replyDefault: 'reply',
      markReadBehavior: 'delay',
      threadedView: true,
    });
  });

  it('fails loudly and writes nothing when a volume changes during the step', async () => {
    await q(
      'UPDATE users SET preferences = preferences || \'{"hiddenFolders": {"x": ["y"]}}\' WHERE id = $1',
      [U3],
    );
    await expect(step('apply', false, 'DELETE FROM messages WHERE uid = 4')).rejects.toThrow(
      /3 volume\(s\) differ after the step, nothing was written: .*rows messages: 4 -> 3/,
    );
    expect(await q('SELECT count(*)::int AS n FROM messages')).toEqual([{ n: 4 }]);
    expect(await prefsOf(U3)).toEqual({ hiddenFolders: { x: ['y'] } });
    await expect(
      step(
        'apply',
        false,
        `UPDATE users SET preferences = preferences || '{"language": "de"}' WHERE id = '${U2}'`,
      ),
    ).rejects.toThrow(/preferences of 1 user\(s\) changed outside the converted keys/);
    expect(await prefsOf(U2)).toEqual({ ...LEGACY_U2, theme: 'system' });
    await q("UPDATE users SET preferences = '{}' WHERE id = $1", [U3]);
  });

  it('leaves preferences that are not an object as they are', async () => {
    expect(await prefsOf(U4)).toBe('oops');
    expect(await prefsOf(U5)).toEqual([1, 'x']);
  });

  it('revert dry run: reports, writes nothing', async () => {
    const all = async () => JSON.stringify(await q('SELECT id, preferences FROM users ORDER BY id'));
    const before = await all();
    await step('revert', true);
    expect(await all()).toBe(before);
  });

  it('revert: the originals back, except a value changed since; apply again converts again', async () => {
    await q(`UPDATE users SET preferences = preferences || '{"autoLockMinutes": "30"}' WHERE id = $1`, [U1]);
    await step('revert');
    expect(await prefsOf(U1)).toEqual({ ...LEGACY_U1, autoLockMinutes: '30' });
    // U2's list was never converted (it was already a list): the old frontend reads only the object shape.
    expect(await prefsOf(U2)).toEqual({ ...LEGACY_U2, hiddenFolders: { [ACC]: ['Junk'] } });
    expect(await prefsOf(U4)).toBe('oops');
    // A second revert has nothing left to do.
    await step('revert');
    expect(await prefsOf(U1)).toEqual({ ...LEGACY_U1, autoLockMinutes: '30' });
    await step('apply');
    expect(await prefsOf(U1)).toEqual({ ...CONVERTED_U1, autoLockMinutes: '30' });
  });
});
