// Sequences behind their columns after a data-only copy: the check of `--check-config=schema` and
// scripts/resync-sequences.sql, on the real schema (PGlite, or the lab Postgres with PLIMAIL_TEST_DATABASE_URL).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { runSchemaCheck } from './baseline.ts';
import { sequenceLagError, sequencesBehind, sequenceUses } from './sequences.ts';
import { createTestDb, type TestDb } from './testing/db.ts';

const script = readFileSync(new URL('../scripts/resync-sequences.sql', import.meta.url), 'utf8');
const U = '00000000-0000-0000-0000-000000000001';
const ACC = '00000000-0000-0000-0000-0000000000aa';

function capture() {
  const lines = { stdout: [] as string[], stderr: [] as string[] };
  return {
    lines,
    out: { stdout: (l: string) => lines.stdout.push(l), stderr: (l: string) => lines.stderr.push(l) },
  };
}

/** What a data-only load leaves: rows with their ids and revisions, sequences still at their start. */
async function loadDataOnly(t: TestDb): Promise<void> {
  await t.pool.query("INSERT INTO users (id, username) VALUES ($1, 'u1')", [U]);
  await t.pool.query(
    "INSERT INTO email_accounts (id, user_id, name, email_address) VALUES ($1, $2, 'A', 'a@x.org')",
    [ACC, U],
  );
  await t.pool.query(
    `INSERT INTO folders (account_id, path, name, server_count_revision, status_attempt_revision)
     VALUES ($1, 'INBOX', 'INBOX', 4200, 4100), ($1, 'Archive', 'Archive', 17, 4321)`,
    [ACC],
  );
  await t.pool.query(
    "INSERT INTO auth_events (id, event_type, success) VALUES (41, 'login', true), (42, 'login', false)",
  );
}

describe('sequences behind their columns', () => {
  let t: TestDb | undefined;
  afterEach(async () => {
    await t?.close();
    t = undefined;
  });

  it('finds owned and free-standing sequences', async () => {
    t = await createTestDb();
    const uses = await sequenceUses(t.db);
    expect(uses).toContainEqual({ sequence: 'auth_events_id_seq', table: 'auth_events', column: 'id' });
    expect(uses).toContainEqual({
      sequence: 'folder_status_revision',
      table: 'folders',
      column: 'server_count_revision',
    });
    expect(uses).toContainEqual({
      sequence: 'folder_status_revision',
      table: 'folders',
      column: 'status_attempt_revision',
    });
  });

  it('a fresh schema passes; a data-only load fails the schema check until the script runs', async () => {
    t = await createTestDb();
    expect(await sequencesBehind(t.db)).toEqual([]);

    await loadDataOnly(t);
    const behind = await sequencesBehind(t.db);
    expect(behind).toEqual(
      expect.arrayContaining([
        { sequence: 'auth_events_id_seq', next: '1', max: '42', at: 'auth_events.id' },
        { sequence: 'folder_status_revision', next: '1', max: '4321', at: 'folders.status_attempt_revision' },
      ]),
    );
    expect(sequenceLagError(behind)).toMatch(
      /folder_status_revision \(next 1, folders.status_attempt_revision has 4321\)/,
    );
    const failed = capture();
    expect(await runSchemaCheck(t.db, failed.out)).toBe(1);
    expect(failed.lines.stderr.join('\n')).toMatch(/resync-sequences\.sql/);
    expect(failed.lines.stdout).not.toContain('schema ok');

    await t.pool.query(script);
    expect(await sequencesBehind(t.db)).toEqual([]);
    const ok = capture();
    expect(await runSchemaCheck(t.db, ok.out)).toBe(0);
    expect(ok.lines.stdout.at(-1)).toBe('schema ok');
    const { rows } = await t.pool.query(
      "SELECT nextval('folder_status_revision')::text AS r, nextval('auth_events_id_seq')::text AS a",
    );
    expect(rows[0]).toEqual({ r: '4322', a: '43' });
  });

  it('never moves a sequence back, and runs again without change', async () => {
    t = await createTestDb();
    await loadDataOnly(t);
    await t.pool.query("SELECT setval('folder_status_revision', 9000, true)");
    await t.pool.query(script);
    await t.pool.query(script);
    const { rows } = await t.pool.query(
      'SELECT (SELECT last_value::text FROM folder_status_revision) AS r, (SELECT last_value::text FROM auth_events_id_seq) AS a',
    );
    expect(rows[0]).toEqual({ r: '9000', a: '42' });
  });
});
