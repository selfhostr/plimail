// Additive tables of the mail engine. Same rules as the migrations of apps/api: every statement is
// idempotent and runs at each start (apps/api wraps them in one transaction under a lock), so a crash
// halfway is redone by the next start, and the old backend still runs on the database (it ignores the extra table).
import { createHash } from 'node:crypto';
import { type ColumnType, type Generated, type RawBuilder, sql } from 'kysely';
import type { Database } from './db.ts';

export type Migration = { name: string; statements: string[] };

/**
 * `pending_flag_pushes`: a flag change the user made that the IMAP server has not confirmed yet, so it
 * survives a restart. One row per change: either one message (`uid` set: one flag in `add_flags` or
 * `remove_flags`) or a whole folder up to `uid_ceiling` (mark all read). Deleted once the server took it,
 * or when it is given up. Read it through `db.withTables<{ pending_flag_pushes: PendingFlagPushesTable }>()`.
 */
export type PendingFlagPushesTable = {
  id: Generated<string>;
  account_id: string;
  folder: string;
  uid: ColumnType<string | null, number | null, number | null>;
  uid_validity: ColumnType<string | null, number | null, number | null>;
  message_id: string | null;
  add_flags: ColumnType<string[], string[], string[]>;
  remove_flags: ColumnType<string[], string[], string[]>;
  uid_ceiling: ColumnType<string | null, number | null, number | null>;
  attempts: ColumnType<number, number | undefined, number>;
  created_at: ColumnType<Date, Date | undefined, Date>;
};

/**
 * `folder_sync_exclusions`: the folders of an account the user chose not to sync
 * (`PUT /api/accounts/:id/synced-folders`). No row means the folder is synced, so a folder that appears later
 * is synced, INBOX is never listed, and the old backend, which ignores the table, syncs everything after a
 * rollback. Keyed by path, not by folder row, so the choice outlives a folder row the sync drops and makes
 * again. Read it through `db.withTables<{ folder_sync_exclusions: FolderSyncExclusionsTable }>()`.
 */
export type FolderSyncExclusionsTable = {
  account_id: string;
  path: string;
  created_at: ColumnType<Date, Date | undefined, Date>;
};

/**
 * Automatic junk filtering (packages/imap/src/antispam). `spam_settings`: one row per user who changed the
 * defaults (no row: off, threshold 0.95). `spam_tokens`: the learned model, per user and token, in how many
 * spam and ham examples the token appeared. `spam_training`: one row per example, keyed by the message's
 * Message-ID (or its row id), with the tokens it added, so a later mark the other way takes them back exactly.
 * `spam_log`: what the filter did with new mail (moved to Junk, or why not), kept 90 days, and when a move was
 * undone by a "not spam" mark. Nothing here ever deletes mail. Read them through `db.withTables<SpamTables>()`.
 */
export type SpamSettingsTable = {
  user_id: string;
  enabled: ColumnType<boolean, boolean | undefined, boolean>;
  threshold: ColumnType<number, number | undefined, number>;
  updated_at: ColumnType<Date, Date | undefined, Date>;
};

export type SpamTokensTable = {
  user_id: string;
  token: string;
  spam: ColumnType<number, number | undefined, number>;
  ham: ColumnType<number, number | undefined, number>;
};

export type SpamTrainingTable = {
  user_id: string;
  key: string;
  label: 'spam' | 'ham';
  source: 'mark' | 'folder';
  tokens: ColumnType<string[], string[], string[]>;
  from_email: string | null;
  created_at: ColumnType<Date, Date | undefined, Date>;
  updated_at: ColumnType<Date, Date | undefined, Date>;
};

export type SpamLogTable = {
  id: Generated<string>;
  user_id: string;
  account_id: string;
  message_row_id: string | null;
  message_id: string | null;
  from_email: string | null;
  subject: string | null;
  score: number;
  outcome: 'moved' | 'move_failed' | 'read_only';
  folder: string | null;
  created_at: ColumnType<Date, Date | undefined, Date>;
  overturned_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
};

export type SpamTables = {
  spam_settings: SpamSettingsTable;
  spam_tokens: SpamTokensTable;
  spam_training: SpamTrainingTable;
  spam_log: SpamLogTable;
};

