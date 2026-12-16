// Boot check that ENCRYPTION_KEY opens the stored data. A wrong key (a typo, the `.env` of another instance
// after a restore) would otherwise start "fine", then fail every account one by one with `decrypt failed`.
// No canary row: one `enc:v1` value is sampled from each encrypted column that holds one, and decrypted in
// memory. Only table and column names are ever reported, never a value.
import { type Database, decrypt } from '@plimail/core';
import { sql } from 'kysely';
import { RECORDS } from './backup/tables.ts';
import { envFlag } from './config.ts';

export type EncryptedColumn = { table: string; column: string };

/**
 * Every column that holds `enc:v1` values under ENCRYPTION_KEY: the `enc` columns of the backup catalog
 * (backup/tables.ts, which a new secret column has to join) plus the public link tokens, a table a backup leaves
 * out. `instance_keys.value` comes first: on an instance with one TOTP recovery set it is always there.
 */
export const ENCRYPTED_COLUMNS: readonly EncryptedColumn[] = (() => {
  const fromCatalog = RECORDS.flatMap((r) =>
    Object.entries(r.columns)
      .filter(([, spec]) => spec !== true && spec.secret === 'enc')
      .map(([column]) => ({ table: r.table, column })),
  );
  const all = [...fromCatalog, { table: 'calendar_public_links', column: 'token_enc' }];
  return [
    ...all.filter((c) => c.table === 'instance_keys'),
    ...all.filter((c) => c.table !== 'instance_keys'),
  ];
})();

/** `ENCRYPTION_KEY_CHECK_DISABLED`: `1` or `true` only, for a deliberate key change. */
export function encryptionKeyCheckDisabled(env: Record<string, string | undefined>): boolean {
  return envFlag(env.ENCRYPTION_KEY_CHECK_DISABLED, 'strict');
}

export type KeySample = {
  /** `table.column` of each column that had an `enc:v1` value, in check order. */
  opened: string[];
  failed: string[];
};

const name = (c: EncryptedColumn) => `${c.table}.${c.column}`;

/** Reads one `enc:v1` value per existing encrypted column and tries ENCRYPTION_KEY on it. Reads only. */
export async function sampleEncryptedValues(
  db: Database,
  encryptionKey: string | undefined,
  columns: readonly EncryptedColumn[] = ENCRYPTED_COLUMNS,
): Promise<KeySample> {
  // Only the columns this schema has: an older schema (the old backend, before a migration) lacks some.
  const present = await sql<{ table_name: string; column_name: string }>`
    SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema()
  `.execute(db);
  const has = new Set(present.rows.map((r) => `${r.table_name}.${r.column_name}`));
  const sample: KeySample = { opened: [], failed: [] };
  const silent = { error() {} };
  for (const c of columns) {
    if (!has.has(name(c))) continue;
    const { rows } = await sql<{ v: string }>`
      SELECT ${sql.ref(c.column)}::text AS v FROM ${sql.table(c.table)}
      WHERE ${sql.ref(c.column)}::text LIKE 'enc:v1:%' LIMIT 1
    `.execute(db);
    const value = rows[0]?.v;
    if (value === undefined) continue;
    (decrypt(value, encryptionKey, silent) === null ? sample.failed : sample.opened).push(name(c));
  }
  return sample;
}

export type KeyVerdict = { ok: true; note: string; warning?: string } | { ok: false; error: string };

/**
 * Refuses only when values exist and none opens: that is a wrong key. Some failing beside some opening is a
 * damaged or foreign value (a partial restore), not a wrong key: a warning, the start goes on.
 */
export function keyVerdict(sample: KeySample): KeyVerdict {
  const { opened, failed } = sample;
  if (opened.length === 0 && failed.length === 0) {
    return { ok: true, note: 'encryption key: no encrypted value stored yet, nothing to check' };
  }
  if (opened.length === 0) {
    return {
      ok: false,
      error:
        `ENCRYPTION_KEY does not open the stored data: none of the ${failed.length} encrypted values sampled ` +
        `decrypts (${failed.join(', ')}). It is not the key this database was written with: set the ENCRYPTION_KEY ` +
        'of this instance (after a restore, the one of the .env backed up with the database). To start anyway ' +
        'with a new key, knowing every stored mail password, OAuth token and two-factor secret is then lost, set ' +
        'ENCRYPTION_KEY_CHECK_DISABLED=1.',
    };
  }
  const note = `encryption key ok: ${opened.length} encrypted value(s) decrypt`;
  if (failed.length === 0) return { ok: true, note };
  return {
    ok: true,
    note,
    warning:
      `some stored values do not decrypt with ENCRYPTION_KEY although others do (${failed.join(', ')}): ` +
      'damaged values or values from another instance; the accounts that hold them have to be set up again',
  };
}

/** The check of `--check-config=schema`, in a read-only session. 0 when it passes or is turned off. */
export async function runEncryptionKeyCheck(
  db: Database,
  env: Record<string, string | undefined>,
  encryptionKey: string | undefined,
  out: { stdout(line: string): void; stderr(line: string): void },
): Promise<0 | 1> {
  if (encryptionKeyCheckDisabled(env)) {
    out.stderr('warning: encryption key check skipped (ENCRYPTION_KEY_CHECK_DISABLED)');
    return 0;
  }
  const verdict = keyVerdict(await sampleEncryptedValues(db, encryptionKey));
  if (!verdict.ok) {
    out.stderr(verdict.error);
    return 1;
  }
  if (verdict.warning) out.stderr(`warning: ${verdict.warning}`);
  out.stdout(verdict.note);
  return 0;
}
