-- Rollback of the inline images (migration 0086, specs/api/inline-images-jobs.md): puts every image back into the
-- stored bodies as a base64 `data:` URI, so an older image of the app, which does not know the references
-- `plimail-inline:<sha256>`, shows them. Run it with the new app stopped (a body stored by the new app after the
-- script ran would be compact again). Only the bodies that start with the marker `<!--plimail-inline:1-->` are
-- touched, and in ONE update per body: images back, the `~` a sender's text was given taken off, marker removed.
-- So a second run, or a run after an interruption, finds nothing it has done already, and changes nothing.
-- Drafts (flag \Draft, stored in `messages` like every body) are restored first: the old app opens a compact draft
-- without its images and saves it so, for good. `messages.body_html` is the only column that holds a compact body.
-- A final check counts the bodies still marked and raises an error if there is one (psql stops there with
-- ON_ERROR_STOP, and the marker row below is NOT removed): do not start the old image before it passes.
-- Each body loses exactly one marker per run: the ids restored in the first phase are not looked at in the second
-- (a draft the user wrote that starts with the marker itself is stored with a second one; see inlineImages.ts). A
-- second run cannot tell such a body from a compact one and takes its marker off: that case, a user's own text that
-- is exactly our comment, is not protected across runs, and the final check below counts it as marked.
-- Batches of 200 bodies, one commit per batch, each body locked only until its batch commits; needs PostgreSQL
-- 11+ and autocommit (psql's default; not inside BEGIN, not with psql -1):
--   docker compose exec -T db psql -U <user> -d <database> -v ON_ERROR_STOP=1 < apps/api/scripts/inline-images-restore.sql
-- A body whose image is gone from `mail_inline_images`:
--   - normally body_html and body_text are set to NULL: the old app counts the message as never fetched and
--     fetches it again from the server when it is opened (and the body indexer fills it);
--   - if the server cannot give it back (a row of `unfetchable_uids`), the body is kept and each missing image
--     becomes `data:,` (an empty image), as the new app shows it.
-- A body that fails (any error) is warned about, left as it was (still marked), and the script goes on; the
-- count of those is printed at the end. Run the script again after fixing the cause.
-- `mail_inline_images` is kept: the old app ignores it. The last statement removes the conversion's marker row so
-- that the new app converts the bodies again after a later upgrade.
-- Postgres `encode(..., 'base64')` breaks lines every 76 characters; they are removed, to give back exactly
-- what the conversion took out.

DO $$
DECLARE
  mark constant text := '<!--plimail-inline:1-->';
  last_id uuid := NULL;
  ids uuid[];
  r record;
  img record;
  h text;
  html text;
  absent text[];
  bodies bigint := 0;
  images bigint := 0;
  refetch bigint := 0;
  blanked bigint := 0;
  failed bigint := 0;
  phase int;
  done uuid[] := ARRAY[]::uuid[];
BEGIN
  FOR phase IN 1..2 LOOP
  last_id := NULL;
  LOOP
    SELECT array_agg(id ORDER BY id) INTO ids
      FROM (SELECT id FROM messages WHERE last_id IS NULL OR id > last_id ORDER BY id LIMIT 200) s;
    EXIT WHEN ids IS NULL;
    FOR r IN
      SELECT id, account_id, folder, uid, body_html FROM messages
       WHERE id = ANY(ids) AND starts_with(body_html, mark)
         AND NOT (id = ANY(done))
         AND (phase = 2 OR flags @> '["\\Draft"]'::jsonb)
       ORDER BY id FOR NO KEY UPDATE
    LOOP
      BEGIN
        html := substr(r.body_html, length(mark) + 1);
        absent := ARRAY[]::text[];
        FOR h IN SELECT DISTINCT m[1] FROM regexp_matches(html, 'plimail-inline:([0-9a-f]{64})', 'g') AS m LOOP
          SELECT type, content INTO img FROM mail_inline_images WHERE hash = decode(h, 'hex');
          IF FOUND THEN
            html := replace(html, 'plimail-inline:' || h,
                            'data:' || img.type || ';base64,' || replace(encode(img.content, 'base64'), E'\n', ''));
            images := images + 1;
          ELSE
            absent := absent || h;
          END IF;
        END LOOP;
        -- A reference a sender wrote was stored with one more `~`: one is taken off, as the readers do.
        html := regexp_replace(html, 'plimail-inline:~(~*[0-9a-f]{64})', 'plimail-inline:\1', 'g');
        IF cardinality(absent) = 0 THEN
          UPDATE messages SET body_html = html WHERE id = r.id;
        ELSIF EXISTS (SELECT 1 FROM unfetchable_uids u
                       WHERE u.account_id = r.account_id AND u.folder = r.folder AND u.uid = r.uid) THEN
          FOREACH h IN ARRAY absent LOOP
            html := replace(html, 'plimail-inline:' || h, 'data:,');
          END LOOP;
          UPDATE messages SET body_html = html WHERE id = r.id;
          blanked := blanked + 1;
          RAISE WARNING 'inline images restore: message % cannot be fetched again, % missing image(s) left empty', r.id, cardinality(absent);
        ELSE
          UPDATE messages SET body_html = NULL, body_text = NULL WHERE id = r.id;
          refetch := refetch + 1;
        END IF;
        bodies := bodies + 1;
        done := done || r.id;
      EXCEPTION WHEN OTHERS THEN
        failed := failed + 1;
        RAISE WARNING 'inline images restore: message % left as it was: %', r.id, SQLERRM;
      END;
    END LOOP;
    last_id := ids[array_upper(ids, 1)];
    COMMIT;
    RAISE NOTICE 'inline images restore: phase %, % bodies, % images so far', phase, bodies, images;
  END LOOP;
  END LOOP;
  RAISE NOTICE 'inline images restore: done, % bodies, % images put back, % bodies to be fetched again by the old app, % kept with an empty image, % FAILED (run the script again)', bodies, images, refetch, blanked, failed;
END $$;

-- The check: nothing marked may remain. An exception here stops psql (ON_ERROR_STOP) before the marker row goes.
DO $$
DECLARE
  marked bigint;
  drafts bigint;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE flags @> '["\\Draft"]'::jsonb) INTO marked, drafts
    FROM messages WHERE starts_with(body_html, '<!--plimail-inline:1-->');
  RAISE NOTICE 'inline images restore: check: % bodies still marked (% of them drafts)', marked, drafts;
  IF marked > 0 THEN
    RAISE EXCEPTION 'inline images restore: % bodies are still marked, do not start the old image; run the script again', marked;
  END IF;
END $$;

DELETE FROM system_settings WHERE key = 'inline_images_backfill';