export const CORE_MIGRATIONS: Migration[] = [
  {
    // 0003 and 0004 are taken by apps/api (#110), 0005 too (#153).
    name: '0006_pending_flag_pushes',
    statements: [
      `CREATE TABLE IF NOT EXISTS pending_flag_pushes (
        id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        account_id    UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        folder        TEXT NOT NULL,
        uid           BIGINT,
        uid_validity  BIGINT,
        message_id    TEXT,
        add_flags     TEXT[] NOT NULL DEFAULT '{}',
        remove_flags  TEXT[] NOT NULL DEFAULT '{}',
        uid_ceiling   BIGINT,
        attempts      INTEGER NOT NULL DEFAULT 0,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT pending_flag_pushes_one_target CHECK ((uid IS NULL) <> (uid_ceiling IS NULL))
      )`,
      'CREATE INDEX IF NOT EXISTS pending_flag_pushes_account_idx ON pending_flag_pushes (account_id)',
    ],
  },
  {
    // 0008 is taken (#196 address books); 0007 was held for the search functions, now 0015.
    name: '0009_folder_sync_exclusions',
    statements: [
      `CREATE TABLE IF NOT EXISTS folder_sync_exclusions (
        account_id  UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        path        VARCHAR(500) NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, path)
      )`,
    ],
  },
  {
    // Mail search (packages/imap/src/search). Functions only: the indexes on them are SEARCH_INDEXES,
    // built CONCURRENTLY outside any transaction. The functions are IMMUTABLE so an index can use them;
    // changing what one returns makes every index built on it wrong until it is rebuilt (REINDEX).
    // Calls are schema-qualified because index builds and autovacuum run with a restricted search_path.
    // Numbered after every migration of main and of the open pull requests when it landed (it was 0007
    // on the branch of #204).
    name: '0015_search_functions',
    statements: [
      // In public, not in the first schema of the search_path, which may be another one. Tolerant: a role
      // that may not create an extension (not the owner of the database, or no CREATE on public in
      // PostgreSQL 15+) or a server that does not ship it must not stop the start. Search then works
      // without it (accents not ignored without unaccent, no index without pg_trgm), and the start logs the
      // statements an administrator runs (`searchSetupGaps`). An extension already installed in
      // another schema (`extensions` on some managed Postgres) stays there: IF NOT EXISTS leaves it.
      `DO $do$
      BEGIN
        BEGIN
          CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'plimail: extension unaccent not created: %', SQLERRM;
        END;
        BEGIN
          CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'plimail: extension pg_trgm not created: %', SQLERRM;
        END;
      END $do$`,
      // Lower case, accents off: "Élève" and "eleve" fold to the same text. unaccent is called in the
      // schema it is in. Without it, lower case only: an index built on that variant is rebuilt once
      // unaccent is there (buildConcurrentIndexes stamps it).
      `DO $do$
      DECLARE s text := (SELECT quote_ident(n.nspname) FROM pg_extension e
        JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'unaccent');
      BEGIN
        IF s IS NULL THEN
          CREATE OR REPLACE FUNCTION public.plimail_fold(t text) RETURNS text
            LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
            AS $b$ SELECT lower(t) $b$;
        ELSE
          EXECUTE format($f$CREATE OR REPLACE FUNCTION public.plimail_fold(t text) RETURNS text
            LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
            AS $b$ SELECT lower(%1$s.unaccent(%2$L::regdictionary, t)) $b$ $f$, s, s || '.unaccent');
        END IF;
      END $do$`,
      // What a free-text word is looked for in, folded, one field per line. The body is cut at 50 000
      // characters: every update of a row (a flag change too, `is_read` being indexed) re-extracts its
      // trigrams, which cost about 0.8 ms more per 2 KB body in the lab; uncapped, one huge body would make
      // each of its flag changes slow. A high COST tells the planner that computing it for a row is
      // expensive: a common word walks the newest rows and stops at the page, a rarer one goes through the
      // trigram index rather than computing it for half the mailbox. plpgsql, not sql: the planner inlines
      // a sql function and ignores its COST, and then an address in 0.1 % of the mail, estimated at 1 % by
      // an unlucky ANALYZE, walked 50 000 rows (1.4 s instead of 45 ms on 100 000 messages).
      `CREATE OR REPLACE FUNCTION public.plimail_search_text(subject text, from_name text, from_email text,
          snippet text, body text) RETURNS text
        LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE COST 5000
        AS $$ BEGIN RETURN public.plimail_fold(coalesce(subject, '') || E'\\n' || coalesce(from_name, '')
          || E'\\n' || coalesce(from_email, '') || E'\\n' || coalesce(snippet, '') || E'\\n'
          || left(coalesce(body, ''), 50000)); END $$`,
      // To and Cc, folded, one name or address per line. Rows hold arrays of {name, email}; anything else
      // counts as no recipient rather than failing the query.
      `CREATE OR REPLACE FUNCTION public.plimail_search_recipients(to_addresses jsonb, cc_addresses jsonb)
          RETURNS text
        LANGUAGE sql IMMUTABLE PARALLEL SAFE
        AS $$ SELECT public.plimail_fold(coalesce(string_agg(coalesce(e->>'name', '') || E'\\n'
            || coalesce(e->>'email', ''), E'\\n'), ''))
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(to_addresses) = 'array' THEN to_addresses ELSE '[]'::jsonb END
            || CASE WHEN jsonb_typeof(cc_addresses) = 'array' THEN cc_addresses ELSE '[]'::jsonb END) e $$`,
    ],
  },
  {
    // Automatic junk filtering (see SpamTables). New tables only, each dropped with its user or account; the
    // old backend ignores them after a rollback. Numbered after the last migration of main when it landed.
    name: '0065_antispam',
    statements: [
      `CREATE TABLE IF NOT EXISTS spam_settings (
        user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        enabled     BOOLEAN NOT NULL DEFAULT false,
        threshold   REAL NOT NULL DEFAULT 0.95 CHECK (threshold >= 0.7 AND threshold <= 0.99),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE TABLE IF NOT EXISTS spam_tokens (
        user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token    TEXT NOT NULL,
        spam     INTEGER NOT NULL DEFAULT 0 CHECK (spam >= 0),
        ham      INTEGER NOT NULL DEFAULT 0 CHECK (ham >= 0),
        PRIMARY KEY (user_id, token)
      )`,
      `CREATE TABLE IF NOT EXISTS spam_training (
        user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key         TEXT NOT NULL,
        label       TEXT NOT NULL CHECK (label IN ('spam', 'ham')),
        source      TEXT NOT NULL CHECK (source IN ('mark', 'folder')),
        tokens      TEXT[] NOT NULL,
        from_email  TEXT,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, key)
      )`,
      'CREATE INDEX IF NOT EXISTS spam_training_sender_idx ON spam_training (user_id, from_email)',
      `CREATE TABLE IF NOT EXISTS spam_log (
        id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        account_id      UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        message_row_id  UUID,
        message_id      TEXT,
        from_email      TEXT,
        subject         TEXT,
        score           REAL NOT NULL,
        outcome         TEXT NOT NULL CHECK (outcome IN ('moved', 'move_failed', 'read_only')),
        folder          TEXT,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        overturned_at   TIMESTAMPTZ
      )`,
      'CREATE INDEX IF NOT EXISTS spam_log_user_idx ON spam_log (user_id, created_at DESC)',
      'CREATE INDEX IF NOT EXISTS spam_log_message_idx ON spam_log (account_id, message_id)',
      'CREATE INDEX IF NOT EXISTS spam_log_row_idx ON spam_log (message_row_id)',
    ],
  },
];

