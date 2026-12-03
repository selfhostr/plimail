// Sequences behind their columns. A data copy that does not carry the sequence values (pg_restore
// --data-only of selected tables, COPY, INSERT ... SELECT from another database) leaves a sequence below
// the rows it numbers: the next INSERT on an owned id fails on the primary key, and for the free-standing
// `folder_status_revision` every new STATUS sample looks older than the stored one and is dropped (the
// frozen counts of maildev, #49). `--check-config=schema` refuses such a database, and
// `scripts/resync-sequences.sql` fixes it (docs/GATES.md, G4).
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

/**
 * Sequences no column owns or defaults to, with the columns their values are stored in. Keep in step with
 * the same list in `scripts/resync-sequences.sql`.
 */
export const FREE_SEQUENCES: Readonly<Record<string, readonly { table: string; column: string }[]>> = {
  folder_status_revision: [
    { table: 'folders', column: 'server_count_revision' },
    { table: 'folders', column: 'status_attempt_revision' },
  ],
};

export type SequenceUse = { sequence: string; table: string; column: string };

export type SequenceLag = {
  sequence: string;
  /** The value the next `nextval` returns. */
  next: string;
  /** The largest value stored in the columns it numbers, and where. */
  max: string;
  at: string;
};

/**
 * Every (sequence, column) pair of `public`: owned columns (serial, identity, OWNED BY), integer columns
 * whose default calls `nextval` on it, and `FREE_SEQUENCES` when their table and column exist. Reads only.
 */
export async function sequenceUses(db: Database): Promise<SequenceUse[]> {
  const { rows } = await sql<SequenceUse>`
    SELECT DISTINCT s.relname AS sequence, t.relname AS "table", a.attname AS "column"
    FROM pg_depend d
    JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
    JOIN pg_namespace sn ON sn.oid = s.relnamespace AND sn.nspname = 'public'
    JOIN pg_class t ON t.oid = d.refobjid
    JOIN pg_namespace tn ON tn.oid = t.relnamespace AND tn.nspname = 'public'
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
    WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass
      AND d.deptype IN ('a', 'i') AND d.refobjsubid > 0
      AND a.atttypid IN ('int2'::regtype, 'int4'::regtype, 'int8'::regtype, 'numeric'::regtype)
    UNION
    SELECT DISTINCT s.relname, t.relname, a.attname
    FROM pg_attrdef ad
    JOIN pg_depend d ON d.classid = 'pg_attrdef'::regclass AND d.objid = ad.oid
      AND d.refclassid = 'pg_class'::regclass
    JOIN pg_class s ON s.oid = d.refobjid AND s.relkind = 'S'
    JOIN pg_namespace sn ON sn.oid = s.relnamespace AND sn.nspname = 'public'
    JOIN pg_class t ON t.oid = ad.adrelid
    JOIN pg_namespace tn ON tn.oid = t.relnamespace AND tn.nspname = 'public'
    JOIN pg_attribute a ON a.attrelid = ad.adrelid AND a.attnum = ad.adnum
    WHERE a.atttypid IN ('int2'::regtype, 'int4'::regtype, 'int8'::regtype, 'numeric'::regtype)
    ORDER BY 1, 2, 3`.execute(db);
  const uses = [...rows];
  for (const [sequence, targets] of Object.entries(FREE_SEQUENCES)) {
    for (const { table, column } of targets) {
      const { rows: found } = await sql<{ ok: boolean }>`
        SELECT to_regclass(${`public.${quoteIdent(sequence)}`}) IS NOT NULL AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}
        ) AS ok`.execute(db);
      const known = uses.some((u) => u.sequence === sequence && u.table === table && u.column === column);
      if (found[0]?.ok && !known) uses.push({ sequence, table, column });
    }
  }
  return uses;
}

/** Sequences whose next value is not above every value already stored in their columns. Reads only. */
export async function sequencesBehind(db: Database): Promise<SequenceLag[]> {
  const uses = await sequenceUses(db);
  const behind: SequenceLag[] = [];
  for (const sequence of [...new Set(uses.map((u) => u.sequence))]) {
    const { rows } = await sql<{ next: string; up: boolean }>`
      SELECT (CASE WHEN s.is_called THEN s.last_value + p.seqincrement ELSE s.last_value END)::text AS next,
             p.seqincrement > 0 AS up
      FROM ${sql.table(sequence)} s, pg_sequence p
      WHERE p.seqrelid = to_regclass(${`public.${quoteIdent(sequence)}`})`.execute(db);
    const state = rows[0];
    if (!state?.up) continue; // a descending sequence is not something this backend uses
    let worst: { max: string; at: string } | null = null;
    for (const u of uses.filter((x) => x.sequence === sequence)) {
      const { rows: m } = await sql<{ max: string | null }>`
        SELECT max(${sql.ref(u.column)})::text AS max FROM ${sql.table(u.table)}`.execute(db);
      const max = m[0]?.max ?? null;
      if (max !== null && (worst === null || BigInt(max) > BigInt(worst.max))) {
        worst = { max, at: `${u.table}.${u.column}` };
      }
    }
    if (worst && BigInt(worst.max) >= BigInt(state.next))
      behind.push({ sequence, next: state.next, ...worst });
  }
  return behind;
}

/** The refusal `--check-config=schema` prints, or null when every sequence is ahead of its columns. */
export function sequenceLagError(behind: SequenceLag[]): string | null {
  if (behind.length === 0) return null;
  const list = behind.map((b) => `${b.sequence} (next ${b.next}, ${b.at} has ${b.max})`).join(', ');
  return (
    `${behind.length} sequence(s) behind the rows they number: ${list}. The data was copied without the ` +
    'sequence values (a data-only restore?): inserts would collide and new folder counts would be dropped. ' +
    'Nothing was written. Run apps/api/scripts/resync-sequences.sql with psql on this database, then check again.'
  );
}

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}
