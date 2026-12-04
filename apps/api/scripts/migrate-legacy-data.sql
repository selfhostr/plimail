-- G4 data step: the database of the old backend (MailFlow) made ready for the new one, and checked
-- (docs/GATES.md, G4 "Data step"). Run by deploy/cutover/migrate-data.sh, never alone: the script opens the
-- transaction, sets the mode, appends resync-sequences.sql and the final check, then commits or rolls back:
--
--   BEGIN ISOLATION LEVEL REPEATABLE READ;
--   SET LOCAL plimail.migrate_mode = 'apply' | 'revert' | 'counts';
--   SET LOCAL plimail.dry_run = 'on' | 'off';
--   <this file>
--   <resync-sequences.sql>                          (apply only)
--   SELECT * FROM pg_temp.plimail_migrate_finish(); (counts: SELECT * FROM pg_temp.plimail_volumes();)
--   COMMIT;                                         (ROLLBACK for a dry run)
--
-- apply: takes the volumes (rows of every table of public, per user, per account, per calendar, per address
--   book, messages per folder, sequence positions), converts the preferences the old frontend kept in another
--   shape than the new one reads (pg_temp.plimail_pref below), keeps every original value in
--   cutover_preferences_backup, then plimail_migrate_finish takes the volumes again and raises (the whole
--   transaction is undone) when a row count differs, a preference outside the converted keys changed, a
--   converted value is not stable under a second conversion, or a sequence is still behind its rows.
-- revert: puts the original values back from cutover_preferences_backup, for the keys the user has not changed
--   since (the value is still the converted one); a changed key is left and counted. A hiddenFolders left as a
--   list is put back in the { accountId: [path] } shape the old frontend reads. Same volume check.
-- counts: the volumes only (the report the operator compares after the start of the new image).
-- Dry run (plimail.dry_run = on): the same reads and checks, but no row is locked or written, so it cannot fail
--   on (or hold) a concurrent write of the old backend.
-- The volume check compares this transaction's own snapshot before and after: it proves the step moved no row,
--   nothing more.
-- Idempotent: a second apply converts nothing (every converted value is a fixed point) and keeps the backup.
-- Only the preferences and the sequences change; no row is added or removed outside cutover_preferences_backup.

CREATE OR REPLACE FUNCTION pg_temp.plimail_trim(v text) RETURNS text
LANGUAGE sql IMMUTABLE AS $f$ SELECT regexp_replace(v, '^\s+|\s+$', '', 'g') $f$;