/** An index built with CREATE INDEX CONCURRENTLY: never inside a transaction, never blocking writes. */
export type ConcurrentIndex = {
  name: string;
  table: string;
  definition: string;
  /** An extension the definition needs (an opclass): without it the index is skipped. */
  extension?: string;
  /** Built on public.plimail_fold: rebuilt when the fold changes (unaccent installed later). */
  folded?: boolean;
};

/**
 * Indexes of the mail search. Building them reads the whole `messages` table (about a minute per
 * 100 000 messages with bodies), so they are not in CORE_MIGRATIONS, which run in one transaction at
 * startup: `buildConcurrentIndexes` builds them in the background. Search is correct without them, only slow.
 */
export const SEARCH_INDEXES: ConcurrentIndex[] = [
  {
    // free text, from:, subject: (LIKE '%word%' on the folded text)
    name: 'idx_messages_search_trgm',
    table: 'messages',
    // gin_trgm_ops unqualified: buildConcurrentIndexes finds it in the schema pg_trgm is installed in
    definition: `USING gin (public.plimail_search_text(subject, from_name, from_email, snippet, body_text)
      gin_trgm_ops)`,
    extension: 'pg_trgm',
    folded: true,
  },
  {
    // the search order, so a common word reads the newest rows first and stops at the page size
    name: 'idx_messages_search_order',
    table: 'messages',
    definition: '(date DESC NULLS LAST, id) WHERE is_deleted = false',
  },
  {
    // subject: (about a tenth of idx_messages_search_trgm)
    name: 'idx_messages_search_subject',
    table: 'messages',
    definition: 'USING gin (public.plimail_fold(subject) gin_trgm_ops)',
    extension: 'pg_trgm',
    folded: true,
  },
  {
    // from: on the name and the address, one text on two lines
    name: 'idx_messages_search_from',
    table: 'messages',
    definition: `USING gin (public.plimail_fold(coalesce(from_name, '') || E'\\n' || coalesce(from_email, ''))
      gin_trgm_ops)`,
    extension: 'pg_trgm',
    folded: true,
  },
];

