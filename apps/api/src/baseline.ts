// The base schema of a fresh install. The new backend runs on the old backend's Postgres schema
// (docs/PLAN.md, no data migration but 0003/0004, see migrations.ts) and `applyMigrations` only adds to it, so an empty database needs
// that schema first. It comes from the schema dump in @plimail/core (pg_dump -s of production).
//
// At startup, before the migrations:
// - a `users` table: the old backend's schema is there, nothing is applied, but its level is checked
//   (`checkLegacySchema`): a database the old backend left before one of `OLD_BACKEND_MIGRATIONS` is refused;
// - no table at all in `public`: the dump is applied in one transaction;
// - tables but no `users`: neither empty nor ours, refused before any write.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database, DB, Logger } from '@plimail/core';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { OLD_BACKEND_MIGRATIONS } from './oldMigrations.ts';
import { sequenceLagError, sequencesBehind } from './sequences.ts';

export type BaselineSchema = {
  /** Where the SQL was read from. */
  source: string;
  /** The dump as statements, one per entry, ready to run in a transaction. */
  statements: string[];
};

export class SchemaRefusedError extends Error {}

/** PostgreSQL 14 or newer: the change feed (0056) needs `xid8` and `CREATE OR REPLACE TRIGGER`. */
export const MIN_SERVER_VERSION_NUM = 140_000;

/** Why the server is too old, or null. `num` is `server_version_num` (e.g. 160004 for 16.4). */
export function serverVersionError(num: number, version = String(num)): string | null {
  if (Number.isInteger(num) && num >= MIN_SERVER_VERSION_NUM) return null;
  return `PostgreSQL ${version} is too old: Plimail needs PostgreSQL 14 or newer (16 is the tested version)`;
}

/** Reads the server's version and refuses one older than 14 (SchemaRefusedError). */
export async function checkServerVersion(db: Database): Promise<void> {
  const { rows } = await sql<{ num: string; version: string }>`
    SELECT current_setting('server_version_num') AS num, current_setting('server_version') AS version`.execute(
    db,
  );
  const error = serverVersionError(Number(rows[0]?.num), rows[0]?.version);
  if (error) throw new SchemaRefusedError(error);
}

/** Any fixed key: two API processes starting at once on an empty database apply the schema once. */
const LOCK_KEY = 7_361_204_918;

/**
 * Where the dump is looked for, in order:
 * - `baseline.sql` next to the running file (the bundle: tsdown copies it to `dist/`, the image keeps it);
 * - `test/schema.sql` of the @plimail/core package (a checkout: `pnpm dev`, `pnpm start`, the tests).
 */
export function baselineCandidates(): string[] {
  const here = fileURLToPath(import.meta.url);
  const paths = [join(dirname(here), 'baseline.sql')];
  try {
    const core = createRequire(here).resolve('@plimail/core');
    paths.push(join(dirname(core), '..', 'test', 'schema.sql'));
  } catch {
    // Not in a checkout (the bundle inlines @plimail/core): only the file next to it counts.
  }
  return paths;
}

export function loadBaselineSchema(candidates: string[] = baselineCandidates()): BaselineSchema {
  for (const source of candidates) {
    let text: string;
    try {
      text = readFileSync(source, 'utf8');
    } catch {
      continue;
    }
    return { source, statements: dumpStatements(text) };
  }
  throw new Error(
    `the database is empty and the base schema SQL was not found (looked at: ${candidates.join(', ')}). ` +
      'Build the image with dist/baseline.sql next to server.mjs, or load packages/core/test/schema.sql into the database by hand.',
  );
}

/**
 * Turns pg_dump output (made for psql) into statements that run through any driver, inside a
 * transaction, without leaving anything on the connection:
 * - psql meta-commands (`\restrict`, `\unrestrict`) are dropped;
 * - the dump's session settings (`SET ...`, the empty `search_path`) become local to the transaction,
 *   so the pooled connection gets its defaults back after COMMIT.
 */
export function dumpStatements(dump: string): string[] {
  const text = dump
    .split('\n')
    .filter((line) => !line.startsWith('\\'))
    .join('\n');
  return splitStatements(text).map((s) =>
    s
      .replace(/^SET\s+(?!LOCAL\b)/i, 'SET LOCAL ')
      .replace(/^(SELECT\s+pg_catalog\.set_config\(.*),\s*false\)$/is, '$1, true)'),
  );
}

