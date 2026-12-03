// Rewrites every encrypted value under the current ENCRYPTION_KEY (scripts/rotate-encryption-key.ts).
// Batched by primary key, one transaction per batch, and idempotent: a value already under the current key in
// the asked format is left as it is, so a run that stops halfway is simply run again.
import type pg from 'pg';
import { type EncryptionContext, type KeyInput, type ReencryptResult, reencrypt } from './crypto.ts';

export type EncryptedColumn = {
  table: string;
  /** The primary key: it orders the batches and is the row id a v2 value is bound to. */
  key: string;
  column: string;
  /** `text`: the value itself is encrypted. `jsonb` and `json-text`: a JSON document whose string values may be. */
  kind: 'text' | 'jsonb' | 'json-text';
};

/**
 * Every column the old backend and this one write with `encrypt()`. A table this database does not have
 * (yet) is reported `missing` and skipped, so a column can be listed before the migration that creates it.
 * apps/api `keyRotation.test.ts` fails when code encrypts into a column missing here.
 */
export const ENCRYPTED_COLUMNS: readonly EncryptedColumn[] = [
  { table: 'email_accounts', key: 'id', column: 'auth_pass', kind: 'text' },
  { table: 'email_accounts', key: 'id', column: 'smtp_auth_pass', kind: 'text' },
  { table: 'email_accounts', key: 'id', column: 'oauth_access_token', kind: 'text' },
  { table: 'email_accounts', key: 'id', column: 'oauth_refresh_token', kind: 'text' },
  { table: 'users', key: 'id', column: 'totp_secret', kind: 'text' },
  { table: 'oidc_providers', key: 'id', column: 'client_secret', kind: 'text' },
  { table: 'caldav_accounts', key: 'id', column: 'password', kind: 'text' },
  // apps/api migration 0008 (remote CardDAV address books)
  { table: 'carddav_accounts', key: 'id', column: 'password', kind: 'text' },
  // the user's own AI provider key (#244)
  { table: 'user_ai_settings', key: 'user_id', column: 'api_key', kind: 'text' },
  // the HMAC key of the TOTP recovery codes, row `totp_recovery_codes` (#283)
  { table: 'instance_keys', key: 'name', column: 'value', kind: 'text' },
  { table: 'ai_codex_credentials', key: 'singleton', column: 'encrypted_payload', kind: 'text' },
  // OAuth client secrets, Todoist tokens, CardDAV passwords
  { table: 'integration_config', key: 'id', column: 'config', kind: 'jsonb' },
  // system_email_config.pass
  { table: 'system_settings', key: 'key', column: 'value', kind: 'json-text' },
];

export type ColumnReport = {
  table: string;
  column: string;
  /** The table or column does not exist in this database. */
  missing: boolean;
  /** Rows holding at least one encrypted value. */
  rows: number;
  /** Rows rewritten (or, in a dry run, that would be). */
  rewritten: number;
  /** Values that no configured key opens: left alone. Ids and JSON paths only, never a value. */
  unreadable: { id: string; path: string; reason: string }[];
  /** Rows changed by someone else between the read and the write: left alone, a new run picks them up. */
  conflicts: number;
};

export type RotateOptions = {
  pool: pg.Pool;
  key: KeyInput;
  format?: 'v1' | 'v2';
  dryRun?: boolean;
  batchSize?: number;
  columns?: readonly EncryptedColumn[];
  onBatch?: (report: ColumnReport) => void;
  /** Called between reading a batch and writing it; tests use it to change a row meanwhile. */
  onRead?: () => Promise<void> | void;
};

