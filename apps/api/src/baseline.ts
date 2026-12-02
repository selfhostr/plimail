// The base schema of a fresh install. The new backend runs on the old backend's Postgres schema
// (docs/PLAN.md, no data migration but 0003/0004, see migrations.ts) and `applyMigrations` only adds to it, so an empty database needs
// that schema first. It comes from the schema dump in @plimail/core (pg_dump -s of production).
//
// At startup, before the migrations:
// - a `users` table: the old backend's schema is there, nothing is applied;
// - no table at all in `public`: the dump is applied in one transaction;
// - tables but no `users`: neither empty nor ours, refused before any write.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';
import { OLD_BACKEND_MIGRATIONS } from './oldMigrations.ts';

export type BaselineSchema = {
  /** Where the SQL was read from. */
  source: string;
  /** The dump as statements, one per entry, ready to run in a transaction. */
  statements: string[];
};

export class SchemaRefusedError extends Error {}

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
  log?: Pick<Logger, 'info'>,
  load: () => BaselineSchema = () => loadBaselineSchema(),
): Promise<'present' | 'applied'> {
  const tables = await publicTables(db);
  if (tables.includes('users')) return 'present';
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
