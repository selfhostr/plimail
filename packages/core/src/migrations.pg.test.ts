import { spawn } from 'node:child_process';
import { type KyselyPlugin, type RawNode, type RootOperationNode, sql } from 'kysely';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb, type Database } from './db.ts';
import {
  buildConcurrentIndexes,
  CORE_MIGRATIONS,
  type ConcurrentIndex,
  cleanup,
  definitionHash,
  IndexBuildStopped,
  SEARCH_INDEXES,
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

/**
 * `db` with a hook on each raw statement, by its fixed text (the fragments around the parameters):
 * `before` may replace the statement, `after` runs (and is awaited) once it returned, before the caller sees
 * the result.
 */
function hook(
  db: Database,
  o: {
    before?: (text: string) => RootOperationNode | undefined;
    after?: (text: string) => void | Promise<void>;
  },
): Database {
  const texts = new WeakMap<object, string>();
  const plugin: KyselyPlugin = {
    transformQuery({ node, queryId }) {
      const text = node.kind === 'RawNode' ? (node as RawNode).sqlFragments.join('?').trim() : '';
      texts.set(queryId, text);
      return o.before?.(text) ?? node;
    },
    async transformResult({ result, queryId }) {
      await o.after?.(texts.get(queryId) ?? '');
      return result;
    },
  };
  return db.withPlugin(plugin);
}

/** Those the releases before the hash built (LEGACY_DEFINITIONS): the only ones an old stamp can be on. */
const BEFORE_HASH = SEARCH_INDEXES.filter((ix) => ix.name !== 'idx_messages_search_recipients');

const search = CORE_MIGRATIONS.find((m) => m.name.endsWith('_search_functions'));
// Only what the search indexes read: the full schema dump is not needed to build them. No autovacuum: an
// autoanalyze during a case would give the table statistics the case expects to be missing.
const MESSAGES = `CREATE TABLE messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), subject text, from_name text,
  from_email text, to_addresses jsonb, cc_addresses jsonb, snippet text, body_text text, date timestamptz, is_deleted boolean NOT NULL DEFAULT false)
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
      'idx_messages_search_recipients',
    ]);
    const { rows } = await pool.query(`SELECT c.relname, i.indisvalid FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname LIKE 'idx_messages_search_%' ORDER BY 1`);
    expect(rows).toEqual([
      { relname: 'idx_messages_search_from', indisvalid: true },
      { relname: 'idx_messages_search_order', indisvalid: true },
      { relname: 'idx_messages_search_recipients', indisvalid: true },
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
      'idx_messages_search_recipients',
    ]);
    expect(await buildConcurrentIndexes(db)).toEqual([]);
    // what a pg_upgrade from 15 leaves: the index as it was built there
    await pool.query(`COMMENT ON INDEX idx_messages_search_trgm IS 'plimail: PostgreSQL 15'`);
    expect(await buildConcurrentIndexes(db)).toEqual(['idx_messages_search_trgm']);
    const { rows } =
      await pool.query(`SELECT obj_description('idx_messages_search_trgm'::regclass, 'pg_class') AS c,
      current_setting('server_version_num')::int / 10000 AS major`);
    expect(rows[0].c).toMatch(new RegExp(`^plimail: PostgreSQL ${rows[0].major}, def [0-9a-f]{8}$`));
    expect(await buildConcurrentIndexes(db)).toEqual([]);
  });

  it('runs as the owner of the database, without superuser rights', async () => {
    // unaccent and pg_trgm are trusted extensions: owning the database is enough (the installation guide (https://selfhostr.io/plimail/docs/install/))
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
      'idx_messages_search_recipients',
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
      'idx_messages_search_recipients',
    ]);
    expect(await buildConcurrentIndexes(db)).toEqual([]);
    const stamp = async () =>
      (await pool.query(`SELECT obj_description('idx_messages_search_trgm'::regclass, 'pg_class') AS c`))
        .rows[0].c as string;
    expect(await stamp()).toMatch(/^plimail: PostgreSQL \d+, no unaccent, def [0-9a-f]{8}$/);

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
      'idx_messages_search_recipients',
    ]);
    expect(await stamp()).toMatch(/^plimail: PostgreSQL \d+, def [0-9a-f]{8}$/);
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
      pool: { dbPoolMax: 1, dbStatementTimeoutMs: 500 },
    });
    await pool.query(
      `INSERT INTO messages (subject, date) SELECT 'm' || n, now() FROM generate_series(1, 200) n`,
    );
    // 10 ms a row: about 2 s for the CREATE INDEX and 2 s for the ANALYZE, four times the timeout each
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
    expect(rows[0]).toEqual({ valid: true, stats: 1, timeout: '500ms', lock: '0' });
    const lock = await pool.query(
      'SELECT pg_try_advisory_lock(7361204920) AS ok, pg_advisory_unlock(7361204920)',
    );
    expect(lock.rows[0].ok).toBe(true);
  }, 60_000);

  it('waits for a lock past the lock_timeout of the database, then puts it back', async () => {
    const first = await database('locktimeout');
    await first.pool.query(MESSAGES);
    await first.pool.query(`ALTER DATABASE plimail_mig_locktimeout_${suffix} SET lock_timeout = '150ms'`);
    // Opened after the ALTER: its sessions start with lock_timeout = 150ms.
    const { db, pool } = await database('locktimeout', { pool: { dbPoolMax: 1, dbStatementTimeoutMs: 0 } });
    expect((await pool.query(`SELECT current_setting('lock_timeout') AS t`)).rows[0].t).toBe('150ms');
    const holder = await first.pool.connect();
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE messages IN SHARE MODE');
    const ix = [{ name: 'idx_messages_lt', table: 'messages', definition: '(subject)' }];
    const run = buildConcurrentIndexes(db, ix).catch((err: unknown) => err);
    const waiting = async () =>
      (
        await first.pool.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
           AND query LIKE 'CREATE INDEX%' AND wait_event_type = 'Lock'`,
        )
      ).rows[0].n as number;
    for (let i = 0; i < 100 && (await waiting()) === 0; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await waiting()).toBe(1);
    // Five times the lock_timeout: without the lift the CREATE INDEX would have failed by now.
    await new Promise((r) => setTimeout(r, 750));
    await holder.query('COMMIT');
    holder.release();
    expect(await run).toEqual(['idx_messages_lt']);
    expect((await pool.query(`SELECT current_setting('lock_timeout') AS t`)).rows[0].t).toBe('150ms');
  }, 60_000);

  it('puts the timeouts back and frees the lock when a build fails', async () => {
    await (await database('fail')).pool.query(MESSAGES);
    const { db, pool } = await database('fail', { pool: { dbPoolMax: 1, dbStatementTimeoutMs: 500 } });
    const bad = [{ name: 'idx_messages_bad', table: 'messages', definition: '(no_such_column)' }];
    await expect(buildConcurrentIndexes(db, bad)).rejects.toThrow(/no_such_column/);
    const { rows } = await pool.query(`SELECT current_setting('statement_timeout') AS timeout,
      current_setting('lock_timeout') AS lock, current_setting('search_path') AS path,
      pg_try_advisory_lock(7361204920) AS free, pg_advisory_unlock(7361204920)`);
    expect(rows[0]).toMatchObject({ timeout: '500ms', lock: '0', path: '"$user", public', free: true });
  });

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

  it('cancels a DROP INDEX waiting for another transaction on its signal, and puts the timeouts back', async () => {
    const first = await database('dropwait');
    await first.pool.query(MESSAGES);
    // Left by a rebuild stopped before its stamp: the build drops it first, and that DROP waits for the
    // open transaction, past the pool's statement_timeout since the build lifts it.
    await first.pool.query('CREATE INDEX idx_messages_slow_new ON messages (subject)');
    const { db, pool } = await database('dropwait', { pool: { dbPoolMax: 2, dbStatementTimeoutMs: 500 } });
    const blocker = await first.pool.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT count(*) FROM messages');
    const ix = [{ name: 'idx_messages_slow', table: 'messages', definition: '(subject)' }];
    const active = async (prefix: string) =>
      (
        await first.pool.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND state = 'active' AND query LIKE $1`,
          [`${prefix}%`],
        )
      ).rows[0].n as number;
    const stop = new AbortController();
    const run = buildConcurrentIndexes(db, ix, stop.signal).catch((err: unknown) => err);
    for (let i = 0; i < 100 && (await active('DROP INDEX CONCURRENTLY')) === 0; i++)
      await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 1000));
    expect(await active('DROP INDEX CONCURRENTLY')).toBe(1);
    const started = Date.now();
    stop.abort();
    expect(await run).toBeInstanceOf(IndexBuildStopped);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await active('DROP INDEX')).toBe(0);
    expect(await active('CREATE INDEX')).toBe(0);
    // Both connections of the pool, the builder's among them, have the pool's settings again.
    const clients = [await pool.connect(), await pool.connect()];
    for (const c of clients) {
      const { rows } = await c.query(`SELECT current_setting('statement_timeout') AS timeout,
        current_setting('lock_timeout') AS lock`);
      expect(rows[0]).toEqual({ timeout: '500ms', lock: '0' });
      c.release();
    }
    const lock = await first.pool.query(
      'SELECT pg_try_advisory_lock(7361204920) AS ok, pg_advisory_unlock(7361204920)',
    );
    expect(lock.rows[0].ok).toBe(true);
    await blocker.query('COMMIT');
    blocker.release();
    expect(await buildConcurrentIndexes(db, ix)).toEqual(['idx_messages_slow']);
    const left = await first.pool.query(
      `SELECT relname FROM pg_class WHERE relname LIKE 'idx_messages_slow%'`,
    );
    expect(left.rows).toEqual([{ relname: 'idx_messages_slow' }]);
  }, 60_000);

  it('finishes at the next start the swap of a rebuild stopped during it', async () => {
    const { db, pool } = await database('swap');
    await pool.query(MESSAGES);
    await pool.query(
      `INSERT INTO messages (subject, date) SELECT 'M' || n, now() FROM generate_series(1, 50) n`,
    );
    const ix = [{ name: 'idx_messages_plain', table: 'messages', definition: '(lower(subject))' }];
    // Stale (another major version): the build rebuilds it beside, then swaps.
    await pool.query('CREATE INDEX idx_messages_plain ON messages (lower(subject))');
    await pool.query(`COMMENT ON INDEX idx_messages_plain IS 'plimail: PostgreSQL 15'`);
    const blocker = await pool.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT count(*) FROM messages');
    const active = async () =>
      (
        await pool.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
           AND state = 'active' AND query = 'DROP INDEX CONCURRENTLY IF EXISTS public.idx_messages_plain'`,
        )
      ).rows[0].n as number;
    const stop = new AbortController();
    const run = buildConcurrentIndexes(db, ix, stop.signal).catch((err: unknown) => err);
    for (let i = 0; i < 100 && (await active()) === 0; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await active()).toBe(1);
    stop.abort();
    expect(await run).toBeInstanceOf(IndexBuildStopped);
    await blocker.query('COMMIT');
    blocker.release();
    const state = async () =>
      (
        await pool.query(`SELECT c.relname AS name, i.indisvalid AS valid, c.oid::int AS oid,
          obj_description(c.oid, 'pg_class') AS stamp
          FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
          WHERE c.relname LIKE 'idx_messages_plain%' ORDER BY 1`)
      ).rows as { name: string; valid: boolean; oid: number; stamp: string }[];
    // What the stop left: the old index INVALID (the DROP marks it before it waits), `_new` serving.
    const left = await state();
    expect(left.map((r) => [r.name, r.valid])).toEqual([
      ['idx_messages_plain', false],
      ['idx_messages_plain_new', true],
    ]);
    const { rows } = await pool.query(
      `SELECT 'plimail: PostgreSQL ' || current_setting('server_version_num')::int / 10000 AS s`,
    );
    expect(left[1]?.stamp).toBe(`${rows[0].s}, def ${definitionHash(ix[0] as ConcurrentIndex)}`);
    // The next start does not build again: `_new` takes the name.
    expect(await buildConcurrentIndexes(db, ix)).toEqual(['idx_messages_plain']);
    expect(await state()).toEqual([
      { name: 'idx_messages_plain', valid: true, oid: left[1]?.oid, stamp: left[1]?.stamp },
    ]);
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
    await pool.query(
      `COMMENT ON INDEX idx_messages_plain IS '${rows[0].s}, def ${definitionHash(ix[0] as ConcurrentIndex)}'`,
    );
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
    await pool.query(
      `COMMENT ON INDEX idx_messages_slow IS '${rows[0].s}, def ${definitionHash(ix[0] as ConcurrentIndex)}'`,
    );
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
      'idx_messages_search_recipients true',
      'idx_messages_search_subject true',
      'idx_messages_search_trgm true',
    ]);
  });

  /** The current stamp of `ix`, as the build writes it. */
  async function stampOf(pool: pg.Pool, ix: ConcurrentIndex) {
    const { rows } = await pool.query(
      `SELECT 'plimail: PostgreSQL ' || current_setting('server_version_num')::int / 10000 AS s`,
    );
    return { legacy: rows[0].s as string, want: `${rows[0].s}, def ${definitionHash(ix)}` };
  }

  /** Each index named like `prefix%`: its table, whether it is valid, its definition. */
  async function indexesLike(pool: pg.Pool, prefix: string) {
    const { rows } = await pool.query(
      `SELECT c.relname AS name, i.indrelid::regclass::text AS table, i.indisvalid AS valid,
        pg_get_indexdef(c.oid) AS def
       FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname LIKE $1 ORDER BY 1`,
      [`${prefix}%`],
    );
    return rows as { name: string; table: string; valid: boolean; def: string }[];
  }

  it('never takes up a `_new` that is on another table, even stamped as current', async () => {
    const { db, pool } = await database('othertable');
    await pool.query(MESSAGES);
    await pool.query('CREATE TABLE other_mail (subject text)');
    const ix: ConcurrentIndex = {
      name: 'idx_messages_plain',
      table: 'messages',
      definition: '(lower(subject))',
    };
    const { want } = await stampOf(pool, ix);
    // Stale: the build looks for a pending swap. The `_new` it finds is complete and stamped, on other_mail.
    await pool.query('CREATE INDEX idx_messages_plain ON messages (lower(subject))');
    await pool.query(`COMMENT ON INDEX idx_messages_plain IS 'plimail: PostgreSQL 15'`);
    await pool.query('CREATE INDEX idx_messages_plain_new ON other_mail (lower(subject))');
    await pool.query(`COMMENT ON INDEX idx_messages_plain_new IS '${want}'`);
    expect(await buildConcurrentIndexes(db, [ix])).toEqual(['idx_messages_plain']);
    expect((await indexesLike(pool, 'idx_messages_plain')).map((r) => [r.name, r.table, r.valid])).toEqual([
      ['idx_messages_plain', 'messages', true],
    ]);
    expect(await buildConcurrentIndexes(db, [ix])).toEqual([]);
  });

  it('rebuilds an index whose definition changed, and never installs a `_new` built from the old one', async () => {
    const { db, pool } = await database('definition');
    await pool.query(MESSAGES);
    const before: ConcurrentIndex = {
      name: 'idx_messages_plain',
      table: 'messages',
      definition: 'USING btree (subject)',
    };
    const after: ConcurrentIndex = { ...before, definition: '(lower(subject))' };
    expect(await buildConcurrentIndexes(db, [before])).toEqual(['idx_messages_plain']);
    // The line breaks and the indentation do not count.
    const reflowed = { ...before, definition: 'USING  btree\n      (subject) ' };
    expect(definitionHash(reflowed)).toBe(definitionHash(before));
    expect(await buildConcurrentIndexes(db, [reflowed])).toEqual([]);
    // A release that changes the definition: built again, beside the old one.
    expect(await buildConcurrentIndexes(db, [after])).toEqual(['idx_messages_plain']);
    let found = await indexesLike(pool, 'idx_messages_plain');
    expect(found.map((r) => r.name)).toEqual(['idx_messages_plain']);
    expect(found[0]?.def).toContain('lower(subject)');

    // What an older release leaves when stopped during its swap: `_new` complete, stamped without the hash,
    // built from its definition. The next release does not take it up: it builds its own.
    const { legacy } = await stampOf(pool, after);
    await pool.query(`COMMENT ON INDEX idx_messages_plain IS 'plimail: PostgreSQL 15'`);
    await pool.query('CREATE INDEX idx_messages_plain_new ON messages (subject)');
    await pool.query(`COMMENT ON INDEX idx_messages_plain_new IS '${legacy}'`);
    expect(await buildConcurrentIndexes(db, [after])).toEqual(['idx_messages_plain']);
    found = await indexesLike(pool, 'idx_messages_plain');
    expect(found.map((r) => r.name)).toEqual(['idx_messages_plain']);
    expect(found[0]?.def).toContain('lower(subject)');

    // An index outside the search list stamped without the hash: nothing vouches for its definition.
    await pool.query(`COMMENT ON INDEX idx_messages_plain IS '${legacy}'`);
    expect(await buildConcurrentIndexes(db, [after])).toEqual(['idx_messages_plain']);
  });

  it('keeps a search index stamped before the hash and stamps it anew, unless its definition changed', async () => {
    const { db, pool } = await database('legacy');
    await pool.query(MESSAGES);
    await migrate(pool);
    await buildConcurrentIndexes(db);
    const defsOf = async () =>
      (await indexesLike(pool, 'idx_messages_search_')).map((r) => `${r.name} ${r.def}`).join('\n');
    const stamps = async () =>
      (
        await pool.query(`SELECT c.relname AS name, obj_description(c.oid, 'pg_class') AS stamp
          FROM pg_class c WHERE c.relname LIKE 'idx_messages_search_%' ORDER BY 1`)
      ).rows as { name: string; stamp: string }[];
    const wants = new Map<string, string>();
    // What #358 to #407 left on every install: the same definitions, stamped without the hash.
    for (const ix of SEARCH_INDEXES) wants.set(ix.name, (await stampOf(pool, ix)).want);
    for (const ix of BEFORE_HASH) {
      const { legacy } = await stampOf(pool, ix);
      await pool.query(`COMMENT ON INDEX ${ix.name} IS '${legacy}'`);
    }
    const before = await pool.query(`SELECT string_agg(oid::text, ',' ORDER BY relname) AS o FROM pg_class
      WHERE relname LIKE 'idx_messages_search_%'`);
    const defs = await defsOf();
    // Kept (no rebuild), and stamped with the hash.
    expect(await buildConcurrentIndexes(db)).toEqual([]);
    const after = await pool.query(`SELECT string_agg(oid::text, ',' ORDER BY relname) AS o FROM pg_class
      WHERE relname LIKE 'idx_messages_search_%'`);
    expect(after.rows[0].o).toBe(before.rows[0].o);
    expect(await defsOf()).toBe(defs);
    for (const { name, stamp } of await stamps()) expect(stamp).toBe(wants.get(name));

    // A later release changes a definition: an index still stamped without the hash is rebuilt too.
    const order = SEARCH_INDEXES.find((ix) => ix.name === 'idx_messages_search_order') as ConcurrentIndex;
    await pool.query(
      `COMMENT ON INDEX idx_messages_search_order IS '${(await stampOf(pool, order)).legacy}'`,
    );
    const changed = SEARCH_INDEXES.map((ix) =>
      ix === order ? { ...ix, definition: '(date DESC NULLS LAST, id)' } : ix,
    );
    expect(await buildConcurrentIndexes(db, changed)).toEqual(['idx_messages_search_order']);
    const rebuilt = (await indexesLike(pool, 'idx_messages_search_order'))[0];
    expect(rebuilt?.def).not.toContain('WHERE');
  });

  it('a stop during the lookup drops no leftover `_new`: no DROP waits for another transaction', async () => {
    const first = await database('lookupstop');
    await first.pool.query(MESSAGES);
    // Left by a rebuild stopped before its stamp: dropped first, and that DROP would wait for the blocker.
    await first.pool.query('CREATE INDEX idx_messages_slow_new ON messages (subject)');
    const { db } = await database('lookupstop', { pool: { dbPoolMax: 2, dbStatementTimeoutMs: 500 } });
    const blocker = await first.pool.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT count(*) FROM messages');
    const stop = new AbortController();
    // The stop comes while the lookup of `<name>` and `_new` runs: its cancel finds nothing to cancel.
    const hooked = hook(db, {
      after: (text) => {
        if (text.includes("obj_description(c.oid, 'pg_class')")) stop.abort();
      },
    });
    const ix = [{ name: 'idx_messages_slow', table: 'messages', definition: '(subject)' }];
    const started = Date.now();
    const err = await buildConcurrentIndexes(hooked, ix, stop.signal).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IndexBuildStopped);
    expect(Date.now() - started).toBeLessThan(5_000);
    // The DROP never began: it would have marked `_new` INVALID before it waited.
    expect((await indexesLike(first.pool, 'idx_messages_slow')).map((r) => [r.name, r.valid])).toEqual([
      ['idx_messages_slow_new', true],
    ]);
    await blocker.query('COMMIT');
    blocker.release();
  }, 60_000);

  it('cancels again a long statement that the first cancel missed', async () => {
    const { db, pool } = await database('recancel');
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
    // The first cancel looks before the CREATE INDEX is active (simulated: it looks at nothing).
    let cancels = 0;
    const hooked = hook(db, {
      before: (text) =>
        text.includes('pg_cancel_backend') && cancels++ === 0 ? sql`SELECT 1`.toOperationNode() : undefined,
    });
    const building = async () =>
      (
        await pool.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
           AND state = 'active' AND query LIKE 'CREATE INDEX CONCURRENTLY%'`,
        )
      ).rows[0].n as number;
    const stop = new AbortController();
    const run = buildConcurrentIndexes(hooked, slow, stop.signal).catch((err: unknown) => err);
    for (let i = 0; i < 100 && (await building()) === 0; i++) await new Promise((r) => setTimeout(r, 100));
    expect(await building()).toBe(1);
    const started = Date.now();
    stop.abort();
    expect(await run).toBeInstanceOf(IndexBuildStopped);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(cancels).toBeGreaterThanOrEqual(2);
    expect(await building()).toBe(0);
  }, 60_000);

  it('a stop during a short statement cancels nothing and starts no CREATE INDEX after it', async () => {
    const { db, pool } = await database('short');
    await pool.query(MESSAGES);
    await pool.query(`CREATE FUNCTION public.slow_fold(t text) RETURNS text LANGUAGE plpgsql IMMUTABLE
      AS $$ BEGIN PERFORM pg_sleep(0.01); RETURN t; END $$`);
    await pool.query(
      `INSERT INTO messages (subject, date) SELECT 'm' || n, now() FROM generate_series(1, 3000) n`,
    );
    const ix = [
      { name: 'idx_messages_fast', table: 'messages', definition: '(subject)' },
      { name: 'idx_messages_slow', table: 'messages', definition: '(public.slow_fold(subject))' },
    ];
    const stop = new AbortController();
    let cancels = 0;
    let lookups = 0;
    const hooked = hook(db, {
      // The stop comes just as the lookup of the second index is sent, after the first is built and stamped
      // (a stamp may be cancelled: it can wait for a lock on the index).
      before: (text) => {
        if (text.includes("obj_description(c.oid, 'pg_class')") && ++lookups === 2) stop.abort();
        if (text.includes('pg_cancel_backend')) cancels++;
        return undefined;
      },
    });
    const started = Date.now();
    const err = await buildConcurrentIndexes(hooked, ix, stop.signal).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IndexBuildStopped);
    expect(Date.now() - started).toBeLessThan(5_000);
    // The lookup was not cancelled: the first index is built and counts as built.
    expect((err as IndexBuildStopped).built).toEqual(['idx_messages_fast']);
    expect(String((err as Error).cause)).not.toContain('canceling statement');
    expect(cancels).toBeGreaterThanOrEqual(1);
    const { want } = await stampOf(pool, ix[0] as ConcurrentIndex);
    const { rows } = await pool.query(
      `SELECT obj_description('idx_messages_fast'::regclass, 'pg_class') AS stamp`,
    );
    expect(rows[0].stamp).toBe(want);
    // No build of the slow index began, not even one cancelled at once (it would be left INVALID).
    expect((await indexesLike(pool, 'idx_messages_')).map((r) => r.name)).toEqual(['idx_messages_fast']);
  }, 60_000);

  /** How many statements like `prefix%` wait for a lock in this database. */
  async function waitingOnLock(pool: pg.Pool, prefix: string) {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
       AND state = 'active' AND wait_event_type = 'Lock' AND query LIKE $1`,
      [`${prefix}%`],
    );
    return rows[0].n as number;
  }

  /** What `run` settled with, or 'still running' after `ms`: a build that ignores its stop fails the case. */
  function within<T>(run: Promise<T>, ms: number) {
    return Promise.race([run, new Promise<'still running'>((r) => setTimeout(() => r('still running'), ms))]);
  }

  it('cancels a restamp waiting for a lock on the index on its signal, and the next start restamps', async () => {
    const first = await database('restampwait');
    await first.pool.query(MESSAGES);
    await migrate(first.pool);
    const { db } = await database('restampwait', { pool: { dbPoolMax: 2, dbStatementTimeoutMs: 500 } });
    await buildConcurrentIndexes(db);
    const wants = new Map<string, string>();
    const legacies = new Map<string, string>();
    for (const ix of SEARCH_INDEXES) wants.set(ix.name, (await stampOf(first.pool, ix)).want);
    for (const ix of BEFORE_HASH) {
      const { legacy } = await stampOf(first.pool, ix);
      legacies.set(ix.name, legacy);
      await first.pool.query(`COMMENT ON INDEX ${ix.name} IS '${legacy}'`);
    }
    const oids = async () =>
      (
        await first.pool.query(`SELECT string_agg(oid::text, ',' ORDER BY relname) AS o FROM pg_class
          WHERE relname LIKE 'idx_messages_search_%'`)
      ).rows[0].o as string;
    const before = await oids();
    // Another session holds a lock on the third index (DDL on it, here an uncommitted COMMENT): its restamp
    // waits, past the pool's statement_timeout since the build lifts it.
    const blocked = SEARCH_INDEXES[2] as ConcurrentIndex;
    const blocker = await first.pool.connect();
    await blocker.query('BEGIN');
    await blocker.query(`COMMENT ON INDEX ${blocked.name} IS 'blocker'`);
    const stop = new AbortController();
    const run = buildConcurrentIndexes(db, SEARCH_INDEXES, stop.signal).catch((err: unknown) => err);
    try {
      for (let i = 0; i < 100 && (await waitingOnLock(first.pool, 'COMMENT ON INDEX')) === 0; i++)
        await new Promise((r) => setTimeout(r, 50));
      await new Promise((r) => setTimeout(r, 1000));
      expect(await waitingOnLock(first.pool, 'COMMENT ON INDEX')).toBe(1);
      const started = Date.now();
      stop.abort();
      const err = await within(run, 10_000);
      expect(err).toBeInstanceOf(IndexBuildStopped);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect((err as IndexBuildStopped).built).toEqual([]);
      expect(String((err as Error).cause)).toContain('canceling statement');
      expect(await waitingOnLock(first.pool, 'COMMENT ON INDEX')).toBe(0);
      const lock = await first.pool.query(
        'SELECT pg_try_advisory_lock(7361204920) AS ok, pg_advisory_unlock(7361204920)',
      );
      expect(lock.rows[0].ok).toBe(true);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      await run;
    }
    const stamps = async () =>
      (
        await first.pool.query(`SELECT c.relname AS name, obj_description(c.oid, 'pg_class') AS stamp
          FROM pg_class c WHERE c.relname LIKE 'idx_messages_search_%' ORDER BY 1`)
      ).rows as { name: string; stamp: string }[];
    // The cancelled restamp rolled back: the old-format stamp stays, still trusted. Those after it were
    // never reached.
    const order = SEARCH_INDEXES.map((ix) => ix.name);
    for (const { name, stamp } of await stamps()) {
      const old = order.indexOf(name) >= 2 && legacies.get(name);
      expect(stamp).toBe(old || wants.get(name));
    }
    // The next start rebuilds nothing and restamps the rest.
    expect(await buildConcurrentIndexes(db)).toEqual([]);
    expect(await oids()).toBe(before);
    for (const { name, stamp } of await stamps()) expect(stamp).toBe(wants.get(name));
  }, 60_000);

  it('cancels the stamp of a new index waiting for a lock on it, and the next start builds it again', async () => {
    const first = await database('stampwait');
    await first.pool.query(MESSAGES);
    await first.pool.query(
      `INSERT INTO messages (subject, date) SELECT 'M' || n, now() FROM generate_series(1, 50) n`,
    );
    const { db } = await database('stampwait', { pool: { dbPoolMax: 2, dbStatementTimeoutMs: 500 } });
    const ix = [{ name: 'idx_messages_plain', table: 'messages', definition: '(lower(subject))' }];
    const blocker = await first.pool.connect();
    // As soon as the index is built, another session locks it: the stamp after the build waits.
    const hooked = hook(db, {
      after: async (text) => {
        if (!text.startsWith('CREATE INDEX CONCURRENTLY')) return;
        await blocker.query('BEGIN');
        await blocker.query(`COMMENT ON INDEX idx_messages_plain IS 'blocker'`);
      },
    });
    const stop = new AbortController();
    const run = buildConcurrentIndexes(hooked, ix, stop.signal).catch((err: unknown) => err);
    try {
      for (let i = 0; i < 100 && (await waitingOnLock(first.pool, 'COMMENT ON INDEX')) === 0; i++)
        await new Promise((r) => setTimeout(r, 50));
      await new Promise((r) => setTimeout(r, 1000));
      expect(await waitingOnLock(first.pool, 'COMMENT ON INDEX')).toBe(1);
      const started = Date.now();
      stop.abort();
      const err = await within(run, 10_000);
      expect(err).toBeInstanceOf(IndexBuildStopped);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect((err as IndexBuildStopped).built).toEqual([]);
      expect(await waitingOnLock(first.pool, 'COMMENT ON INDEX')).toBe(0);
      const lock = await first.pool.query(
        'SELECT pg_try_advisory_lock(7361204920) AS ok, pg_advisory_unlock(7361204920)',
      );
      expect(lock.rows[0].ok).toBe(true);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      await run;
    }
    const state = async () =>
      (
        await first.pool.query(`SELECT c.relname AS name, i.indisvalid AS valid, c.oid::int AS oid,
          obj_description(c.oid, 'pg_class') AS stamp
          FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
          WHERE c.relname LIKE 'idx_messages_plain%' ORDER BY 1`)
      ).rows as { name: string; valid: boolean; oid: number; stamp: string | null }[];
    // What the stop left: the index built, valid, without a stamp. Never trusted as current.
    const left = await state();
    expect(left.map((r) => [r.name, r.valid, r.stamp])).toEqual([['idx_messages_plain', true, null]]);
    // The next start builds it again beside, swaps, stamps it and analyzes the table.
    expect(await buildConcurrentIndexes(db, ix)).toEqual(['idx_messages_plain']);
    const { want } = await stampOf(first.pool, ix[0] as ConcurrentIndex);
    const after = await state();
    expect(after.map((r) => [r.name, r.valid, r.stamp])).toEqual([['idx_messages_plain', true, want]]);
    expect(after[0]?.oid).not.toBe(left[0]?.oid);
    expect(await buildConcurrentIndexes(db, ix)).toEqual([]);
  }, 60_000);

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