/** The extensions the search uses, as the migration creates them. */
export const SEARCH_EXTENSIONS = ['unaccent', 'pg_trgm'] as const;

/** The tables among `tables` that the current role does not own (it may not build indexes on them). */
async function tablesNotOwned(db: Database, tables: string[]): Promise<string[]> {
  const { rows } = await sql<{ table: string; ok: boolean }>`
    SELECT t AS table, pg_has_role(current_user, c.relowner, 'USAGE') AS ok
    FROM unnest(${tables}::text[]) t JOIN pg_class c ON c.relname = t AND c.relnamespace = 'public'::regnamespace
    WHERE c.relkind = 'r'`.execute(db);
  return rows.filter((r) => !r.ok).map((r) => r.table);
}

/**
 * What keeps the search from being complete on this database, with the statements that fix it:
 * extensions the migration could not create (to run in the Plimail database by a role allowed to, then
 * restart), and search indexes missing on a table the role does not own (only the owner may build them;
 * to run as the owner). An index the owner already built is not asked for again. Empty lists when
 * nothing is missing.
 */
export async function searchSetupGaps(
  db: Database,
  indexes: ConcurrentIndex[] = SEARCH_INDEXES,
): Promise<{ extensions: string[]; notOwned: string[]; statements: string[] }> {
  const { rows: installed } = await sql<{ extname: string }>`
    SELECT extname FROM pg_extension WHERE extname = ANY(${[...SEARCH_EXTENSIONS]}::text[])`.execute(db);
  const have = new Set(installed.map((r) => r.extname));
  const extensions = SEARCH_EXTENSIONS.filter((e) => !have.has(e));
  const { rows: valid } = await sql<{ name: string }>`
    SELECT c.relname AS name FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
    WHERE c.relnamespace = 'public'::regnamespace AND i.indisvalid
      AND c.relname = ANY(${indexes.map((ix) => ix.name)}::text[])`.execute(db);
  const built = new Set(valid.map((r) => r.name));
  const statements = extensions.map((e) => `CREATE EXTENSION IF NOT EXISTS ${e} WITH SCHEMA public;`);
  const notOwned: string[] = [];
  for (const t of await tablesNotOwned(db, [...new Set(indexes.map((ix) => ix.table))])) {
    const missing = indexes.filter(
      (i) => i.table === t && !built.has(i.name) && (!i.extension || have.has(i.extension)),
    );
    if (missing.length === 0) continue;
    notOwned.push(t);
    for (const ix of missing) {
      statements.push(
        `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${ix.name} ON public.${t} ${ix.definition.replace(/\s+/g, ' ')};`,
      );
    }
    statements.push(`ANALYZE public.${t};`);
  }
  return { extensions, notOwned, statements };
}