const ident = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unexpected identifier ${name}`);
  return `"${name}"`;
};

const ENCRYPTED = /^enc:v[12]:/;

type Rewrite = { value: string; changed: boolean; unreadable: { path: string; reason: string }[] };

function rewriteText(value: string, col: EncryptedColumn, id: string, opts: RotateOptions): Rewrite {
  if (col.kind === 'text') {
    const r = reencrypt(value, opts.key, reencryptOpts(opts, { table: col.table, column: col.column, id }));
    return fold(value, r, col.column);
  }
  let doc: unknown;
  try {
    doc = JSON.parse(value);
  } catch {
    // A text setting that is not JSON: the value as a whole.
    return rewriteText(value, { ...col, kind: 'text' }, id, opts);
  }
  const unreadable: Rewrite['unreadable'] = [];
  let changed = false;
  const walk = (node: unknown, path: string): unknown => {
    if (typeof node === 'string') {
      if (!ENCRYPTED.test(node)) return node;
      const context = { table: col.table, column: path, id };
      const r = fold(node, reencrypt(node, opts.key, reencryptOpts(opts, context)), path);
      unreadable.push(...r.unreadable);
      changed ||= r.changed;
      return r.value;
    }
    if (Array.isArray(node)) return node.map((x, i) => walk(x, `${path}.${i}`));
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v, `${path}.${k}`)]));
    }
    return node;
  };
  const next = walk(doc, col.column);
  return { value: changed ? JSON.stringify(next) : value, changed, unreadable };
}

const reencryptOpts = (opts: RotateOptions, context: EncryptionContext) => ({
  format: opts.format ?? 'v1',
  context,
});

function fold(value: string, r: ReencryptResult, path: string): Rewrite {
  if (r.status === 'rewritten') return { value: r.value, changed: true, unreadable: [] };
  if (r.status === 'unreadable') return { value, changed: false, unreadable: [{ path, reason: r.reason }] };
  return { value, changed: false, unreadable: [] };
}

async function columnExists(pool: pg.Pool, col: EncryptedColumn): Promise<boolean> {
  const { rowCount } = await pool.query(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = $1 AND column_name IN ($2, $3)`,
    [col.table, col.column, col.key],
  );
  return rowCount === 2;
}

async function rotateColumn(col: EncryptedColumn, opts: RotateOptions): Promise<ColumnReport> {
  const report: ColumnReport = {
    table: col.table,
    column: col.column,
    missing: false,
    rows: 0,
    rewritten: 0,
    unreadable: [],
    conflicts: 0,
  };
  if (!(await columnExists(opts.pool, col))) return { ...report, missing: true };
  const t = ident(col.table);
  const k = ident(col.key);
  const c = ident(col.column);
  const asText = col.kind === 'jsonb' ? `${c}::text` : c;
  const match = col.kind === 'text' ? `${c} LIKE 'enc:v%'` : `${asText} LIKE '%enc:v%'`;
  const write = col.kind === 'jsonb' ? '$1::jsonb' : '$1';
  const same = col.kind === 'jsonb' ? `${c} = $3::jsonb` : `${c} = $3`;
  const limit = opts.batchSize ?? 500;
  let cursor: unknown = null;
  for (;;) {
    const { rows } = await opts.pool.query<{ k: unknown; id: string; v: string }>(
      `SELECT ${k} AS k, ${k}::text AS id, ${asText} AS v FROM ${t}
        WHERE ${match} AND ($1::text IS NULL OR ${k} > $2)
        ORDER BY ${k} LIMIT $3`,
      [cursor === null ? null : 'x', cursor, limit],
    );
    if (rows.length === 0) break;
    const updates: { k: unknown; value: string; old: string }[] = [];
    for (const row of rows) {
      report.rows++;
      const r = rewriteText(row.v, col, row.id, opts);
      report.unreadable.push(...r.unreadable.map((u) => ({ id: row.id, ...u })));
      if (r.changed) updates.push({ k: row.k, value: r.value, old: row.v });
    }
    await opts.onRead?.();
    if (opts.dryRun) {
      report.rewritten += updates.length;
    } else if (updates.length > 0) {
      const client = await opts.pool.connect();
      try {
        await client.query('BEGIN');
        for (const u of updates) {
          // Only if nobody wrote the column since it was read: a newer value is already under the current key.
          const res = await client.query(`UPDATE ${t} SET ${c} = ${write} WHERE ${k} = $2 AND ${same}`, [
            u.value,
            u.k,
            u.old,
          ]);
          if (res.rowCount === 1) report.rewritten++;
          else report.conflicts++;
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }
    opts.onBatch?.(report);
    cursor = rows.at(-1)?.k;
    if (rows.length < limit) break;
  }
  return report;
}

/** Runs every known column in turn. Throws on a database error; the batches already committed stay. */
export async function rotateEncryptionKey(opts: RotateOptions): Promise<ColumnReport[]> {
  const reports: ColumnReport[] = [];
  for (const col of opts.columns ?? ENCRYPTED_COLUMNS) reports.push(await rotateColumn(col, opts));
  return reports;
}
