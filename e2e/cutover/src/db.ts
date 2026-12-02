// Direct reads of the shared database: what changed under the API, never a write except where a
// check says so.
import pg from 'pg';
import type { CutoverConfig } from './config.ts';

export async function withDb<T>(cfg: CutoverConfig, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    host: '127.0.0.1',
    port: cfg.pgPort,
    user: 'mailflow',
    password: cfg.dbPassword,
    database: 'mailflow',
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export type SchemaSnapshot = {
  /** `table.column type nullable default`, one per column of the public schema. */
  columns: string[];
  /** `name: definition` of every index. */
  indexes: string[];
  /** `key=value` of every system_settings row. */
  settings: string[];
  /** `name schema` of every installed extension (0007 adds unaccent and pg_trgm). */
  extensions: string[];
  /** `name(arguments)` of the public schema's own functions, not those an extension installs. */
  functions: string[];
  /** `table.name: definition` of the check, foreign key, unique, primary key and exclusion constraints. */
  constraints: string[];
};

export async function snapshot(cfg: CutoverConfig): Promise<SchemaSnapshot> {
  return withDb(cfg, async (db) => {
    const columns = await db.query<{ c: string }>(
      `SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') AS c
         FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1`,
    );
    const indexes = await db.query<{ c: string }>(
      `SELECT indexname || ': ' || indexdef AS c FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`,
    );
    const settings = await db.query<{ c: string }>(
      `SELECT key || '=' || value AS c FROM system_settings ORDER BY 1`,
    );
    const extensions = await db.query<{ c: string }>(
      `SELECT e.extname || ' ' || n.nspname AS c
         FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace ORDER BY 1`,
    );
    const functions = await db.query<{ c: string }>(
      `SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS c
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
        ORDER BY 1`,
    );
    const constraints = await db.query<{ c: string }>(
      `SELECT c.conrelid::regclass::text || '.' || c.conname || ': ' || pg_get_constraintdef(c.oid) AS c
         FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'public' AND c.contype IN ('c', 'f', 'u', 'p', 'x') ORDER BY 1`,
    );
    const rows = (r: { rows: { c: string }[] }) => r.rows.map((x) => x.c);
    return {
      columns: rows(columns),
      indexes: rows(indexes),
      settings: rows(settings),
      extensions: rows(extensions),
      functions: rows(functions),
      constraints: rows(constraints),
    };
  });
}

export function diffList(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const b = new Set(before);
  const a = new Set(after);
  return { added: after.filter((x) => !b.has(x)), removed: before.filter((x) => !a.has(x)) };
}

/**
 * Column changes the new backend's startup may make on purpose, by `table.column` with the column as
 * it must end up (`type nullable default`): #110 makes `messages.is_deleted` NOT NULL DEFAULT false
 * (migration 0003; the old backend never writes the column, so it keeps working after a rollback).
 */
export const ALLOWED_COLUMN_CHANGES: Record<string, string> = {
  'messages.is_deleted': 'boolean NO false',
};

export type ColumnChanges = {
  /** Tables that only exist after (their columns are not listed again). */
  tablesAdded: string[];
  /** `table.column` of columns added to a table that already existed. */
  added: string[];
  /** `table.column` of columns that are gone. */
  removed: string[];
  /** `table.column: before -> after` of columns whose type, nullability or default changed. */
  altered: string[];
  /** The subset of `altered` that `ALLOWED_COLUMN_CHANGES` does not cover. */
  unexpected: string[];
};

/** Compares two `SchemaSnapshot.columns` lists column by column. */
export function columnChanges(before: string[], after: string[]): ColumnChanges {
  const split = (rows: string[]) =>
    new Map(
      rows.map((row) => {
        const space = row.indexOf(' ');
        return [row.slice(0, space), row.slice(space + 1).trim()] as const;
      }),
    );
  const b = split(before);
  const a = split(after);
  const tableOf = (key: string) => key.split('.')[0] ?? key;
  const oldTables = new Set([...b.keys()].map(tableOf));
  const tablesAdded = [...new Set([...a.keys()].map(tableOf).filter((t) => !oldTables.has(t)))];
  const added = [...a.keys()].filter((k) => !b.has(k) && oldTables.has(tableOf(k)));
  const removed = [...b.keys()].filter((k) => !a.has(k));
  const changed = [...a.keys()].filter((k) => b.has(k) && b.get(k) !== a.get(k));
  const describe = (k: string) => `${k}: ${b.get(k)} -> ${a.get(k)}`;
  return {
    tablesAdded,
    added,
    removed,
    altered: changed.map(describe),
    unexpected: changed.filter((k) => ALLOWED_COLUMN_CHANGES[k] !== a.get(k)).map(describe),
  };
}
