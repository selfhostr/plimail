// Locks taken by the startup migrations (applyMigrations). They run before the server listens, on tables the
// old backend and the mail engine write to: a statement that waits for a lock there blocks the start and, being
// queued, every writer behind it. Two rules:
// - skip what is already there without taking a lock: a trigger whose definition is identical, an index that
//   exists, a column that exists (`statementNeeded`);
// - bound every remaining wait (`lock_timeout`, set by applyMigrations) and say who holds the lock
//   (`lockHolders`, `MigrationLockTimeoutError`).
// A new migration that adds a trigger, an index or a column to an existing table needs nothing more: write it as a
// plain `CREATE OR REPLACE TRIGGER`, `CREATE [UNIQUE] INDEX IF NOT EXISTS` or `ALTER TABLE ... ADD COLUMN IF NOT
// EXISTS` statement (one column each, not inside a DO block) and the runner skips it once it is in place.
import { createHash } from 'node:crypto';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

const TRIGGER = /^\s*CREATE\s+OR\s+REPLACE\s+TRIGGER\s+(\w+)\s[\s\S]*?\bON\s+([\w.]+)\s/;
const INDEX = /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+(\w+)\s+ON\s+([\w.]+)/;
/** One column alone: a comma may start a second action, and such a statement always runs. */
const COLUMN = /^\s*ALTER\s+TABLE\s+([\w.]+)\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+(\w+)\s[^,;]*$/;

/**
 * A trigger definition in a comparable form: CREATE OR REPLACE written as pg_get_triggerdef writes it, the
 * `public.` schema qualifier dropped (pg_get_triggerdef always qualifies the table, our statements write
 * `public.` before the function), whitespace collapsed, events in the order pg_get_triggerdef lists them
 * (INSERT, DELETE, UPDATE, TRUNCATE; not for `UPDATE OF`). String literals (trigger arguments) are kept as
 * they are, and no other qualifier is touched (`OLD.x` and `NEW.x` in a WHEN, another schema). Two definitions
 * that differ in anything else compare different, and the statement then runs: a false "different" only
 * costs the lock it always took, a false "identical" would keep a changed trigger, so the rules stay narrow.
 */
export function normalizeTriggerDef(def: string): string {
  // Odd indexes are the single-quoted literals ('' inside one is an escaped quote).
  const parts = def.split(/('(?:[^']|'')*')/);
  return parts
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(/(?<![\w$".])(?:public|"public")\.(?=["A-Za-z_])/g, '').replace(/\s+/g, ' '),
    )
    .join('')
    .trim()
    .replace(/^CREATE OR REPLACE TRIGGER\b/, 'CREATE TRIGGER')
    .replace(EVENTS, (_, timing: string, list: string) => {
      const events = list.split(' OR ').sort((a, b) => EVENT_ORDER.indexOf(a) - EVENT_ORDER.indexOf(b));
      return ` ${timing} ${events.join(' OR ')} ON `;
    });
}

const EVENT_ORDER = ['INSERT', 'DELETE', 'UPDATE', 'TRUNCATE'];
const EVENTS =
  / (BEFORE|AFTER|INSTEAD OF) ((?:INSERT|DELETE|UPDATE|TRUNCATE)(?: OR (?:INSERT|DELETE|UPDATE|TRUNCATE))*) ON /;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * The comment `recordStatement` puts on a trigger it created: the hash of the statement (normalized) and the
 * hash of what Postgres stored for it (pg_get_triggerdef). Postgres rewrites a WHEN clause (a ROW() IS
 * DISTINCT FROM becomes a chain of ORs with casts), so the stored text alone cannot be compared with the
 * statement; the second hash catches a trigger replaced by hand since (CREATE OR REPLACE keeps the comment).
 */
const fingerprint = (statement: string, storedDef: string) =>
  `plimail:${sha256(normalizeTriggerDef(statement))}:${sha256(storedDef)}`;

type FoundTrigger = { def: string; enabled: string; comment: string | null };

async function findTrigger(db: Database, name: string, table: string): Promise<FoundTrigger | undefined> {
  const { rows } = await sql<FoundTrigger>`
    SELECT pg_get_triggerdef(t.oid) AS def, t.tgenabled AS enabled,
      obj_description(t.oid, 'pg_trigger') AS comment
    FROM pg_trigger t
    WHERE t.tgname = ${name} AND t.tgrelid = to_regclass(${table}) AND NOT t.tgisinternal`.execute(db);
  return rows[0];
}

/**
 * False when running `statement` would change nothing, read from the catalogs without a lock on the table:
 * - `CREATE OR REPLACE TRIGGER`: a trigger of that name on that table, enabled, and either carrying the
 *   fingerprint of this very statement and of its current definition (`recordStatement`), or, without a
 *   fingerprint, with the same definition (pg_get_triggerdef, `normalizeTriggerDef`). Without this check it
 *   takes SHARE ROW EXCLUSIVE on the table at every start.
 * - `CREATE [UNIQUE] INDEX IF NOT EXISTS`: a relation of that name exists. Postgres checks that only after it
 *   has taken SHARE on the table.
 * - `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` of one column: the table has it. Postgres checks that only after it
 *   has taken ACCESS EXCLUSIVE, for which it waits even behind a reader idle in its transaction.
 * Every other statement is needed (CREATE TABLE IF NOT EXISTS skips before it locks anything).
 */
