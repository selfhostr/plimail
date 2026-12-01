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
    return {
      columns: columns.rows.map((r) => r.c),
      indexes: indexes.rows.map((r) => r.c),
      settings: settings.rows.map((r) => r.c),
    };
  });
}

export function diffList(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const b = new Set(before);
  const a = new Set(after);
  return { added: after.filter((x) => !b.has(x)), removed: before.filter((x) => !a.has(x)) };
}
