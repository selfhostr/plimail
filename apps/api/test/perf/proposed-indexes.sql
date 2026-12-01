-- Index proposals for the shared schema (NOT applied by the repo, for a decision with laupernoe).
-- Measure them with: pnpm --filter @plimail/api perf --sql test/perf/proposed-indexes.sql
--
-- Why: every read query filters `coalesce(m.is_deleted, false) = false`, but the existing partial indexes
-- (idx_messages_list, idx_messages_thread_key_lookup, idx_messages_threaded_dedup, ...) are declared
-- `WHERE is_deleted = false`. Postgres cannot prove the first from the second (NULL), so none of them is
-- ever used by these queries. Partial indexes with the predicate the queries really use fix that
-- without touching the query text. (The alternative is a migration making `is_deleted` NOT NULL and
-- switching the queries to `is_deleted = false`, which revives the existing indexes at no write cost.)

-- Flat lists of one folder sorted on date: ordered scan, no sort (measured gain on page ~1000 only; deep
-- offsets stay bound by the heap fetches of the skipped rows).
CREATE INDEX idx_messages_live_list ON messages (account_id, folder, date DESC, id)
  WHERE coalesce(is_deleted, false) = false;

-- One thread (thread route, resolve of a thread, threaded lists' per-thread lookups).
CREATE INDEX idx_messages_live_thread ON messages (account_id, thread_key)
  WHERE coalesce(is_deleted, false) = false;
