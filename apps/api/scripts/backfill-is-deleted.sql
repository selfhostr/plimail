-- Before the cutover (docs/GATES.md, G4 Migrations): sets the NULL `messages.is_deleted` to false in
-- batches of 10 000, one commit per batch, so migration 0003 at the first start of the new backend only
-- checks the column and sets NOT NULL. Safe while the old backend runs: it never writes NULL there, and
-- each batch holds row locks for a fraction of a second. The outer `AND is_deleted IS NULL` matters: under
-- READ COMMITTED a soft delete by the old backend between the subquery and the row lock would otherwise be
-- rewritten to false (test/backfill-is-deleted.pg.test.ts). Idempotent; stop it and run it again at will.
-- Needs PostgreSQL 11+ and autocommit (psql's default; not inside BEGIN, not with psql -1):
--   docker compose exec -T db psql -U <user> -d <database> -v ON_ERROR_STOP=1 < apps/api/scripts/backfill-is-deleted.sql

-- Before: NULL rows, all rows.
SELECT count(*) FILTER (WHERE is_deleted IS NULL) AS null_rows, count(*) AS all_rows FROM messages;

DO $$
DECLARE
  n integer;
  total bigint := 0;
BEGIN
  LOOP
    UPDATE messages SET is_deleted = false
    WHERE id IN (SELECT id FROM messages WHERE is_deleted IS NULL LIMIT 10000)
      AND is_deleted IS NULL;
    GET DIAGNOSTICS n = ROW_COUNT;
    EXIT WHEN n = 0;
    total := total + n;
    COMMIT;
    RAISE NOTICE 'is_deleted backfill: % rows so far', total;
  END LOOP;
  RAISE NOTICE 'is_deleted backfill: done, % rows', total;
END $$;

-- After: must be 0.
SELECT count(*) FILTER (WHERE is_deleted IS NULL) AS null_rows FROM messages;