-- A JSON value as the old backend's `::boolean` cast read it; NULL when it would not cast.
CREATE OR REPLACE FUNCTION pg_temp.plimail_bool(v jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE jsonb_typeof(v)
    WHEN 'boolean' THEN v
    WHEN 'number' THEN to_jsonb((v #>> '{}')::numeric <> 0)
    WHEN 'string' THEN CASE
      WHEN lower(pg_temp.plimail_trim(v #>> '{}')) IN ('t', 'true', 'y', 'yes', 'on', '1') THEN 'true'::jsonb
      WHEN lower(pg_temp.plimail_trim(v #>> '{}')) IN ('f', 'false', 'n', 'no', 'off', '0') THEN 'false'::jsonb
    END
  END
$f$;

-- A whole number kept as text, as the old backend stored it (`String(Number(x))`): "05" and 5 become "5".
-- NULL for anything else.
CREATE OR REPLACE FUNCTION pg_temp.plimail_numtext(v jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE
    WHEN jsonb_typeof(v) IN ('number', 'string') AND pg_temp.plimail_trim(v #>> '{}') ~ '^[0-9]{1,9}$'
      THEN to_jsonb(((pg_temp.plimail_trim(v #>> '{}'))::bigint)::text)
  END
$f$;

-- Text as stored: a string stays, a number or boolean becomes its text, anything else NULL.
CREATE OR REPLACE FUNCTION pg_temp.plimail_text(v jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE WHEN jsonb_typeof(v) = 'string' THEN v
              WHEN jsonb_typeof(v) IN ('number', 'boolean') THEN to_jsonb(v #>> '{}') END
$f$;

-- The strings of a JSON array, trimmed and lower-cased, empty ones and repeats dropped, first order kept.
-- `bare`: a leading `@` or `.` is dropped too (a domain of the image whitelist, as the new backend reads it).
CREATE OR REPLACE FUNCTION pg_temp.plimail_list(v jsonb, bare boolean) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $f$
  SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY first), '[]'::jsonb)
  FROM (
    SELECT s, min(i) AS first
    FROM (
      SELECT CASE WHEN bare THEN pg_temp.plimail_trim(regexp_replace(lower(pg_temp.plimail_trim(e #>> '{}')), '^[@.]+', ''))
                  ELSE lower(pg_temp.plimail_trim(e #>> '{}')) END AS s, i
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v) = 'array' THEN v ELSE '[]'::jsonb END)
           WITH ORDINALITY AS x(e, i)
      WHERE jsonb_typeof(e) = 'string'
    ) y
    WHERE s <> ''
    GROUP BY s
  ) z
$f$;

-- One stored preference in the shape the new backend and frontend read (packages/contract `Preferences`,
-- apps/api/src/auth/preferences.ts, and the readers Noé patched on noe/maildev). NULL: the key is removed
-- (the reader then uses its default, as it would for a value of the wrong shape). Unknown keys are kept.
-- Must be a fixed point: pg_temp.plimail_pref(k, pg_temp.plimail_pref(k, v)) = pg_temp.plimail_pref(k, v), which
-- plimail_migrate_finish checks on every stored value.
CREATE OR REPLACE FUNCTION pg_temp.plimail_pref(k text, v jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE
  t text := jsonb_typeof(v);
  res jsonb;
BEGIN
  -- JSON null for a key the new backend reads: removed (it then reads its default, as for an absent key).
  IF t = 'null' AND k IN (
    'hiddenFolders', 'imageWhitelist', 'aiActions', 'autoLockMinutes', 'folderSyncInterval', 'sidebarWidth',
    'markReadDelay', 'pageSize', 'syncInterval', 'fontSize', 'undoSendDelay', 'theme', 'listSort',
    'favoriteFolders', 'recentFolders', 'collapsedFolders', 'savedSearches', 'hoverActionSet',
    'swipeActions', 'expandedAccounts', 'folderOrder', 'replyDefault', 'markReadBehavior', 'remoteImages',
    'weekStart', 'readReceiptReply', 'afterRemove', 'conversationMode', 'timeFormat', 'language', 'layout',
    'notificationSound', 'scrollMode', 'font', 'defaultSender', 'calendarTimezone', 'defaultCalendarId',
    'customCss', 'composeFontFamily', 'composeFontSize') THEN
    RETURN NULL;
  END IF;
  CASE
  -- MailFlow: { "<accountId>": ["<path>", ...] }. New: ["<accountId>:<path>", ...] (hiddenFolders.ts on
  -- noe/maildev reads both; PATCH writes the list). A list keeps its strings, once each.
  WHEN k = 'hiddenFolders' THEN
    IF t = 'array' THEN
      SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY first), '[]'::jsonb) INTO res
      FROM (SELECT e #>> '{}' AS s, min(i) AS first
            FROM jsonb_array_elements(v) WITH ORDINALITY AS x(e, i)
            WHERE jsonb_typeof(e) = 'string' GROUP BY 1) y;
    ELSIF t = 'object' THEN
      SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY first), '[]'::jsonb) INTO res
      FROM (SELECT a.key || ':' || (p.e #>> '{}') AS s, min(a.n * 1000000 + p.j) AS first
            FROM jsonb_each(v) WITH ORDINALITY AS a(key, paths, n)
            CROSS JOIN LATERAL jsonb_array_elements(
              CASE WHEN jsonb_typeof(a.paths) = 'array' THEN a.paths ELSE '[]'::jsonb END
            ) WITH ORDINALITY AS p(e, j)
            WHERE jsonb_typeof(p.e) = 'string' GROUP BY 1) y;
    END IF;
    RETURN res;
  -- { addresses: [...], domains: [...] }, both lists present, as mail/body.ts reads them: trimmed, lower-cased,
  -- a domain without its leading `@` or `.`, once each. A bare list (no such shape is known, kept safe) is
  -- split: an entry with an `@` inside is an address, the rest domains.
  WHEN k = 'imageWhitelist' THEN
    IF t = 'object' THEN
      RETURN v || jsonb_build_object('addresses', pg_temp.plimail_list(v -> 'addresses', false),
                                     'domains', pg_temp.plimail_list(v -> 'domains', true));
    ELSIF t = 'array' THEN
      RETURN jsonb_build_object(
        'addresses', pg_temp.plimail_list(
          (SELECT coalesce(jsonb_agg(e), '[]'::jsonb) FROM jsonb_array_elements(v) e
           WHERE jsonb_typeof(e) = 'string' AND pg_temp.plimail_trim(e #>> '{}') ~ '^[^@]+@'), false),
        'domains', pg_temp.plimail_list(
          (SELECT coalesce(jsonb_agg(e), '[]'::jsonb) FROM jsonb_array_elements(v) e
           WHERE jsonb_typeof(e) = 'string' AND pg_temp.plimail_trim(e #>> '{}') !~ '^[^@]+@'), true));
    END IF;
    RETURN NULL;
  -- The AI screens are gone from the new frontend; the list is kept for a rollback, bounded as the old
  -- backend's PATCH bounds it (30 entries, id 64, label 60, prompt 2000, entries missing one dropped).
  WHEN k = 'aiActions' THEN
    IF t <> 'array' THEN RETURN NULL; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'label', label, 'prompt', prompt) ORDER BY i), '[]'::jsonb)
    INTO res
    FROM (SELECT i,
                 left(coalesce(pg_temp.plimail_text(e -> 'id') #>> '{}', ''), 64) AS id,
                 left(coalesce(pg_temp.plimail_text(e -> 'label') #>> '{}', ''), 60) AS label,
                 left(coalesce(pg_temp.plimail_text(e -> 'prompt') #>> '{}', ''), 2000) AS prompt
          FROM jsonb_array_elements(v) WITH ORDINALITY AS x(e, i)
          WHERE i <= 30 AND jsonb_typeof(e) = 'object') y
    WHERE id <> '' AND label <> '' AND prompt <> '';
    RETURN res;
  -- Whole numbers the old backend stored as text: kept as text ("5"), a number becomes its text.
  WHEN k IN ('autoLockMinutes', 'folderSyncInterval', 'sidebarWidth', 'markReadDelay') THEN
    RETURN pg_temp.plimail_numtext(v);
  -- Stored as given, as text: a number becomes its text, an object or a list is removed.
  WHEN k IN ('pageSize', 'syncInterval', 'fontSize') THEN
    RETURN pg_temp.plimail_text(v);
  -- New key, a number (0, 5, 10, 30).
  WHEN k = 'undoSendDelay' THEN
    IF t IN ('number', 'string') AND pg_temp.plimail_trim(v #>> '{}') IN ('0', '5', '10', '30') THEN
      RETURN to_jsonb((pg_temp.plimail_trim(v #>> '{}'))::int);
    END IF;
    RETURN NULL;
  WHEN k IN ('threadedView', 'blockRemoteImages', 'undoSend', 'shortcutsEnabled', 'undoNotices', 'tasksEnabled',
             'plaintextEmail', 'hoverQuickActions', 'showAppBadge', 'showFaviconBadge', 'categorizationEnabled',
             'showMobileAvatars', 'gravatarAvatars', 'showMessagePreviews', 'autoOpenReplyDrafts', 'showSentToast',
             'pgpAutoEncrypt', 'pgpAutoKeys', 'readReceiptRequestAlways', 'darkEmailBodies', 'senderFavicons') THEN
    RETURN pg_temp.plimail_bool(v);
  -- Any other theme is stored as `system`, as both backends' PATCH and the old migration 0078 do.
  WHEN k = 'theme' THEN
    RETURN CASE WHEN v #>> '{}' IN ('system', 'selfhostr', 'selfhostr-light') AND t = 'string' THEN v
                ELSE '"system"'::jsonb END;
  WHEN k IN ('replyDefault', 'markReadBehavior', 'remoteImages', 'weekStart', 'readReceiptReply', 'afterRemove',
             'conversationMode', 'timeFormat') THEN
    RETURN CASE WHEN t = 'string' AND v #>> '{}' = ANY (CASE k
      WHEN 'replyDefault' THEN ARRAY['reply', 'replyAll']
      WHEN 'markReadBehavior' THEN ARRAY['immediate', 'delay', 'manual']
      WHEN 'remoteImages' THEN ARRAY['ask', 'always', 'never']
      WHEN 'weekStart' THEN ARRAY['monday', 'sunday', 'saturday']
      WHEN 'readReceiptReply' THEN ARRAY['ask', 'always', 'never']
      WHEN 'afterRemove' THEN ARRAY['next', 'previous', 'list']
      WHEN 'conversationMode' THEN ARRAY['off', 'list', 'pane']
      ELSE ARRAY['auto', '12', '24'] END) THEN v END;
  WHEN k IN ('language', 'layout', 'notificationSound', 'scrollMode', 'font', 'defaultSender', 'calendarTimezone',
             'defaultCalendarId', 'customCss', 'composeFontFamily', 'composeFontSize') THEN
    RETURN pg_temp.plimail_text(v);
  WHEN k IN ('favoriteFolders', 'recentFolders', 'collapsedFolders', 'savedSearches') THEN
    RETURN CASE WHEN t = 'array' THEN v END;
  -- The old backend's canonical order, unknown actions dropped.
  WHEN k = 'hoverActionSet' THEN
    IF t <> 'array' THEN RETURN NULL; END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY o), '[]'::jsonb) INTO res
    FROM unnest(ARRAY['markRead', 'star', 'archive', 'snooze', 'delete', 'move']) WITH ORDINALITY AS h(a, o)
    WHERE v ? a;
    RETURN res;
  -- { "<accountId|all>:<folder>": { sort, dir, starredFirst } }, defaults filled, default entries and
  -- malformed ones dropped (the contract refuses the whole answer for one bad entry).
  WHEN k = 'listSort' THEN
    IF t <> 'object' THEN RETURN NULL; END IF;
    SELECT coalesce(jsonb_object_agg(key, jsonb_build_object('sort', s, 'dir', d, 'starredFirst', sf)), '{}'::jsonb)
    INTO res
    FROM (SELECT key,
                 coalesce(value -> 'sort', '"date"') AS sj, coalesce(value -> 'dir', '"desc"') AS dj,
                 coalesce(value -> 'starredFirst', 'false') AS sf,
                 coalesce(value ->> 'sort', 'date') AS s, coalesce(value ->> 'dir', 'desc') AS d
          FROM jsonb_each(v)
          WHERE jsonb_typeof(value) = 'object' AND key ~ '^(all|[0-9a-fA-F-]{36}):.'
            AND char_length(key) - position(':' in key) <= 500) y
    WHERE jsonb_typeof(sj) = 'string' AND jsonb_typeof(dj) = 'string' AND jsonb_typeof(sf) = 'boolean'
      AND s IN ('date', 'from', 'subject') AND d IN ('asc', 'desc')
      AND NOT (s = 'date' AND d = 'desc' AND sf = 'false'::jsonb);
    RETURN res;
  ELSE
    RETURN v;
  END CASE;
END
$f$;

-- The reverse of the hiddenFolders conversion, for --revert: ["<accountId>:<path>"] back to
-- { "<accountId>": ["<path>"] }, the only shape the old frontend reads. NULL when an entry is not such a string
-- (a bare path, say): the list is then left as it is.
CREATE OR REPLACE FUNCTION pg_temp.plimail_hidden_legacy(v jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE WHEN jsonb_typeof(v) = 'array' AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v) e WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~ '^[^:]+:.')
    THEN (SELECT coalesce(jsonb_object_agg(acc, paths), '{}'::jsonb)
          FROM (SELECT split_part(s, ':', 1) AS acc,
                       jsonb_agg(to_jsonb(substr(s, position(':' in s) + 1)) ORDER BY i) AS paths
                FROM jsonb_array_elements_text(v) WITH ORDINALITY AS x(s, i) GROUP BY 1) y)
  END
$f$;

-- Preferences without the given keys; a value that is not an object (a scalar or a list left by an old bug)
-- as it is, since `jsonb - text[]` refuses a scalar.
CREATE OR REPLACE FUNCTION pg_temp.plimail_without(p jsonb, keys text[]) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE WHEN jsonb_typeof(p) = 'object' THEN p - coalesce(keys, ARRAY[]::text[]) ELSE p END
$f$;

-- The volumes: rows of every table of public (the backup table aside), per owner column, messages per folder,
-- and the next value of every sequence. `n` is a count, or for a sequence the value its next nextval returns.
CREATE OR REPLACE FUNCTION pg_temp.plimail_volumes() RETURNS TABLE (metric text, key text, n numeric)
LANGUAGE plpgsql AS $f$
#variable_conflict use_column
DECLARE
  tb record;
  oc record;
BEGIN
  FOR tb IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
    WHERE s.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relname <> 'cutover_preferences_backup'
      AND NOT c.relispartition
    ORDER BY c.relname
  LOOP
    RETURN QUERY EXECUTE format('SELECT %L::text, %L::text, count(*)::numeric FROM public.%I', 'rows', tb.relname, tb.relname);
    FOR oc IN
      SELECT a.attname FROM pg_attribute a
      WHERE a.attrelid = format('public.%I', tb.relname)::regclass AND a.attnum > 0 AND NOT a.attisdropped
        AND a.attname IN ('user_id', 'account_id', 'calendar_id', 'address_book_id')
      ORDER BY a.attname
    LOOP
      RETURN QUERY EXECUTE format(
        'SELECT %L::text, coalesce(%I::text, %L), count(*)::numeric FROM public.%I GROUP BY 2',
        tb.relname || ' per ' || oc.attname, oc.attname, '(none)', tb.relname);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'messages'
             AND column_name = 'folder')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'messages'
                 AND column_name = 'account_id') THEN
    RETURN QUERY EXECUTE
      'SELECT ''messages per folder''::text, account_id::text || '':'' || folder, count(*)::numeric
       FROM public.messages GROUP BY 2';
  END IF;
  FOR tb IN
    SELECT c.relname, p.seqincrement FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
    JOIN pg_sequence p ON p.seqrelid = c.oid
    WHERE s.nspname = 'public' AND c.relkind = 'S' ORDER BY c.relname
  LOOP
    RETURN QUERY EXECUTE format(
      'SELECT %L::text, %L::text, (CASE WHEN is_called THEN last_value + %s ELSE last_value END)::numeric FROM public.%I',
      'sequence', tb.relname, tb.seqincrement, tb.relname);
  END LOOP;
END
$f$;

CREATE TEMP TABLE plimail_volumes_before ON COMMIT DROP AS SELECT * FROM pg_temp.plimail_volumes();
CREATE TEMP TABLE plimail_prefs_before (id text PRIMARY KEY, preferences jsonb) ON COMMIT DROP;
CREATE TEMP TABLE plimail_pref_changes (user_id text, key text, PRIMARY KEY (user_id, key)) ON COMMIT DROP;

DO $$
DECLARE
  mode text := coalesce(current_setting('plimail.migrate_mode', true), '');
  -- A dry run writes nothing and locks no row: with the old backend running, a FOR UPDATE or an UPDATE under
  -- REPEATABLE READ would fail on any user row it changed meanwhile, and would hold its writes.
  dry boolean := coalesce(current_setting('plimail.dry_run', true), '') = 'on';
  lock text := CASE WHEN coalesce(current_setting('plimail.dry_run', true), '') = 'on' THEN '' ELSE ' FOR UPDATE' END;
  relisted integer := 0;
  u record;
  kv record;
  b record;
  conv jsonb;
  next_prefs jsonb;
  cur jsonb;
  users_changed integer := 0;
  odd integer := 0;
  kept integer := 0;
  gone integer := 0;
  summary text;
BEGIN
  IF mode NOT IN ('apply', 'revert', 'counts') THEN
    RAISE EXCEPTION 'migrate-data: plimail.migrate_mode must be apply, revert or counts, not "%"', mode;
  END IF;
  IF mode = 'counts' THEN RETURN; END IF;
  IF to_regclass('public.users') IS NULL OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'preferences') THEN
    RAISE NOTICE 'migrate-data: no users.preferences in this database, preferences step skipped';
    RETURN;
  END IF;
  INSERT INTO plimail_prefs_before SELECT id::text, preferences FROM users;

  IF mode = 'apply' THEN
    IF to_regclass('public.cutover_preferences_backup') IS NULL AND NOT dry THEN
      CREATE TABLE public.cutover_preferences_backup (
        user_id text NOT NULL,
        key text NOT NULL,
        -- The value before the conversion.
        original jsonb NOT NULL,
        -- The value written; NULL when the key was removed.
        converted jsonb,
        migrated_at timestamptz NOT NULL DEFAULT now(),
        -- Set when deploy/cutover/migrate-data.sh --revert put `original` back.
        reverted_at timestamptz,
        PRIMARY KEY (user_id, key)
      );
      COMMENT ON TABLE public.cutover_preferences_backup IS
        'G4 data step (deploy/cutover/migrate-data.sh): preference values before their conversion, for --revert';
    END IF;
    FOR u IN EXECUTE 'SELECT id::text AS id, preferences FROM users ORDER BY id' || lock LOOP
      IF jsonb_typeof(u.preferences) IS DISTINCT FROM 'object' THEN
        odd := odd + 1;
        CONTINUE;
      END IF;
      next_prefs := u.preferences;
      FOR kv IN SELECT key, value FROM jsonb_each(u.preferences) LOOP
        conv := pg_temp.plimail_pref(kv.key, kv.value);
        CONTINUE WHEN conv IS NOT DISTINCT FROM kv.value;
        next_prefs := CASE WHEN conv IS NULL THEN next_prefs - kv.key
                           ELSE jsonb_set(next_prefs, ARRAY[kv.key], conv) END;
        INSERT INTO plimail_pref_changes VALUES (u.id, kv.key);
        CONTINUE WHEN dry;
        -- A later conversion of the same key (the old backend wrote the old shape again after a rollback)
        -- replaces the row: a revert puts back the value converted last.
        INSERT INTO public.cutover_preferences_backup AS bk (user_id, key, original, converted, migrated_at)
        VALUES (u.id, kv.key, kv.value, conv, now())
        ON CONFLICT (user_id, key) DO UPDATE
          SET original = EXCLUDED.original, converted = EXCLUDED.converted,
              migrated_at = EXCLUDED.migrated_at, reverted_at = NULL;
      END LOOP;
      IF next_prefs IS DISTINCT FROM u.preferences THEN
        IF NOT dry THEN UPDATE users SET preferences = next_prefs WHERE id::text = u.id; END IF;
        users_changed := users_changed + 1;
      END IF;
    END LOOP;
    IF odd > 0 THEN
      RAISE WARNING 'migrate-data: % user(s) with preferences that are not a JSON object, left as they are', odd;
    END IF;
  ELSE
    IF to_regclass('public.cutover_preferences_backup') IS NULL THEN
      RAISE NOTICE 'migrate-data: no cutover_preferences_backup table, nothing to revert';
      RETURN;
    END IF;
    FOR b IN SELECT * FROM public.cutover_preferences_backup WHERE reverted_at IS NULL ORDER BY user_id, key LOOP
      EXECUTE 'SELECT preferences FROM users WHERE id::text = $1' || lock INTO cur USING b.user_id;
      IF cur IS NULL THEN
        gone := gone + 1;
        CONTINUE;
      END IF;
      IF (cur -> b.key) IS DISTINCT FROM b.converted OR jsonb_typeof(cur) IS DISTINCT FROM 'object' THEN
        -- Changed since the conversion (by the user, through the new backend): the newer value stays.
        kept := kept + 1;
        CONTINUE;
      END IF;
      IF NOT dry THEN
        UPDATE users SET preferences = jsonb_set(preferences, ARRAY[b.key], b.original) WHERE id::text = b.user_id;
        UPDATE public.cutover_preferences_backup SET reverted_at = now()
        WHERE user_id = b.user_id AND key = b.key;
      END IF;
      INSERT INTO plimail_pref_changes VALUES (b.user_id, b.key);
    END LOOP;
    -- A hiddenFolders still a list (changed through the new backend since, or first set there) goes back to the
    -- old frontend's shape too: it cannot read a list, and would show every folder.
    FOR u IN EXECUTE
      'SELECT id::text AS id, preferences -> ''hiddenFolders'' AS hf FROM users u
       WHERE jsonb_typeof(preferences) = ''object'' AND jsonb_typeof(preferences -> ''hiddenFolders'') = ''array''
         AND NOT EXISTS (SELECT 1 FROM plimail_pref_changes c WHERE c.user_id = u.id::text AND c.key = ''hiddenFolders'')
       ORDER BY id' || lock
    LOOP
      conv := pg_temp.plimail_hidden_legacy(u.hf);
      CONTINUE WHEN conv IS NULL;
      IF NOT dry THEN
        UPDATE users SET preferences = jsonb_set(preferences, ARRAY['hiddenFolders'], conv) WHERE id::text = u.id;
      END IF;
      INSERT INTO plimail_pref_changes VALUES (u.id, 'hiddenFolders');
      relisted := relisted + 1;
    END LOOP;
    IF relisted > 0 THEN
      RAISE NOTICE 'migrate-data: % hiddenFolders set through the new backend put back in the old shape', relisted;
    END IF;
    SELECT count(DISTINCT user_id) INTO users_changed FROM plimail_pref_changes;
    IF kept > 0 THEN
      RAISE NOTICE 'migrate-data: % value(s) changed since the conversion, left as they are', kept;
    END IF;
    IF gone > 0 THEN
      RAISE NOTICE 'migrate-data: % value(s) of users deleted since, skipped', gone;
    END IF;
  END IF;

  SELECT string_agg(key || ' ' || c, ', ' ORDER BY key) INTO summary
  FROM (SELECT key, count(*) AS c FROM plimail_pref_changes GROUP BY key) s;
  RAISE NOTICE 'migrate-data: preferences %: % user(s), % value(s)%', CASE mode WHEN 'apply' THEN
    CASE WHEN dry THEN 'to convert (dry run, nothing written)' ELSE 'converted' END
    ELSE CASE WHEN dry THEN 'to restore (dry run, nothing written)' ELSE 'restored' END END, users_changed, (SELECT count(*) FROM plimail_pref_changes),
    CASE WHEN summary IS NULL THEN '' ELSE ' (' || summary || ')' END;
END $$;

-- After the step (and resync-sequences.sql): the volumes again, compared. Raises on any difference, which
-- undoes the whole transaction. Returns every volume (metric, key, before, after) for the report.
CREATE OR REPLACE FUNCTION pg_temp.plimail_migrate_finish()
RETURNS TABLE (metric text, key text, before numeric, after numeric)
LANGUAGE plpgsql AS $f$
#variable_conflict use_column
DECLARE
  mode text := coalesce(current_setting('plimail.migrate_mode', true), '');
  dry boolean := coalesce(current_setting('plimail.dry_run', true), '') = 'on';
  bad text;
  nbad integer;
  sq record;
  cu record;
  col_max numeric;
  top numeric;
  nxt numeric;
  lagging text := '';
BEGIN
  IF to_regclass('pg_temp.plimail_volumes_after') IS NOT NULL THEN DROP TABLE pg_temp.plimail_volumes_after; END IF;
  CREATE TEMP TABLE plimail_volumes_after ON COMMIT DROP AS SELECT * FROM pg_temp.plimail_volumes();

  -- Row counts must not move at all; a sequence may only move forward.
  SELECT count(*), string_agg(format('%s %s: %s -> %s', d.metric, d.key, coalesce(d.b::text, 'absent'),
                                     coalesce(d.a::text, 'absent')), '; ' ORDER BY d.metric, d.key)
         FILTER (WHERE d.rn <= 20)
  INTO nbad, bad
  FROM (SELECT coalesce(x.metric, y.metric) AS metric, coalesce(x.key, y.key) AS key, x.n AS b, y.n AS a,
               row_number() OVER (ORDER BY coalesce(x.metric, y.metric), coalesce(x.key, y.key)) AS rn
        FROM plimail_volumes_before x
        FULL JOIN plimail_volumes_after y ON y.metric = x.metric AND y.key = x.key
        WHERE CASE WHEN coalesce(x.metric, y.metric) = 'sequence' THEN y.n IS NULL OR x.n IS NULL OR y.n < x.n
                   ELSE x.n IS DISTINCT FROM y.n END) d;
  IF nbad > 0 THEN
    RAISE EXCEPTION 'migrate-data: % volume(s) differ after the step, nothing was written: %', nbad, bad;
  END IF;

  -- Only the converted (or restored) keys of a user's preferences may differ.
  SELECT count(*), string_agg(p.id, ', ' ORDER BY p.id) FILTER (WHERE p.rn <= 20) INTO nbad, bad
  FROM (SELECT b.id, row_number() OVER (ORDER BY b.id) AS rn
        FROM plimail_prefs_before b
        LEFT JOIN users u ON u.id::text = b.id
        WHERE u.id IS NULL
           OR pg_temp.plimail_without(u.preferences,
                (SELECT array_agg(c.key) FROM plimail_pref_changes c WHERE c.user_id = b.id))
              IS DISTINCT FROM
              pg_temp.plimail_without(b.preferences,
                (SELECT array_agg(c.key) FROM plimail_pref_changes c WHERE c.user_id = b.id))) p;
  IF nbad > 0 THEN
    RAISE EXCEPTION 'migrate-data: preferences of % user(s) changed outside the converted keys, nothing was written: %',
      nbad, bad;
  END IF;

  IF mode = 'apply' AND to_regclass('public.users') IS NOT NULL AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'preferences') THEN
    -- A second run must find nothing to convert: every converted value is a fixed point. Checked on the
    -- conversion of what is stored, so a dry run (which writes nothing) checks it too.
    SELECT count(*), string_agg(DISTINCT e.key, ', ') INTO nbad, bad
    FROM users u,
         jsonb_each(CASE WHEN jsonb_typeof(u.preferences) = 'object' THEN u.preferences ELSE '{}' END) e,
         LATERAL (SELECT pg_temp.plimail_pref(e.key, e.value) AS c) x
    WHERE x.c IS NOT NULL AND pg_temp.plimail_pref(e.key, x.c) IS DISTINCT FROM x.c;
    IF nbad > 0 THEN
      RAISE EXCEPTION 'migrate-data: % converted value(s) would change on a second run (%): a bug, nothing was written',
        nbad, bad;
    END IF;
  END IF;

  -- Every sequence ahead of the rows it numbers (the pairs resync-sequences.sql found).
  IF mode = 'apply' AND to_regclass('pg_temp.plimail_seq_uses') IS NOT NULL THEN
    FOR sq IN SELECT DISTINCT u.seq, p.seqincrement FROM pg_temp.plimail_seq_uses u
              JOIN pg_sequence p ON p.seqrelid = to_regclass('public.' || quote_ident(u.seq))
              WHERE p.seqincrement > 0 ORDER BY u.seq LOOP
      top := NULL;
      FOR cu IN SELECT x.tbl, x.col FROM pg_temp.plimail_seq_uses x WHERE x.seq = sq.seq LOOP
        EXECUTE format('SELECT max(%I)::numeric FROM public.%I', cu.col, cu.tbl) INTO col_max;
        IF col_max IS NOT NULL AND (top IS NULL OR col_max > top) THEN top := col_max; END IF;
      END LOOP;
      EXECUTE format('SELECT CASE WHEN is_called THEN last_value + %s ELSE last_value END FROM public.%I',
                     sq.seqincrement, sq.seq) INTO nxt;
      IF top IS NOT NULL AND top >= nxt THEN
        lagging := lagging || CASE WHEN lagging = '' THEN '' ELSE ', ' END || format('%s (next %s, rows up to %s)', sq.seq, nxt, top);
      END IF;
    END LOOP;
    IF lagging <> '' AND NOT dry THEN
      RAISE EXCEPTION 'migrate-data: sequence(s) still behind their rows after the resync: %', lagging;
    END IF;
  END IF;

  RAISE NOTICE 'migrate-data: volumes checked: % table(s), % row(s), % sequence(s), no difference%',
    (SELECT count(*) FROM plimail_volumes_after v WHERE v.metric = 'rows'),
    (SELECT coalesce(sum(v.n), 0) FROM plimail_volumes_after v WHERE v.metric = 'rows'),
    (SELECT count(*) FROM plimail_volumes_after v WHERE v.metric = 'sequence'),
    CASE WHEN dry THEN ' (dry run: everything is rolled back)' ELSE '' END;

  RETURN QUERY
    SELECT coalesce(x.metric, y.metric), coalesce(x.key, y.key), x.n, y.n
    FROM plimail_volumes_before x FULL JOIN plimail_volumes_after y ON y.metric = x.metric AND y.key = x.key
    ORDER BY 1, 2;
END
$f$;
