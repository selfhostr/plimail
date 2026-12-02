import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, testDatabaseUrl } from '../testing/db.ts';
import { bodyMatch } from './search.ts';
import { BODY_SIMPLE_INDEX, buildSearchIndexes } from './searchIndexes.ts';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

const indexState = async () =>
  (
    await t.pool.query('SELECT i.indisvalid AS valid FROM pg_index i WHERE i.indexrelid = to_regclass($1)', [
      BODY_SIMPLE_INDEX,
    ])
  ).rows[0];

describe('buildSearchIndexes', () => {
  it('builds the stop-word body index once, then finds it present', async () => {
    expect(await indexState()).toBeUndefined();
    expect(await buildSearchIndexes(t.db)).toBe('built');
    expect(await indexState()).toEqual({ valid: true });
    expect(await buildSearchIndexes(t.db)).toBe('present');
  });

  // PGlite is one connection: a second session cannot hold the lock there.
  it.skipIf(!testDatabaseUrl())('skips while another process holds the build lock', async () => {
    await t.db.connection().execute(async (other) => {
      await sql`SELECT pg_advisory_lock(7361204920)`.execute(other);
      try {
        expect(await buildSearchIndexes(t.db)).toBe('locked');
      } finally {
        await sql`SELECT pg_advisory_unlock(7361204920)`.execute(other);
      }
    });
  });
});

describe('the body arm of a free word', () => {
  // Without sequential scans, the plan names the GIN index only while the arm keeps the exact expression
  // the index was built on (searchIndexes.ts and bodyMatch in search.ts must change together).
  const planOf = (word: string) =>
    t.db.connection().execute(async (conn) => {
      await sql`SELECT set_config('enable_seqscan', 'off', false)`.execute(conn);
      try {
        const { rows } = await sql<{ 'QUERY PLAN': string }>`
          EXPLAIN SELECT b.id FROM messages b WHERE ${bodyMatch('b', word)}`.execute(conn);
        return rows.map((r) => r['QUERY PLAN']).join('\n');
      } finally {
        await sql`SELECT set_config('enable_seqscan', 'on', false)`.execute(conn);
      }
    });

  it('uses idx_messages_body_simple for a stop word', async () => {
    await buildSearchIndexes(t.db);
    expect(await planOf('about')).toMatch(/idx_messages_body_simple/);
  });

  it('uses the English idx_messages_body for any other word, two letters included', async () => {
    expect(await planOf('budget')).toMatch(/idx_messages_body\b(?!_simple)/);
    expect(await planOf('ok')).toMatch(/idx_messages_body\b(?!_simple)/);
  });
});