export async function statementNeeded(db: Database, statement: string): Promise<boolean> {
  const trigger = TRIGGER.exec(statement);
  if (trigger) {
    const found = await findTrigger(db, trigger[1] as string, trigger[2] as string);
    if (found?.enabled !== 'O') return true;
    if (found.comment?.startsWith('plimail:')) return found.comment !== fingerprint(statement, found.def);
    return normalizeTriggerDef(found.def) !== normalizeTriggerDef(statement);
  }
  const index = INDEX.exec(statement);
  if (index) {
    const { rows } = await sql<{ r: string | null }>`SELECT to_regclass(${index[1]})::text AS r`.execute(db);
    return !rows[0]?.r;
  }
  const column = COLUMN.exec(statement);
  if (column) {
    const { rows } = await sql`
      SELECT 1 FROM pg_attribute
      WHERE attrelid = to_regclass(${column[1]}) AND attname = lower(${column[2]}) AND NOT attisdropped`.execute(
      db,
    );
    return rows.length === 0;
  }
  return true;
}

/**
 * After `statement` ran: a trigger gets its fingerprint as comment, for `statementNeeded` at the next start.
 * COMMENT ON TRIGGER takes SHARE UPDATE EXCLUSIVE on the table, which writers do not conflict with, and the
 * transaction already holds SHARE ROW EXCLUSIVE from the CREATE TRIGGER: no new wait.
 */
export async function recordStatement(db: Database, statement: string): Promise<void> {
  const trigger = TRIGGER.exec(statement);
  if (!trigger) return;
  const name = trigger[1] as string;
  const table = trigger[2] as string;
  const found = await findTrigger(db, name, table);
  if (!found) return;
  const text = fingerprint(statement, found.def);
  // name and table are plain identifiers (TRIGGER), the text is hex: nothing to quote.
  await sql.raw(`COMMENT ON TRIGGER ${name} ON ${table} IS '${text}'`).execute(db);
}

/** The table a statement locks first, when it can be read from it (for the error message). */
export function lockedTable(statement: string): string | undefined {
  return (
    /\bLOCK\s+TABLE\s+([\w.]+)/i.exec(statement)?.[1] ??
    TRIGGER.exec(statement)?.[2] ??
    INDEX.exec(statement)?.[2] ??
    /\b(?:INSERT\s+INTO|ALTER\s+TABLE|UPDATE)\s+([\w.]+)/i.exec(statement)?.[1]
  );
}

export type LockHolder = {
  pid: number;
  state: string | null;
  application: string;
  user: string | null;
  /** Seconds since its transaction began. */
  xactAgeS: number | null;
};

/**
 * The sessions that hold a lock on `table` (or, when the table is not known, the ones idle in a transaction),
 * oldest transaction first. Read on another connection, after the wait gave up. No query text: it may carry
 * user data.
 */
export async function lockHolders(db: Database, table: string | undefined): Promise<LockHolder[]> {
  const { rows } = table
    ? await sql<LockHolder>`
      SELECT DISTINCT a.pid, a.state, a.application_name AS application, a.usename AS "user",
        extract(epoch FROM now() - a.xact_start)::int AS "xactAgeS"
      FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.granted AND l.locktype = 'relation' AND l.relation = to_regclass(${table})
        AND a.pid <> pg_backend_pid()
      ORDER BY "xactAgeS" DESC NULLS LAST LIMIT 5`.execute(db)
    : await sql<LockHolder>`
      SELECT a.pid, a.state, a.application_name AS application, a.usename AS "user",
        extract(epoch FROM now() - a.xact_start)::int AS "xactAgeS"
      FROM pg_stat_activity a
      WHERE a.state LIKE 'idle in transaction%' AND a.pid <> pg_backend_pid()
      ORDER BY "xactAgeS" DESC NULLS LAST LIMIT 5`.execute(db);
  return rows;
}

const describeHolder = (h: LockHolder) =>
  `pid ${h.pid} (${h.state ?? 'unknown state'}${h.xactAgeS === null ? '' : ` for ${h.xactAgeS} s`}` +
  `${h.application ? `, application "${h.application}"` : ''}${h.user ? `, user ${h.user}` : ''})`;

/** The text of a lock wait that gave up, with what to do about it. */
export function lockTimeoutMessage(p: {
  migration: string;
  table: string | undefined;
  lockTimeoutMs: number;
  attempts: number;
  holders: LockHolder[];
}): string {
  const on = p.table ? `a lock on ${p.table}` : 'a lock';
  const times = p.attempts === 1 ? 'once' : `${p.attempts} times`;
  const who =
    p.holders.length > 0
      ? `held by ${p.holders.map(describeHolder).join(', ')}. Check which one is stuck (a reader idle in its transaction holds a lock too), end that ` +
        `transaction or terminate it (SELECT pg_terminate_backend(${p.holders[0]?.pid})), then start plimail again`
      : 'no session holds it any more: start plimail again';
  return (
    `migration ${p.migration} waited more than ${p.lockTimeoutMs / 1000} s for ${on}, ${times}; ${who}. ` +
    'Nothing was changed (the migrations run in one transaction).'
  );
}

export class MigrationLockTimeoutError extends Error {
  readonly migration: string;
  readonly table: string | undefined;
  readonly holders: LockHolder[];
  constructor(message: string, migration: string, table: string | undefined, holders: LockHolder[]) {
    super(message);
    this.name = 'MigrationLockTimeoutError';
    this.migration = migration;
    this.table = table;
    this.holders = holders;
  }
}

/** SQLSTATE 55P03 lock_not_available: the lock_timeout fired. */
export const isLockTimeout = (err: unknown): boolean => (err as { code?: unknown })?.code === '55P03';
