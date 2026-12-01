// One way to get a database with the real schema in tests: the production schema dump
// (packages/core/test/schema.sql) plus our additive migrations (`applyMigrations`, which adds `sessions`).
// - Without PLIMAIL_TEST_DATABASE_URL: an in-process Postgres (PGlite), nothing to set up (CI, `pnpm test`).
// - With it: a throwaway database created on that server (the lab Postgres, `pnpm lab:up`), dropped by `close()`.
// Each call returns a fresh, empty database. See apps/api/test/README.md.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import type { Database, DB } from '@plimail/core';
import { Kysely, PostgresDialect } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import pg from 'pg';
import { applyMigrations } from '../migrations.ts';

export type TestDb = {
  db: Database;
  /** Raw queries on the same database (`pool.query(text, values)`), for fixtures and assertions. */
  pool: { query(text: string, values?: unknown[]): Promise<{ rows: any[] }> };
  kind: 'pglite' | 'postgres';
  /** Closes the connections and, on a server, drops the database. */
  close(): Promise<void>;
};

export type TestDbOptions = {
  /** Default: `postgres` when PLIMAIL_TEST_DATABASE_URL is set, `pglite` otherwise. */
  backend?: 'pglite' | 'postgres';
};

/** The server to create throwaway databases on, when one is configured. */
export const testDatabaseUrl = (): string | undefined => process.env.PLIMAIL_TEST_DATABASE_URL || undefined;

// pg_dump output made for psql: drop its meta-commands (\restrict, \unrestrict).
const SCHEMA = readFileSync(new URL('../../../../packages/core/test/schema.sql', import.meta.url), 'utf8')
  .split('\n')
  .filter((line) => !line.startsWith('\\'))
  .join('\n');

export async function createTestDb(options: TestDbOptions = {}): Promise<TestDb> {
  const url = testDatabaseUrl();
  const backend = options.backend ?? (url ? 'postgres' : 'pglite');
  if (backend === 'pglite') return createPglite();
  if (!url) throw new Error('PLIMAIL_TEST_DATABASE_URL is not set (see apps/api/test/README.md)');
  return createPostgres(url);
}

async function createPglite(): Promise<TestDb> {
  const client = new PGlite({ extensions: { pg_trgm } });
  await client.exec(SCHEMA);
  await client.exec('RESET search_path'); // the dump empties it for the session
  const db = new Kysely<DB>({ dialect: new PGliteDialect(client) });
  await applyMigrations(db);
  return {
    db,
    kind: 'pglite',
    pool: { query: async (text, values) => ({ rows: (await client.query(text, values)).rows as never }) },
    close: () => client.close(),
  };
}

async function createPostgres(baseUrl: string): Promise<TestDb> {
  const name = `plimail_test_${randomBytes(6).toString('hex')}`;
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    const loader = new pg.Client({ connectionString: url.toString() }); // own session: the dump changes search_path
    await loader.connect();
    try {
      await loader.query(SCHEMA);
    } finally {
      await loader.end();
    }
    const pool = new pg.Pool({ connectionString: url.toString(), max: 5 });
    pool.on('error', () => {}); // DROP DATABASE ... WITH (FORCE) cuts idle clients
    const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
    await applyMigrations(db);
    return {
      db,
      kind: 'postgres',
      pool,
      close: async () => {
        await db.destroy();
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        await admin.end();
      },
    };
  } catch (error) {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin.end();
    throw error;
  }
}