// One builder at a time across processes: a second one could otherwise drop, as "invalid", an index the
// first is still building.
const INDEX_LOCK_KEY = 7_361_204_920;

/** The timeouts that would kill a long build, lifted on the builder's connection (those missing are skipped). */
const LIFTED_TIMEOUTS = ['statement_timeout', 'lock_timeout', 'transaction_timeout'] as const;

/** How often a stop cancels the builder's long statement again, and how many times at most. */
const CANCEL_EVERY_MS = 1000;
const CANCEL_TRIES = 30;

/**
 * What an index of the list is built from, in its stamp: a release that changes its table or its
 * definition rebuilds it, and never installs a `_new` built from the old one. A run of white space
 * counts as one space, so reflowing a definition rebuilds nothing.
 */
export function definitionHash(ix: ConcurrentIndex): string {
  const text = `${ix.table} ${ix.definition.replace(/\s+/g, ' ').trim()}`;
  return createHash('sha256').update(text).digest('hex').slice(0, 8);
}

/**
 * The definition hash of each search index when releases stamped without it (#358 to #407; the list has
 * not changed since). A stamp without the hash is trusted only while the definition still hashes to this:
 * it is then rewritten with the hash, without a rebuild. Frozen: never update these values.
 */
const LEGACY_DEFINITIONS: Readonly<Record<string, string>> = {
  idx_messages_search_trgm: '0c3050ff',
  idx_messages_search_order: '5000c102',
  idx_messages_search_subject: '4c5796be',
  idx_messages_search_from: 'ae3ea71a',
};

/** Runs each statement even when one before failed; returns the first error, or undefined. */
export async function cleanup(conn: Database, steps: RawBuilder<unknown>[]): Promise<unknown> {
  let first: unknown;
  for (const step of steps) {
    try {
      await step.execute(conn);
    } catch (err) {
      first ??= err;
    }
  }
  return first;
}

/** A build stopped by its signal (the app is stopping); `built` lists the indexes finished before. */
export class IndexBuildStopped extends Error {
  override name = 'IndexBuildStopped';
  readonly built: string[];
  constructor(built: string[], options?: ErrorOptions) {
    super('search index build stopped', options);
    this.built = built;
  }
}

/**
 * Builds the missing indexes, one at a time, CONCURRENTLY. A build that died halfway leaves an INVALID
 * index that IF NOT EXISTS would keep forever: it is dropped and built again. So is one built under
 * another major version of PostgreSQL, whose unaccent rules and lower() may differ: the folded text it
 * holds would no longer match what a search folds, and words would go missing without an error. Same for
 * a `folded` index built before unaccent was installed. Such a valid index is rebuilt under a temporary
 * name and then renamed, so search is never left without it. Each index carries what it was built on as its
 * comment, its definition's hash included (`definitionHash`): a release that changes the definition rebuilds
 * it. A stamp from before the hash (`plimail: PostgreSQL 16`) counts for a search index whose definition is
 * still the one those releases built (`LEGACY_DEFINITIONS`), so an upgrade does not rebuild every index at
 * once: it is rewritten with the hash. It never counts for a `_new`, which is dropped and built again.
 * An index of the list found on another table than its own is stale too. An index whose extension is
 * missing, or on a table the role does not own, is skipped
 * (`searchSetupGaps` says what to run). Then `ANALYZE` of each table that got an index: without it the
 * planner has no statistics on a new expression until autoanalyze, days later on a mailbox at rest.
 * Idempotent; returns the names it built, or null when another process holds the lock (it is building them).
 */
