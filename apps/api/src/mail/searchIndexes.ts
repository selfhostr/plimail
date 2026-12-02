// Search indexes too slow to build inside the startup migrations (one transaction, a SHARE lock on
// `messages` while it builds, before the server listens). They are built after the start, outside any
// transaction, with CREATE INDEX CONCURRENTLY: reads and writes to `messages` go on, the server is healthy
// before they exist, and search is correct but slower until then.
//
// - `idx_messages_body_simple`: the body arm of a free word that is an English stop word ("about", "with",
//   "the"...) uses the `simple` configuration (mail/search.ts, `bodyMatch`), which no index of the old schema
//   covered: every such search computed to_tsvector on every body of the user (3 to 10 s on 200 000
//   messages). GIN, about 60 MB per 250 000 messages of 60 to 180 words; 24 s to build on the lab.
//
// Then `ANALYZE messages`: the planner has no statistics on a new expression index until the next
// autoanalyze (after about 10 % of the rows changed, days on a mailbox at rest) and misjudges how many rows
// it matches. Skipped when the index was already there.
//
// One process at a time (session advisory lock). An index left INVALID by a stopped build is dropped and
// built again at the next start. A role that does not own `messages` cannot build it: a warning gives the
// statement to run as the owner, search stays correct.
import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';
import { FTS_BODY_CHAR_CAP } from './search.ts';

/** Distinct from the migrations' lock (migrations.ts) and the base schema's (baseline.ts). */
const LOCK_KEY = 7_361_204_920;

export const BODY_SIMPLE_INDEX = 'idx_messages_body_simple';

/** The indexed expression: exactly the `simple` arm of `bodyMatch` in mail/search.ts, or the planner ignores it. */
export const BODY_SIMPLE_DDL = `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${BODY_SIMPLE_INDEX} ON messages
  USING gin (to_tsvector('simple', left(coalesce(body_text, ''), ${FTS_BODY_CHAR_CAP})))`;

export type SearchIndexResult = 'built' | 'present' | 'locked' | 'not-owner';

/**
 * Builds the missing search indexes, then analyzes `messages`. Resolves with what it did; rejects on a
 * database error (the caller logs it; the next start tries again).
 */
export async function buildSearchIndexes(db: Database): Promise<SearchIndexResult> {
  return db.connection().execute(async (conn) => {
    const owner = await sql<{ ok: boolean }>`
      SELECT pg_has_role(current_user, c.relowner, 'USAGE') AS ok
      FROM pg_class c WHERE c.oid = 'messages'::regclass`.execute(conn);
    if (!owner.rows[0]?.ok) return 'not-owner';
    const lock = await sql<{ ok: boolean }>`SELECT pg_try_advisory_lock(${LOCK_KEY}) AS ok`.execute(conn);
    if (!lock.rows[0]?.ok) return 'locked';
    try {
      const state = await sql<{ valid: boolean }>`
        SELECT i.indisvalid AS valid FROM pg_index i WHERE i.indexrelid = to_regclass(${BODY_SIMPLE_INDEX})`.execute(
        conn,
      );
      const existing = state.rows[0];
      if (existing?.valid) return 'present';
      if (existing) await sql.raw(`DROP INDEX CONCURRENTLY IF EXISTS ${BODY_SIMPLE_INDEX}`).execute(conn);
      await sql.raw(BODY_SIMPLE_DDL).execute(conn);
      await sql`ANALYZE messages`.execute(conn);
      return 'built';
    } finally {
      await sql`SELECT pg_advisory_unlock(${LOCK_KEY})`.execute(conn);
    }
  });
}

/** Starts `buildSearchIndexes` in the background and logs the outcome; never throws. */
export function startSearchIndexBuild(db: Database, log: Logger): Promise<void> {
  const started = Date.now();
  return buildSearchIndexes(db).then(
    (result) => {
      if (result === 'built') log.info({ ms: Date.now() - started }, 'search indexes built');
      else if (result === 'not-owner')
        log.warn(
          { statement: BODY_SIMPLE_DDL.replace(/\s+/g, ' '), after: 'ANALYZE messages' },
          'search indexes not built: the database role does not own messages; run the statement as its owner',
        );
    },
    (err) => log.warn({ err }, 'search indexes not built, search is slower until the next start'),
  );
}