/** Splits SQL on `;`, outside comments, quoted strings, quoted identifiers and dollar-quoted bodies. */
function splitStatements(text: string): string[] {
  const out: string[] = [];
  let current = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const rest = text.slice(i);
    if (ch === '-' && text[i + 1] === '-') {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end + 1;
      current += '\n';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      current += ' ';
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === ch && text[j + 1] === ch) j += 2;
        else if (text[j] === ch) break;
        else j++;
      }
      current += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    const dollar = ch === '$' ? /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest) : null;
    if (dollar) {
      const tag = dollar[0];
      const end = text.indexOf(tag, i + tag.length);
      const stop = end === -1 ? text.length : end + tag.length;
      current += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === ';') {
      if (current.trim()) out.push(current.trim());
      current = '';
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

async function publicTables(db: Database): Promise<string[]> {
  const { rows } = await sql<{ name: string }>`
    SELECT table_name AS name FROM information_schema.tables
    WHERE table_schema = 'public' ORDER BY table_name`.execute(db);
  return rows.map((r) => r.name);
}

function refuse(tables: string[]): never {
  const shown =
    tables.slice(0, 10).join(', ') + (tables.length > 10 ? `, ... (${tables.length} in all)` : '');
  throw new SchemaRefusedError(
    `the database has tables but no "users" table (${shown}): it is neither empty nor at the Plimail schema, ` +
      'so the base schema is not applied. Point DATABASE_URL at an empty database or at the database of the old backend.',
  );
}

/**
 * The dump has the `schema_migrations` table but no rows: record what the old backend had applied, so that it
 * does not replay (and fail on) its migrations when it starts again on this database.
 */
async function recordOldMigrations(trx: Database): Promise<void> {
  const { rows } = await sql<{
    t: string | null;
  }>`SELECT to_regclass('public.schema_migrations') AS t`.execute(trx);
  if (!rows[0]?.t) return;
  await sql`INSERT INTO public.schema_migrations (version)
    SELECT unnest(${sql.val(OLD_BACKEND_MIGRATIONS)}::text[]) ON CONFLICT (version) DO NOTHING`.execute(trx);
}

/**
 * Makes sure the old backend's schema is there before `applyMigrations` runs (see the top of the file).
 * `load` is only called when the database is empty.
 */
export async function ensureBaseSchema(
  db: Database,
  log?: Pick<Logger, 'info' | 'warn'>,
  load: () => BaselineSchema = () => loadBaselineSchema(),
): Promise<'present' | 'applied'> {
  await checkServerVersion(db);
  const tables = await publicTables(db);
  if (tables.includes('users')) {
    await checkLegacySchema(db, log);
    return 'present';
  }
  if (tables.length > 0) refuse(tables);
  const schema = load();
  const applied = await db.transaction().execute(async (trx) => {
    // The pool's statement_timeout (PG_STATEMENT_TIMEOUT_MS) is for requests: a long migration (an index on
    // a large table, a backfill) must not be cancelled half way. Lifted for this transaction only.
    await sql`SET LOCAL statement_timeout = 0`.execute(trx);
    await sql`SELECT pg_advisory_xact_lock(${LOCK_KEY})`.execute(trx);
    const now = await publicTables(trx);
    if (now.includes('users')) return false; // another process did it while we waited
    if (now.length > 0) refuse(now);
    for (const statement of schema.statements) await sql.raw(statement).execute(trx);
    await recordOldMigrations(trx);
    return true;
  });
  if (!applied) return 'present';
  log?.info(
    { source: schema.source, statements: schema.statements.length },
    'base schema applied to an empty database',
  );
  return 'applied';
}

/**
 * The level of the old backend's schema, read from its `schema_migrations` (one row per migration file it
 * applied, written by its own runner at startup). Reads only.
 * - `untracked`: no `schema_migrations` table, so the level cannot be told;
 * - `unrecorded`: the table has no rows, as when the schema dump was loaded by hand (the dump has no rows);
 * - `tracked`: `missing` are expected migrations the database lacks, `extra` the ones this backend does not know.
 */
export type LegacySchemaState =
  | { kind: 'untracked' }
  | { kind: 'unrecorded' }
  | { kind: 'tracked'; missing: string[]; extra: string[] };

export async function readLegacySchema(
  db: Database,
  expected: readonly string[] = OLD_BACKEND_MIGRATIONS,
): Promise<LegacySchemaState> {
  const { rows: found } = await sql<{
    t: string | null;
  }>`SELECT to_regclass('public.schema_migrations') AS t`.execute(db);
  if (!found[0]?.t) return { kind: 'untracked' };
  const { rows } = await sql<{
    version: string;
  }>`SELECT version FROM public.schema_migrations ORDER BY version`.execute(db);
  if (rows.length === 0) return { kind: 'unrecorded' };
  const applied = new Set(rows.map((r) => r.version));
  const known = new Set(expected);
  return {
    kind: 'tracked',
    missing: expected.filter((v) => !applied.has(v)),
    extra: rows.map((r) => r.version).filter((v) => !known.has(v)),
  };
}

function listed(versions: string[]): string {
  return versions.slice(0, 20).join(', ') + (versions.length > 20 ? `, ... (${versions.length} in all)` : '');
}

/** What a legacy schema state means for a start: an error that refuses it, and warnings that do not. */
export function legacySchemaVerdict(state: LegacySchemaState): { error?: string; warnings: string[] } {
  if (state.kind === 'untracked') {
    return {
      warnings: [
        'the database has a "users" table but no "schema_migrations" table: the level of the old backend\'s ' +
          'schema cannot be checked, so it is assumed to be the one this backend was built against',
      ],
    };
  }
  if (state.kind === 'unrecorded') {
    return {
      warnings: [
        '"schema_migrations" is empty (the schema dump loaded by hand?): the level of the old backend\'s ' +
          'schema cannot be checked, so it is assumed to be the one this backend was built against',
      ],
    };
  }
  const warnings =
    state.extra.length > 0
      ? [
          `"schema_migrations" has ${state.extra.length} migration(s) of the old backend this backend does not ` +
            `know (${listed(state.extra)}): an old backend newer than the one this backend was built against. ` +
            'Starting anyway; check its release notes for schema changes this backend may not expect.',
        ]
      : [];
  if (state.missing.length === 0) return { warnings };
  return {
    error:
      `the database is behind the old backend schema this backend was built against: ${state.missing.length} ` +
      `migration(s) missing from "schema_migrations" (${listed(state.missing)}). Nothing was written. ` +
      'Upgrade the old backend to its latest release and start it once (it applies its migrations at startup), ' +
      'then start this backend again.',
    warnings,
  };
}

/**
 * Refuses a database of the old backend older than `OLD_BACKEND_MIGRATIONS`, before any write: started on it,
 * this backend would boot and then fail route by route on the columns and tables it lacks. Unknown extra
 * migrations (a newer old backend) only warn. Runs at every start on an existing database.
 */
export async function checkLegacySchema(db: Database, log?: Pick<Logger, 'warn'>): Promise<void> {
  const verdict = legacySchemaVerdict(await readLegacySchema(db));
  for (const line of verdict.warnings) log?.warn(line);
  if (verdict.error) throw new SchemaRefusedError(verdict.error);
}

/**
 * `--check-config=schema`: what a start would decide about this database, read only (nothing is applied,
 * not even to an empty database), sequences behind their columns included. `schema ok` as the last line on stdout and 0, or the reason on stderr and 1.
 * Warnings are `warning:` lines on stderr and never change the exit code.
 */
export async function runSchemaCheck(
  db: Database,
  out: { stdout(line: string): void; stderr(line: string): void },
): Promise<0 | 1> {
  // Read only by construction, and enforced by Postgres: a write here fails with "read-only transaction".
  const code = await readOnly(db, async (trx): Promise<0 | 1> => {
    try {
      await checkServerVersion(trx);
    } catch (err) {
      out.stderr((err as Error).message);
      return 1;
    }
    const tables = await publicTables(trx);
    if (tables.length === 0) {
      out.stdout('the database is empty: the base schema will be applied at the first start');
      return 0;
    }
    if (!tables.includes('users')) {
      try {
        refuse(tables);
      } catch (err) {
        out.stderr((err as Error).message);
        return 1;
      }
    }
    const verdict = legacySchemaVerdict(await readLegacySchema(trx));
    for (const line of verdict.warnings) out.stderr(`warning: ${line}`);
    if (verdict.error) {
      out.stderr(verdict.error);
      return 1;
    }
    const lag = sequenceLagError(await sequencesBehind(trx));
    if (lag) {
      out.stderr(lag);
      return 1;
    }
    return 0;
  });
  if (code === 0) out.stdout('schema ok');
  return code;
}

/**
 * Runs `fn` in a `READ ONLY` transaction: Postgres refuses any write inside it. `setAccessMode` makes the pg
 * driver open it with `START TRANSACTION READ ONLY`; `SET TRANSACTION READ ONLY` repeats it for a driver that
 * drops the access mode (the PGlite dialect of the tests opens a plain `BEGIN`).
 */
export function readOnly<T>(db: Database, fn: (trx: Database) => Promise<T>): Promise<T> {
  return db
    .transaction()
    .setAccessMode('read only')
    .execute(async (trx) => {
      await sql`SET TRANSACTION READ ONLY`.execute(trx);
      return fn(trx);
    });
}

/** How long `--check-config=schema` waits for the database before it gives up. */
export const SCHEMA_CHECK_CONNECT_TIMEOUT_MS = 10_000;

/**
 * The pool of `--check-config=schema`, apart from `createDb`: one connection, every transaction of the session
 * read only (`default_transaction_read_only`, on top of `readOnly`), and a database that does not answer (a
 * blackholed host or port) fails after `connectTimeoutMs` instead of the OS TCP timeout.
 */
export function openSchemaCheckDb(
  databaseUrl: string,
  connectTimeoutMs = SCHEMA_CHECK_CONNECT_TIMEOUT_MS,
): { db: Database; pool: pg.Pool } {
  const pool = new pg.Pool(schemaCheckPoolConfig(databaseUrl, connectTimeoutMs));
  // An idle client dying after the check is not worth a crash: the result is already printed.
  pool.on('error', () => {});
  return { db: new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }), pool };
}

export function schemaCheckPoolConfig(databaseUrl: string, connectTimeoutMs: number): pg.PoolConfig {
  return {
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: connectTimeoutMs,
    options: '-c default_transaction_read_only=on',
  };
}
