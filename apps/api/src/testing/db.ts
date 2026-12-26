// One way to get a database with the real schema in tests: the same startup path as production, the base
// schema (`ensureBaseSchema`, the dump packages/core/test/schema.sql) plus our additive migrations
// (`applyMigrations`, which adds `sessions`).
// - Without PLIMAIL_TEST_DATABASE_URL: an in-process Postgres (PGlite), nothing to set up (CI, `pnpm test`).
// - With it: a throwaway database created on that server (the lab Postgres, `pnpm lab:up`), dropped by `close()`.
// Each call returns a fresh, empty database. See apps/api/test/README.md.
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import type { Database, DB } from '@plimail/core';
import { Kysely, PostgresDialect } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import pg from 'pg';
import { ensureBaseSchema, loadBaselineSchema } from '../baseline.ts';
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

/** The Postgres extensions the schema and the migrations use (pg_trgm; unaccent for the search functions). */
export const PGLITE_EXTENSIONS = { pg_trgm, unaccent };

/** The server to create throwaway databases on, when one is configured. */
export const testDatabaseUrl = (): string | undefined => process.env.PLIMAIL_TEST_DATABASE_URL || undefined;

export async function createTestDb(options: TestDbOptions = {}): Promise<TestDb> {
  const url = testDatabaseUrl();
  const backend = options.backend ?? (url ? 'postgres' : 'pglite');
  if (backend === 'pglite') return createPglite();
  if (!url) throw new Error('PLIMAIL_TEST_DATABASE_URL is not set (see apps/api/test/README.md)');
  return createPostgres(url);
}

const pgliteOptions = () => ({
  extensions: PGLITE_EXTENSIONS,
  // BIGINT as a string, as node-postgres reads it in production (PGlite's default is a number).
  parsers: { 20: (v: string) => v },
});

/** Every PGlite starts from a copy of one database that the real startup path (base schema + all migrations) built once: replaying
 * about a hundred migrations took ~4 s per test. The copy is the data directory as a tarball, so each test still owns a whole
 * database and nothing is shared between tests. Tests of the migrations themselves keep the real path: they build their own PGlite. */
const SOURCE_ROOTS = [
  join(dirname(fileURLToPath(import.meta.url)), '..'),
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'packages', 'core', 'src'),
];

/** A hash of everything the startup path reads: the sources of the API and of core (minus tests), the base schema dump, the
 * PGlite version. A change to any of them makes a new template, so a stale one can never serve. */
function templateKey(): string {
  const hash = createHash('sha256');
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    )) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(path);
      } else if (/\.(ts|sql)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
        hash.update(path.slice(path.lastIndexOf('/src/'))).update(readFileSync(path));
      }
    }
  };
  for (const root of SOURCE_ROOTS) if (existsSync(root)) walk(root);
  hash.update(readFileSync(loadBaselineSchema().source));
  // dist/index.cjs of the installed package: its package.json holds the version.
  const pglite = createRequire(import.meta.url).resolve('@electric-sql/pglite');
  hash.update(readFileSync(join(dirname(pglite), '..', 'package.json')));
  hash.update(process.version);
  return hash.digest('hex').slice(0, 20);
}

/** Where templates are kept between processes: the repository's node_modules/.cache when there is one, else the OS temp dir. */
function templateDir(): string {
  const root = join(SOURCE_ROOTS[0] as string, '..', '..', '..', 'node_modules');
  const base = existsSync(root) ? join(root, '.cache') : tmpdir();
  const dir = join(base, 'plimail-test-db');
  mkdirSync(dir, { recursive: true });
  return dir;
}

let template: Promise<Blob> | undefined;

async function buildTemplate(): Promise<Blob> {
  const file = join(templateDir(), `${templateKey()}.tar`);
  if (existsSync(file) && statSync(file).size > 0) return new Blob([readFileSync(file)]);
  const client = new PGlite(pgliteOptions());
  try {
    const db = new Kysely<DB>({ dialect: new PGliteDialect(client) });
    await ensureBaseSchema(db);
    await applyMigrations(db);
    const dump = await client.dumpDataDir('none');
    // Written beside, then renamed: another worker never reads half a file.
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}`;
    writeFileSync(tmp, Buffer.from(await dump.arrayBuffer()));
    renameSync(tmp, file);
    return dump;
  } finally {
    await client.close();
  }
}

/** Builds the template ahead of the workers (globalSetup.ts); nothing to do on a Postgres server. */
export async function prepareTestDbTemplate(): Promise<void> {
  if (!testDatabaseUrl()) await buildTemplate();
}

async function createPglite(): Promise<TestDb> {
  template ??= buildTemplate();
  const client = new PGlite({ ...pgliteOptions(), loadDataDir: await template });
  const db = new Kysely<DB>({ dialect: new PGliteDialect(client) });
  await client.waitReady;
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
    const pool = new pg.Pool({ connectionString: url.toString(), max: 5 });
    pool.on('error', () => {}); // DROP DATABASE ... WITH (FORCE) cuts idle clients
    const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
    await ensureBaseSchema(db);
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
