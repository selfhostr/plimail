import { spawn } from 'node:child_process';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb } from './db.ts';
import {
  buildConcurrentIndexes,
  CORE_MIGRATIONS,
  cleanup,
  IndexBuildStopped,
  searchSetupGaps,
} from './migrations.ts';

// Each case gets a database of its own: what it checks (where extensions live, who owns the database)
// is set per database, and the shared test database already has pg_trgm in public.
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

const search = CORE_MIGRATIONS.find((m) => m.name.endsWith('_search_functions'));
// Only what the search indexes read: the full schema dump is not needed to build them. No autovacuum: an
// autoanalyze during a case would give the table statistics the case expects to be missing.
const MESSAGES = `CREATE TABLE messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), subject text, from_name text,
  from_email text, snippet text, body_text text, date timestamptz, is_deleted boolean NOT NULL DEFAULT false)
  WITH (autovacuum_enabled = false)`;

describe.skipIf(!url)('search migration (postgres)', () => {
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  const suffix = `${process.pid}_${Date.now()}`;
  const databases: string[] = [];
  const roles: string[] = [];
  const opened: { destroy(): Promise<void> }[] = [];

  /** A new database and a connection to it, as `user` if given, with `search_path` if given. */
  async function database(
    tag: string,
    o: {
      user?: { name: string; password: string };
      searchPath?: string;
      pool?: { dbPoolMax: number; dbStatementTimeoutMs: number };
    } = {},
  ) {
    const name = `plimail_mig_${tag}_${suffix}`;
    if (!databases.includes(name)) {
      await admin.query(`CREATE DATABASE ${name}${o.user ? ` OWNER ${o.user.name}` : ''}`);
      databases.push(name);
    }
    const u = new URL(url as string);
    u.pathname = `/${name}`;
    if (o.user) {
      u.username = o.user.name;
      u.password = o.user.password;
    }
    if (o.searchPath) u.searchParams.set('options', `-c search_path=${o.searchPath}`);
    const conn = createDb({ databaseUrl: u.toString(), ...o.pool }, silent);
    opened.push(conn.db);
    return conn;
  }

  async function migrate(pool: pg.Pool) {
    for (const statement of search?.statements ?? []) await pool.query(statement);
  }

  afterAll(async () => {
    for (const db of opened) await db.destroy();
    for (const name of databases) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    for (const name of roles) await admin.query(`DROP ROLE IF EXISTS ${name}`);
    await admin.end();
    // DROP DATABASE waits for a checkpoint each: past the default 10 s hook timeout on a busy runner.
  }, 60_000);

  it('creates the extensions in public when another schema comes first in the search_path', async () => {
    await (await database('path')).pool.query('CREATE SCHEMA first');
    const { pool } = await database('path', { searchPath: 'first,public' });
    expect((await pool.query('SELECT current_schema() AS s')).rows[0].s).toBe('first');
    await migrate(pool);
    const { rows } = await pool.query(`SELECT e.extname, n.nspname FROM pg_extension e
      JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname IN ('unaccent', 'pg_trgm') ORDER BY 1`);
    expect(rows).toEqual([
      { extname: 'pg_trgm', nspname: 'public' },
      { extname: 'unaccent', nspname: 'public' },
    ]);
  });

  it('works with unaccent and pg_trgm already installed in another schema', async () => {
    const { db, pool } = await database('ext');
    await pool.query('CREATE SCHEMA extensions');
    await pool.query('CREATE EXTENSION unaccent WITH SCHEMA extensions');
    await pool.query('CREATE EXTENSION pg_trgm WITH SCHEMA extensions');
    await pool.query(MESSAGES);
    await migrate(pool);
    expect((await pool.query(`SELECT public.plimail_fold('Élève Œuvre') AS f`)).rows[0].f).toBe(
      'eleve oeuvre',
    );
    expect(await buildConcurrentIndexes(db)).toEqual([
      'idx_messages_search_trgm',
      'idx_messages_search_order',
      'idx_messages_search_subject',
      'idx_messages_search_from',
    ]);
    const { rows } = await pool.query(`SELECT c.relname, i.indisvalid FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname LIKE 'idx_messages_search_%' ORDER BY 1`);
    expect(rows).toEqual([
      { relname: 'idx_messages_search_from', indisvalid: true },
      { relname: 'idx_messages_search_order', indisvalid: true },
      { relname: 'idx_messages_search_subject', indisvalid: true },
      { relname: 'idx_messages_search_trgm', indisvalid: true },
    ]);
  });

  it('rebuilds a search index built under another major version of PostgreSQL', async () => {
    const { db, pool } = await database('major');
    await pool.query(MESSAGES);
    await migrate(pool);
    await pool.query(`INSERT INTO messages (subject, date) VALUES ('Élève', now())`);
    expect(await buildConcurrentIndexes(db)).toEqual([
      'idx_messages_search_trgm',
      'idx_messages_search_order',
      'idx_messages_search_subject',
      'idx_messages_search_from',
    ]);
    expect(await buildConcurrentIndexes(db)).toEqual([]);
    // what a pg_upgrade from 15 leaves: the index as it was built there
    await pool.query(`COMMENT ON INDEX idx_messages_search_trgm IS 'plimail: PostgreSQL 15'`);
    expect(await buildConcurrentIndexes(db)).toEqual(['idx_messages_search_trgm']);
    const { rows } =
      await pool.query(`SELECT obj_description('idx_messages_search_trgm'::regclass, 'pg_class') AS c,
      current_setting('server_version_num')::int / 10000 AS major`);
    expect(rows[0].c).toBe(`plimail: PostgreSQL ${rows[0].major}`);
    expect(await buildConcurrentIndexes(db)).toEqual([]);
  });

  it('runs as the owner of the database, without superuser rights', async () => {
    // unaccent and pg_trgm are trusted extensions: owning the database is enough (docs/self-hosting.md)
    const user = { name: `plimail_owner_${suffix}`, password: 'owner' };
    await admin.query(
      `CREATE ROLE ${user.name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${user.password}'`,
    );
    roles.push(user.name);
    const { db, pool } = await database('owner', { user });
    expect(
      (await pool.query('SELECT rolsuper FROM pg_roles WHERE rolname = current_user')).rows[0].rolsuper,
    ).toBe(false);
    await pool.query(MESSAGES);
    await migrate(pool);
    expect(await buildConcurrentIndexes(db)).toEqual([
      'idx_messages_search_trgm',
      'idx_messages_search_order',
      'idx_messages_search_subject',
      'idx_messages_search_from',
    ]);
  });

  /** A login role with no right beyond what each test grants. */
  async function role(tag: string) {
    const user = { name: `plimail_${tag}_${suffix}`, password: tag };
    await admin.query(
      `CREATE ROLE ${user.name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${user.password}'`,
    );
    roles.push(user.name);
    return user;
  }

  it('starts when the role may not create the extensions, and catches up once an admin did', async () => {
    // Not the owner of the database: CREATE on public (its tables) but not CREATE on the database, which a
    // trusted extension needs. pg_trgm is there already (the old backend's schema has it), unaccent is not.
    const user = await role('noext');
    const { pool: adminPool } = await database('noext');
    await adminPool.query(`GRANT CREATE ON SCHEMA public TO ${user.name}`);
    await adminPool.query('CREATE EXTENSION pg_trgm WITH SCHEMA public');
    const { db, pool } = await database('noext', { user });
    await pool.query(MESSAGES);
    await pool.query(`INSERT INTO messages (subject, date) VALUES ('Élève', now())`);
    await pool.query('BEGIN');
    await migrate(pool); // inside a transaction, as apps/api runs it: a caught error must not abort it
    await pool.query('COMMIT');
    expect((await pool.query(`SELECT public.plimail_fold('Élève') AS f`)).rows[0].f).toBe('élève');
    expect(await searchSetupGaps(db)).toEqual({
      extensions: ['unaccent'],
      notOwned: [],
      statements: ['CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;'],
    });
    expect(await buildConcurrentIndexes(db)).toEqual([
      'idx_messages_search_trgm',
      'idx_messages_search_order',
      'idx_messages_search_subject',
      'idx_messages_search_from',
    ]);
    expect(await buildConcurrentIndexes(db)).toEqual([]);
    const stamp = async () =>
      (await pool.query(`SELECT obj_description('idx_messages_search_trgm'::regclass, 'pg_class') AS c`))
        .rows[0].c as string;
    expect(await stamp()).toMatch(/^plimail: PostgreSQL \d+, no unaccent$/);

    // The administrator runs the statement, Plimail restarts: the fold ignores accents, the indexes built on
    // the old fold are rebuilt (and only those).
    await adminPool.query('CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public');
    await migrate(pool);
    expect((await pool.query(`SELECT public.plimail_fold('Élève') AS f`)).rows[0].f).toBe('eleve');
    expect((await searchSetupGaps(db)).statements).toEqual([]);
    expect(await buildConcurrentIndexes(db)).toEqual([
      'idx_messages_search_trgm',
      'idx_messages_search_subject',
      'idx_messages_search_from',
    ]);
    expect(await stamp()).toMatch(/^plimail: PostgreSQL \d+$/);
  });

  it('skips the trigram index without pg_trgm, and every index on a table the role does not own', async () => {
    const user = await role('noown');
    const { pool: adminPool } = await database('noown');
    await adminPool.query(`GRANT CREATE ON SCHEMA public TO ${user.name}`);
    await adminPool.query(MESSAGES);
    await adminPool.query(`GRANT SELECT ON messages TO ${user.name}`);
    const { db, pool } = await database('noown', { user });
    await migrate(pool);
    const gaps = await searchSetupGaps(db);
    expect(gaps.extensions).toEqual(['unaccent', 'pg_trgm']);
    expect(gaps.notOwned).toEqual(['messages']);
    // pg_trgm missing: only the order index is offered to the owner
    expect(gaps.statements).toEqual([
      'CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;',
      'CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_messages_search_order ON public.messages (date DESC NULLS LAST, id) WHERE is_deleted = false;',
      'ANALYZE public.messages;',
    ]);
    expect(await buildConcurrentIndexes(db)).toEqual([]);
    // Once the owner built it, it is not asked for again: only the extensions are left.
    await adminPool.query(
      'CREATE INDEX idx_messages_search_order ON public.messages (date DESC NULLS LAST, id) WHERE is_deleted = false',
    );
    expect(await searchSetupGaps(db)).toEqual({
      extensions: ['unaccent', 'pg_trgm'],
      notOwned: [],
      statements: [
        'CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;',
        'CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;',
      ],
    });
  });

  it('analyzes the table after building, so the planner has statistics on the new expression', async () => {
    const { db, pool } = await database('analyze');
    await pool.query(MESSAGES);
    await migrate(pool);
    await pool.query(
      `INSERT INTO messages (subject, date) SELECT 'm' || n, now() FROM generate_series(1, 200) n`,
    );
    const analyzed = async () =>
      (await pool.query(`SELECT last_analyze FROM pg_stat_user_tables WHERE relname = 'messages'`)).rows[0]
        .last_analyze as Date | null;
    expect(await analyzed()).toBeNull();
    await buildConcurrentIndexes(db);
    expect(await analyzed()).toBeInstanceOf(Date);
  });

  it('lets the next start through when the app dies in the middle of a build', async () => {
    const { pool } = await database('orphan');
    await pool.query(MESSAGES);
    await pool.query(
      `INSERT INTO messages (subject, date) SELECT 'm' || n, now() FROM generate_series(1, 3000) n`,
    );
    // 10 ms a row: a build of 30 s at least
    await pool.query(`CREATE FUNCTION public.slow_fold(t text) RETURNS text LANGUAGE plpgsql IMMUTABLE
      AS $$ BEGIN PERFORM pg_sleep(0.01); RETURN t; END $$`);
    const u = new URL(url as string);
    u.pathname = `/plimail_mig_orphan_${suffix}`;
    const child = spawn(
      process.execPath,
      [
        new URL('./migrations.pg.child.ts', import.meta.url).pathname,
        u.toString(),
        '(public.slow_fold(subject))',
      ],
      { stdio: 'ignore' },
    );
    const building = async () =>
      (
        await admin.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND query LIKE 'CREATE INDEX CONCURRENTLY%'`,
          [u.pathname.slice(1)],
        )
      ).rows[0].n as number;
    for (let i = 0; i < 100 && (await building()) === 0; i++) await new Promise((r) => setTimeout(r, 100));
    expect(await building()).toBe(1);
    child.kill('SIGKILL');
    // What the next start runs first: a transaction with a CREATE INDEX IF NOT EXISTS on messages (0012).
    // Without the connection check it waits for the whole orphan build (30 s here, minutes in production).
    const started = Date.now();
    await pool.query('BEGIN');
    await pool.query(`SET LOCAL lock_timeout = '15s'`);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_messages_probe ON messages (date)');
    await pool.query('COMMIT');
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await building()).toBe(0);
  }, 60_000);

  it('builds and analyzes past the statement_timeout of the pool, then puts it back', async () => {
    await (await database('timeout')).pool.query(MESSAGES);
    // One connection, so the checks after the build run on the builder's own.
    const { db, pool } = await database('timeout', {
      pool: { dbPoolMax: 1, dbStatementTimeoutMs: 200 },
    });
    await pool.query(
      `INSERT INTO messages (subject, date) SELECT 'm' || n, now() FROM generate_series(1, 100) n`,
    );
    // 10 ms a row: about 1 s for the CREATE INDEX and 1 s for the ANALYZE, five times the timeout each
    await pool.query(`CREATE FUNCTION public.slow_fold(t text) RETURNS text LANGUAGE plpgsql IMMUTABLE
      AS $$ BEGIN PERFORM pg_sleep(0.01); RETURN t; END $$`);
    await expect(pool.query('SELECT count(public.slow_fold(subject)) FROM messages')).rejects.toThrow(
      /statement timeout/,
    );
    const slow = [
      { name: 'idx_messages_slow', table: 'messages', definition: '(public.slow_fold(subject))' },
    ];
    expect(await buildConcurrentIndexes(db, slow)).toEqual(['idx_messages_slow']);
    const { rows } = await pool.query(`SELECT i.indisvalid AS valid,
        (SELECT count(*)::int FROM pg_stats WHERE tablename = 'idx_messages_slow') AS stats,
        current_setting('statement_timeout') AS timeout, current_setting('lock_timeout') AS lock
      FROM pg_index i WHERE i.indexrelid = 'idx_messages_slow'::regclass`);
    expect(rows[0]).toEqual({ valid: true, stats: 1, timeout: '200ms', lock: '0' });
    const lock = await pool.query(
      'SELECT pg_try_advisory_lock(7361204920) AS ok, pg_advisory_unlock(7361204920)',
    );
    expect(lock.rows[0].ok).toBe(true);
  }, 60_000);

  it('runs every cleanup step after one fails, and returns the first error', async () => {
    const { db } = await database('cleanup', { pool: { dbPoolMax: 1, dbStatementTimeoutMs: 0 } });
    const err = await db.connection().execute(async (conn) => {
      await sql`SELECT pg_advisory_lock(7361204920)`.execute(conn);
      return cleanup(conn, [
        sql`SELECT 1 / 0`,
        sql`SELECT pg_advisory_unlock(7361204920)`,
        sql`SELECT 'x'::int`,
      ]);
    });
    expect(String(err)).toContain('division by zero');
    const { rows } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM pg_locks
      WHERE locktype = 'advisory' AND pid = pg_backend_pid()`.execute(db);
    expect(rows[0]?.n).toBe(0);
  });

  it('cancels a build in progress on its signal, releases the lock, and the next build finishes it', async () => {
    const { db, pool } = await database('cancel');
    await pool.query(MESSAGES);
    await pool.query(
      `INSERT INTO messages (subject, date) SELECT 'm' || n, now() FROM generate_series(1, 3000) n`,
    );
    // 10 ms a row: a build of 30 s at least
    await pool.query(`CREATE FUNCTION public.slow_fold(t text) RETURNS text LANGUAGE plpgsql IMMUTABLE
      AS $$ BEGIN PERFORM pg_sleep(0.01); RETURN t; END $$`);
    const slow = [
      { name: 'idx_messages_slow', table: 'messages', definition: '(public.slow_fold(subject))' },
    ];
    const building = async () =>
      (
        await pool.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND query LIKE 'CREATE INDEX CONCURRENTLY%'`,
        )
      ).rows[0].n as number;
    const stop = new AbortController();
    const started = Date.now();
    const run = buildConcurrentIndexes(db, slow, stop.signal).catch((err: unknown) => err);
    for (let i = 0; i < 100 && (await building()) === 0; i++) await new Promise((r) => setTimeout(r, 100));
    expect(await building()).toBe(1);
    stop.abort();
    const err = await run;
    expect(err).toBeInstanceOf(IndexBuildStopped);
    expect((err as IndexBuildStopped).built).toEqual([]);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(await building()).toBe(0);
    // The lock is free: another process could take it now.
    const lock = await pool.query(
      'SELECT pg_try_advisory_lock(7361204920) AS ok, pg_advisory_unlock(7361204920)',
    );
    expect(lock.rows[0].ok).toBe(true);
    // A signal already aborted starts nothing.
    await expect(buildConcurrentIndexes(db, slow, AbortSignal.abort())).rejects.toBeInstanceOf(
      IndexBuildStopped,
    );
    // The index the cancel left INVALID is dropped and built anew by the next start.
    await pool.query(`CREATE OR REPLACE FUNCTION public.slow_fold(t text) RETURNS text LANGUAGE sql IMMUTABLE
      AS $$ SELECT t $$`);
    expect(await buildConcurrentIndexes(db, slow)).toEqual(['idx_messages_slow']);
  }, 60_000);

  it('a stop during a short statement cancels nothing and starts no CREATE INDEX after it', async () => {
    const { db, pool } = await database('idle');
    await pool.query(MESSAGES);
    await pool.query(`CREATE FUNCTION public.slow_fold(t text) RETURNS text LANGUAGE plpgsql IMMUTABLE
      AS $$ BEGIN PERFORM pg_sleep(0.01); RETURN t; END $$`);
    await pool.query(
      `INSERT INTO messages (subject, date) SELECT 'm' || n, now() FROM generate_series(1, 3000) n`,
    );
    // Left by a stopped rebuild: the build drops it first, and that DROP waits for the open transaction.
    await pool.query('CREATE INDEX idx_messages_slow_new ON messages (subject)');
    const blocker = await pool.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT count(*) FROM messages');
    const slow = [
      { name: 'idx_messages_slow', table: 'messages', definition: '(public.slow_fold(subject))' },
    ];
    const active = async (prefix: string) =>
      (
        await pool.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND state = 'active' AND query LIKE $1`,
          [`${prefix}%`],
        )
      ).rows[0].n as number;
    const stop = new AbortController();
    const run = buildConcurrentIndexes(db, slow, stop.signal).catch((err: unknown) => err);
    for (let i = 0; i < 100 && (await active('DROP INDEX CONCURRENTLY')) === 0; i++)
      await new Promise((r) => setTimeout(r, 50));
    expect(await active('DROP INDEX CONCURRENTLY')).toBe(1);
    stop.abort();
    await new Promise((r) => setTimeout(r, 300));
    await blocker.query('COMMIT');
    blocker.release();
    const started = Date.now();
    expect(await run).toBeInstanceOf(IndexBuildStopped);
    expect(Date.now() - started).toBeLessThan(10_000);
    // The DROP was not cancelled, and no build of the slow index began.
    const left = await pool.query(
      `SELECT relname FROM pg_class WHERE relname IN ('idx_messages_slow', 'idx_messages_slow_new')`,
    );
    expect(left.rows).toEqual([]);
    expect(await active('CREATE INDEX')).toBe(0);
  }, 60_000);

  it('analyzes a table whose expression index was built but never analyzed (a stop before ANALYZE)', async () => {
    const { db, pool } = await database('catchup');
    await pool.query(MESSAGES);
    await pool.query(`CREATE FUNCTION public.plain_fold(t text) RETURNS text LANGUAGE sql IMMUTABLE
      AS $$ SELECT lower(t) $$`);
    await pool.query(
      `INSERT INTO messages (subject, date) SELECT 'M' || n, now() FROM generate_series(1, 600) n`,
    );
    const ix = [
      { name: 'idx_messages_plain', table: 'messages', definition: '(public.plain_fold(subject))' },
    ];
    // What a build stopped right after its COMMENT leaves: the index valid and stamped, no statistics.
    await pool.query('CREATE INDEX idx_messages_plain ON messages (public.plain_fold(subject))');
    const { rows } = await pool.query(
      `SELECT 'plimail: PostgreSQL ' || current_setting('server_version_num')::int / 10000 AS s`,
    );
    await pool.query(`COMMENT ON INDEX idx_messages_plain IS '${rows[0].s}'`);
    const stats = async () =>
      (await pool.query(`SELECT count(*)::int AS n FROM pg_stats WHERE tablename = 'idx_messages_plain'`))
        .rows[0].n as number;
    expect(await stats()).toBe(0);
    expect(await buildConcurrentIndexes(db, ix)).toEqual([]);
    expect(await stats()).toBeGreaterThan(0);
  });

  it('cancels its ANALYZE on its signal, and the next start analyzes the table again', async () => {
    const { db, pool } = await database('stopanalyze');
    await pool.query(MESSAGES);
    await pool.query(`CREATE FUNCTION public.slow_fold(t text) RETURNS text LANGUAGE sql IMMUTABLE
      AS $$ SELECT t $$`);
    await pool.query(
      `INSERT INTO messages (subject, date) SELECT 'm' || n, now() FROM generate_series(1, 3000) n`,
    );
    const ix = [{ name: 'idx_messages_slow', table: 'messages', definition: '(public.slow_fold(subject))' }];
    // Built, stamped and never analyzed: the build has only the ANALYZE to run.
    await pool.query('CREATE INDEX idx_messages_slow ON messages (public.slow_fold(subject))');
    const { rows } = await pool.query(
      `SELECT 'plimail: PostgreSQL ' || current_setting('server_version_num')::int / 10000 AS s`,
    );
    await pool.query(`COMMENT ON INDEX idx_messages_slow IS '${rows[0].s}'`);
    // Another table, analyzed by another connection: not ours, the stop must leave it alone.
    await pool.query(
      'CREATE TABLE other_mail WITH (autovacuum_enabled = false) AS SELECT subject FROM messages',
    );
    await pool.query('CREATE INDEX idx_other_slow ON other_mail (public.slow_fold(subject))');
    // The ANALYZE evaluates the expression on each sampled row: 10 ms a row, 30 s at least.
    await pool.query(`CREATE OR REPLACE FUNCTION public.slow_fold(t text) RETURNS text LANGUAGE plpgsql
      IMMUTABLE AS $$ BEGIN PERFORM pg_sleep(0.01); RETURN t; END $$`);
    const analyzing = async () =>
      (
        await pool.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND state = 'active' AND query LIKE 'ANALYZE%'`,
        )
      ).rows[0].n as number;
    const stats = async () =>
      (await pool.query(`SELECT count(*)::int AS n FROM pg_stats WHERE tablename = 'idx_messages_slow'`))
        .rows[0].n as number;
    const other = await pool.connect();
    const otherRun = other.query('ANALYZE other_mail').catch((e: unknown) => e);
    const stop = new AbortController();
    const started = Date.now();
    const run = buildConcurrentIndexes(db, ix, stop.signal).catch((err: unknown) => err);
    for (let i = 0; i < 100 && (await analyzing()) < 2; i++) await new Promise((r) => setTimeout(r, 100));
    stop.abort();
    const err = await run;
    expect(err).toBeInstanceOf(IndexBuildStopped);
    expect((err as IndexBuildStopped).built).toEqual([]);
    expect(Date.now() - started).toBeLessThan(15_000);
    // Only ours was cancelled: the other ANALYZE still runs (the test stops it itself).
    expect(await analyzing()).toBe(1);
    await pool.query(`SELECT pg_cancel_backend(pid) FROM pg_stat_activity
      WHERE datname = current_database() AND query = 'ANALYZE other_mail'`);
    expect(String(await otherRun)).toContain('canceling statement');
    other.release();
    expect(await analyzing()).toBe(0);
    expect(await stats()).toBe(0);
    const lock = await pool.query(
      'SELECT pg_try_advisory_lock(7361204920) AS ok, pg_advisory_unlock(7361204920)',
    );
    expect(lock.rows[0].ok).toBe(true);
    // The next start finds the table without statistics on the expression and analyzes it.
    await pool.query(`CREATE OR REPLACE FUNCTION public.slow_fold(t text) RETURNS text LANGUAGE sql IMMUTABLE
      AS $$ SELECT t $$`);
    expect(await buildConcurrentIndexes(db, ix)).toEqual([]);
    expect(await stats()).toBeGreaterThan(0);
  }, 60_000);

  it('rebuilds a stale index beside the old one, and drops one left by a stopped rebuild', async () => {
    const { db, pool } = await database('temp');
    await pool.query(MESSAGES);
    await migrate(pool);
    await buildConcurrentIndexes(db);
    const oid = async () =>
      (await pool.query(`SELECT to_regclass('public.idx_messages_search_order')::oid AS o`)).rows[0].o;
    const before = await oid();
    await pool.query(`COMMENT ON INDEX idx_messages_search_order IS 'plimail: PostgreSQL 15'`);
    await pool.query('CREATE INDEX idx_messages_search_trgm_new ON messages (subject)');
    expect(await buildConcurrentIndexes(db)).toEqual(['idx_messages_search_order']);
    expect(await oid()).not.toBe(before);
    const { rows } = await pool.query(`SELECT c.relname, i.indisvalid FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname LIKE 'idx_messages_search_%' ORDER BY 1`);
    expect(rows.map((r) => `${r.relname} ${r.indisvalid}`)).toEqual([
      'idx_messages_search_from true',
      'idx_messages_search_order true',
      'idx_messages_search_subject true',
      'idx_messages_search_trgm true',
    ]);
  });

  it('keeps the COST of the search text, so the planner knows a row is expensive to check', async () => {
    const { pool } = await database('cost');
    await pool.query(MESSAGES);
    await migrate(pool);
    await pool.query(`INSERT INTO messages (subject) SELECT 'm' || n FROM generate_series(1, 1000) n`);
    await pool.query('ANALYZE messages');
    const { rows } = await pool.query(`EXPLAIN (FORMAT JSON) SELECT id FROM messages
      WHERE public.plimail_search_text(subject, from_name, from_email, snippet, body_text) LIKE '%x%'`);
    // COST 5000 times cpu_operator_cost (0.0025) per row; an inlined function would cost about 0.01
    expect(rows[0]['QUERY PLAN'][0].Plan['Total Cost']).toBeGreaterThan(1000 * 12);
  });
});
