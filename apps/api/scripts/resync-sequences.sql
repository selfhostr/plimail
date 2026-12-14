-- After any data copy that does not carry the sequence values (pg_restore --data-only, COPY, INSERT ...
-- SELECT from another database; the cutover gates, G4 "Sequences"): moves every sequence of `public` past the
-- largest value stored in the columns it numbers. Without it the next INSERT on an owned id collides, and
-- `folder_status_revision` stays below `folders.server_count_revision`, so new STATUS samples are dropped
-- and folder counts freeze (#49). `--check-config=schema` refuses a database where this is needed.
-- Generic: owned columns (serial, identity, OWNED BY), integer columns whose default calls nextval on the
-- sequence, and the free-standing sequences listed below (keep in step with FREE_SEQUENCES in
-- apps/api/src/sequences.ts). A sequence is only ever moved forward. Idempotent. One transaction:
--   docker compose exec -T <db service> psql -U <user> -d <database> -v ON_ERROR_STOP=1 -1 < apps/api/scripts/resync-sequences.sql
-- With `plimail.dry_run` set to `on` in the session (SET LOCAL plimail.dry_run = 'on', as
-- deploy/cutover/migrate-data.sh --dry-run does) it only says which sequences it would move: setval is not
-- undone by a ROLLBACK, so a dry run must not call it. Also run by deploy/cutover/migrate-data.sh, which reads
-- the temporary table plimail_seq_uses afterwards in the same transaction.

DO $$
DECLARE
  sq record;
  cu record;
  col_max numeric;
  top numeric;
  nxt numeric;
  moved integer := 0;
  dry boolean := coalesce(current_setting('plimail.dry_run', true), '') = 'on';
BEGIN
  IF to_regclass('pg_temp.plimail_seq_uses') IS NOT NULL THEN DROP TABLE pg_temp.plimail_seq_uses; END IF;
  CREATE TEMP TABLE plimail_seq_uses (seq text, tbl text, col text) ON COMMIT DROP;
  INSERT INTO plimail_seq_uses
  SELECT s.relname, t.relname, a.attname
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
  SELECT s.relname, t.relname, a.attname
  FROM pg_attrdef ad
  JOIN pg_depend d ON d.classid = 'pg_attrdef'::regclass AND d.objid = ad.oid AND d.refclassid = 'pg_class'::regclass
  JOIN pg_class s ON s.oid = d.refobjid AND s.relkind = 'S'
  JOIN pg_namespace sn ON sn.oid = s.relnamespace AND sn.nspname = 'public'
  JOIN pg_class t ON t.oid = ad.adrelid
  JOIN pg_namespace tn ON tn.oid = t.relnamespace AND tn.nspname = 'public'
  JOIN pg_attribute a ON a.attrelid = ad.adrelid AND a.attnum = ad.adnum
  WHERE a.atttypid IN ('int2'::regtype, 'int4'::regtype, 'int8'::regtype, 'numeric'::regtype)
  UNION
  -- Free-standing sequences: no column owns them, the code stores their values.
  SELECT f.seq, f.tbl, f.col
  FROM (VALUES
    ('folder_status_revision', 'folders', 'server_count_revision'),
    ('folder_status_revision', 'folders', 'status_attempt_revision')
  ) AS f(seq, tbl, col)
  WHERE to_regclass('public.' || quote_ident(f.seq)) IS NOT NULL
    AND EXISTS (SELECT 1 FROM information_schema.columns c
                WHERE c.table_schema = 'public' AND c.table_name = f.tbl AND c.column_name = f.col);

  FOR sq IN
    SELECT DISTINCT u.seq, p.seqincrement
    FROM plimail_seq_uses u
    JOIN pg_sequence p ON p.seqrelid = to_regclass('public.' || quote_ident(u.seq))
    WHERE p.seqincrement > 0
    ORDER BY u.seq
  LOOP
    top := NULL;
    FOR cu IN SELECT x.tbl, x.col FROM plimail_seq_uses x WHERE x.seq = sq.seq LOOP
      EXECUTE format('SELECT max(%I)::numeric FROM public.%I', cu.col, cu.tbl) INTO col_max;
      IF col_max IS NOT NULL AND (top IS NULL OR col_max > top) THEN top := col_max; END IF;
    END LOOP;
    EXECUTE format('SELECT CASE WHEN is_called THEN last_value + %s ELSE last_value END FROM public.%I',
                   sq.seqincrement, sq.seq) INTO nxt;
    IF top IS NOT NULL AND top >= nxt THEN
      moved := moved + 1;
      IF dry THEN
        RAISE NOTICE 'resync-sequences: % is at next %, would be set past % (dry run)', sq.seq, nxt, top;
      ELSE
        -- is_called = true: the next nextval returns top + increment.
        PERFORM setval(format('public.%I', sq.seq)::regclass, top::bigint, true);
        RAISE NOTICE 'resync-sequences: % was at next %, set past %', sq.seq, nxt, top;
      END IF;
    END IF;
  END LOOP;
  IF dry THEN
    RAISE NOTICE 'resync-sequences: dry run, % sequence(s) would be moved', moved;
  ELSE
    RAISE NOTICE 'resync-sequences: done, % sequence(s) moved', moved;
  END IF;
END $$;