export async function buildConcurrentIndexes(
  db: Database,
  indexes: ConcurrentIndex[] = SEARCH_INDEXES,
  signal?: AbortSignal,
): Promise<string[] | null> {
  return db.connection().execute(async (conn) => {
    const { rows } = await sql<{ ok: boolean; pid: number }>`
      SELECT pg_try_advisory_lock(${INDEX_LOCK_KEY}) AS ok, pg_backend_pid() AS pid`.execute(conn);
    if (!rows[0]?.ok) return null;
    const built: string[] = [];
    // A stop (`signal`) cancels the long statement running on this connection, from another connection of
    // the pool: the pool cannot end while the build holds its client. Long are a CREATE INDEX CONCURRENTLY
    // (minutes on a large mailbox), an ANALYZE (it evaluates each index expression on its sample of 30 000
    // rows), and a DROP INDEX CONCURRENTLY, which waits for every transaction holding a lock on the table
    // (a pg_dump, a session idle in transaction), without end since the build lifts lock_timeout and
    // statement_timeout. What a cancel leaves is taken up by the next start: an INVALID index (a cancelled
    // CREATE or DROP) is dropped and built again; a table without statistics on the expression is analyzed
    // again; a rebuild whose swap was cancelled (old index INVALID or still stale, `_new` valid and stamped)
    // finishes its swap. A swap DROP marks the old index INVALID before it waits, so `_new` serves the
    // searches meanwhile. A COMMENT ON INDEX (a stamp) takes ShareUpdateExclusiveLock on the index and, with
    // lock_timeout lifted, waits without end behind DDL on it (an admin's REINDEX CONCURRENTLY): it is
    // cancelled too. It is transactional, so a cancelled stamp is simply missing: an old-format stamp stays
    // and the next start rewrites it; a fresh index or `_new` left without its stamp is rebuilt (a `_new` is
    // never installed unstamped); after a swap the index already carries the stamp of `_new`. Other short
    // statements (RENAME, the cleanup) are never cancelled: they end, and the next `throwIfAborted` stops the
    // build. The pid is this connection's: nothing another process
    // runs is cancelled. The cancel is sent again every second until the build lets go (30 times at most):
    // a long statement that became active just after a cancel looked is caught by the next one.
    let cancelling: Promise<unknown> = Promise.resolve();
    let letGo = () => {};
    const released = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    let done = false;
    const pid = rows[0]?.pid ?? 0;
    const cancelOnce = () =>
      sql`SELECT pg_cancel_backend(pid) FROM pg_stat_activity
        WHERE pid = ${pid} AND state = 'active'
          AND (query LIKE 'CREATE INDEX%' OR query LIKE 'ANALYZE%' OR query LIKE 'DROP INDEX%'
            OR query LIKE 'COMMENT ON INDEX%')`
        .execute(db)
        .catch(() => {});
    const cancel = () => {
      cancelling = (async () => {
        for (let i = 0; i < CANCEL_TRIES && !done; i++) {
          await cancelOnce();
          await Promise.race([released, new Promise((r) => setTimeout(r, CANCEL_EVERY_MS).unref())]);
        }
      })();
    };
    signal?.addEventListener('abort', cancel, { once: true });
    let failure: { error: unknown } | undefined;
    try {
      signal?.throwIfAborted();
      // A build goes on in the server after its client is gone (a stop or a crash of the app) unless the
      // server checks the connection: it would keep its lock on the table, and the next start's migrations
      // (a CREATE INDEX IF NOT EXISTS on messages, 0012) would wait for it, or die in a deadlock. Every 2 s
      // the server checks, and cancels the orphan build. PostgreSQL 14+ on Linux; elsewhere the setting is
      // missing and nothing is done.
      await sql`SELECT set_config(name, '2s', false) FROM pg_settings
        WHERE name = 'client_connection_check_interval'`.execute(conn);
      // The pool sets statement_timeout on every connection (PG_STATEMENT_TIMEOUT_MS, 30 s by default): it
      // would kill a CREATE INDEX or an ANALYZE of a large mailbox at every start, and the index would never
      // get built. A lock_timeout or a transaction_timeout (PostgreSQL 17+) set on the role or the database
      // would too, while a CREATE INDEX CONCURRENTLY waits for older transactions. Lifted for this connection,
      // put back in the cleanup.
      await sql`SELECT set_config(name, '0', false) FROM pg_settings
        WHERE name = ANY(${[...LIFTED_TIMEOUTS]}::text[])`.execute(conn);
      // An extension's opclass (gin_trgm_ops) is named unqualified and found in the schema the extension
      // is installed in, which is not always public.
      await sql`SELECT set_config('search_path', concat_ws(', ', 'public', (
          SELECT string_agg(DISTINCT quote_ident(n.nspname), ', ') FROM pg_extension e
          JOIN pg_namespace n ON n.oid = e.extnamespace WHERE n.nspname NOT IN ('public', 'pg_catalog'))), false)`.execute(
        conn,
      );
      const { rows: state } = await sql<{ stamp: string; unaccent: boolean; extensions: string[] }>`
        SELECT 'plimail: PostgreSQL ' || current_setting('server_version_num')::int / 10000 AS stamp,
          EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'plimail_fold'
            AND pronamespace = 'public'::regnamespace AND prosrc LIKE '%unaccent%') AS unaccent,
          ARRAY(SELECT extname::text FROM pg_extension) AS extensions`.execute(conn);
      const stamp = state[0]?.stamp ?? '';
      const extensions = new Set(state[0]?.extensions ?? []);
      const notOwned = await tablesNotOwned(conn, [...new Set(indexes.map((ix) => ix.table))]);
      for (const ix of indexes) {
        signal?.throwIfAborted();
        if (ix.extension && !extensions.has(ix.extension)) continue;
        if (notOwned.includes(ix.table)) continue;
        // Without the hash: what releases before it stamped, current for the index itself while its
        // definition is still the one they built.
        const legacy = ix.folded && !state[0]?.unaccent ? `${stamp}, no unaccent` : stamp;
        const hash = definitionHash(ix);
        const want = `${legacy}, def ${hash}`;
        const legacyOk = LEGACY_DEFINITIONS[ix.name] === hash;
        // A rebuild is built beside the old index, under this name, then takes its name: search keeps an
        // index all along.
        const temp = `${ix.name}_new`;
        // `onTable`: one of these names on another table is not this index (a release moved it, or someone
        // made it by hand): it is never current and never takes the name; it is dropped, then built anew.
        const { rows: indexRows } = await sql<{
          name: string;
          valid: boolean;
          onTable: boolean;
          stamp: string | null;
        }>`
          SELECT c.relname AS name, i.indisvalid AS valid, obj_description(c.oid, 'pg_class') AS stamp,
            coalesce(i.indrelid = to_regclass(${`public.${ix.table}`}), false) AS "onTable"
          FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
          WHERE c.relname IN (${ix.name}, ${temp}) AND c.relnamespace = 'public'::regnamespace`.execute(conn);
        const found = indexRows.filter((r) => r.name === ix.name);
        const fresh = indexRows.find((r) => r.name === temp);
        const restamp = legacyOk && found[0]?.stamp === legacy;
        const current = found[0]?.valid && found[0].onTable && (found[0].stamp === want || restamp);
        if (!current && fresh?.valid && fresh.onTable && fresh.stamp === want) {
          // A rebuild stopped during its swap: `_new` is built and stamped, only the swap is left.
          signal?.throwIfAborted();
          if (found[0]) await sql.raw(`DROP INDEX CONCURRENTLY IF EXISTS public.${ix.name}`).execute(conn);
          await sql.raw(`ALTER INDEX public.${temp} RENAME TO ${ix.name}`).execute(conn);
          built.push(ix.name);
          continue;
        }
        // One left by a stopped rebuild before it was stamped is dropped. A stop that came during the
        // SELECT above found nothing to cancel: it stops the build here, before a DROP that can wait.
        signal?.throwIfAborted();
        if (fresh) await sql.raw(`DROP INDEX CONCURRENTLY IF EXISTS public.${temp}`).execute(conn);
        if (current) {
          // Once: from then on the hash guards it like an index this release built.
          if (restamp)
            await sql`COMMENT ON INDEX ${sql.id('public', ix.name)} IS ${sql.lit(want)}`.execute(conn);
          continue;
        }
        // Checked before each long statement: an abort that came while a short one ran (no cancel is sent
        // then) stops the build here, not after the next CREATE INDEX.
        signal?.throwIfAborted();
        if (found[0]?.valid) {
          await sql
            .raw(`CREATE INDEX CONCURRENTLY ${temp} ON public.${ix.table} ${ix.definition}`)
            .execute(conn);
          // Stamped before the swap: a start after a stop during the swap knows `_new` is complete.
          await sql`COMMENT ON INDEX ${sql.id('public', temp)} IS ${sql.lit(want)}`.execute(conn);
          signal?.throwIfAborted();
          await sql.raw(`DROP INDEX CONCURRENTLY IF EXISTS public.${ix.name}`).execute(conn);
          await sql.raw(`ALTER INDEX public.${temp} RENAME TO ${ix.name}`).execute(conn);
        } else {
          if (found[0]) await sql.raw(`DROP INDEX CONCURRENTLY IF EXISTS public.${ix.name}`).execute(conn);
          signal?.throwIfAborted();
          await sql
            .raw(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${ix.name} ON public.${ix.table} ${ix.definition}`)
            .execute(conn);
        }
        await sql`COMMENT ON INDEX ${sql.id('public', ix.name)} IS ${sql.lit(want)}`.execute(conn);
        built.push(ix.name);
      }
      const analyzed = new Set(indexes.filter((ix) => built.includes(ix.name)).map((ix) => ix.table));
      // Also a table with a valid expression index of this list that has no statistics yet: the ANALYZE
      // of an earlier build was skipped (a stop, a crash, a failed ANALYZE), and that start found the
      // index built and stamped, so it built nothing. Without it the planner has no statistics on the
      // expression until autoanalyze, days later on a mailbox at rest.
      const { rows: unanalyzed } = await sql<{ table: string }>`
        SELECT DISTINCT t.relname AS table
        FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid JOIN pg_class t ON t.oid = i.indrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY(${indexes.map((ix) => ix.name)}::text[])
          AND i.indisvalid AND i.indexprs IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM pg_stats s WHERE s.schemaname = 'public' AND s.tablename = c.relname)`.execute(
        conn,
      );
      for (const { table } of unanalyzed) if (!notOwned.includes(table)) analyzed.add(table);
      for (const table of analyzed) {
        signal?.throwIfAborted();
        await sql`ANALYZE ${sql.id('public', table)}`.execute(conn);
      }
    } catch (err) {
      // The cancelled statement's error says "canceling statement due to user request": the stop is the cause.
      failure = { error: signal?.aborted ? new IndexBuildStopped(built, { cause: err }) : err };
    }
    signal?.removeEventListener('abort', cancel);
    done = true;
    letGo();
    // A cancel sent just before must have landed (or found nothing) before the cleanup runs.
    await cancelling;
    // The connection goes back to the pool: each step runs even when one before failed, the unlock first (a
    // failed reset must not leave the lock held by a pooled connection, which would keep every later start
    // from building). A step that fails fails the build, after the others ran. When the build failed too,
    // its error is thrown, with the cleanup's message as `cleanupError` (logged with it).
    const cleanupError = await cleanup(conn, [
      sql`SELECT pg_advisory_unlock(${INDEX_LOCK_KEY})`,
      sql`RESET search_path`,
      // reset_val: the value the session started with, the pool's statement_timeout included.
      sql`SELECT set_config(name, reset_val, false) FROM pg_settings
        WHERE name = ANY(${[...LIFTED_TIMEOUTS, 'client_connection_check_interval']}::text[])`,
      // Last safety: no advisory lock of this session goes back to the pool, even if the unlock above failed.
      sql`SELECT pg_advisory_unlock_all()`,
    ]);
    if (failure) {
      if (cleanupError && failure.error instanceof Error) {
        Object.assign(failure.error, { cleanupError: String(cleanupError) });
      }
      throw failure.error;
    }
    if (cleanupError) throw cleanupError;
    return built;
  });
}

/** Applies CORE_MIGRATIONS in order (the tests' databases, which load only the schema dump). */
export async function applyCoreMigrations(db: Database): Promise<void> {
  for (const m of CORE_MIGRATIONS) {
    for (const statement of m.statements) await sql.raw(statement).execute(db);
  }
}
