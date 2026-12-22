-- Rollback of the inline images (migration 0086, specs/api/inline-images-jobs.md): puts every image back into the
-- stored bodies as a base64 `data:` URI, so an older image of the app, which does not know the references
-- `plimail-inline:<sha256>`, shows them. Run it with the new app stopped (a body stored by the new app after the
-- script ran would hold references again). Safe to stop and run again: a body without a reference is not touched.
-- Batches of 200 bodies, one commit per batch, each body locked only until its batch commits; needs PostgreSQL
-- 11+ and autocommit (psql's default; not inside BEGIN, not with psql -1):
--   docker compose exec -T db psql -U <user> -d <database> -v ON_ERROR_STOP=1 < apps/api/scripts/inline-images-restore.sql
-- A reference whose image is gone stays as it is, with a WARNING (the new app shows such a body as unresolved
-- and fetches it again; the old one would show a broken image). `mail_inline_images` is kept: the old app ignores
-- it, and a later upgrade needs no more than the start of the app. The last statement removes the conversion's
-- marker so that the new app converts the bodies again after that upgrade.
-- Postgres `encode(..., 'base64')` breaks lines every 76 characters; they are removed, to give back exactly
-- what the conversion took out.

DO $$
DECLARE
  last_id uuid := NULL;
  ids uuid[];
  r record;
  img record;
  h text;
  html text;
  bodies bigint := 0;
  images bigint := 0;
  missing bigint := 0;
BEGIN
  LOOP
    SELECT array_agg(id ORDER BY id) INTO ids
      FROM (SELECT id FROM messages WHERE last_id IS NULL OR id > last_id ORDER BY id LIMIT 200) s;
    EXIT WHEN ids IS NULL;
    FOR r IN
      SELECT id, body_html FROM messages
       WHERE id = ANY(ids) AND strpos(body_html, 'plimail-inline:') > 0
       ORDER BY id FOR NO KEY UPDATE
    LOOP
      html := r.body_html;
      FOR h IN SELECT DISTINCT m[1] FROM regexp_matches(r.body_html, 'plimail-inline:([0-9a-f]{64})', 'g') AS m LOOP
        SELECT type, content INTO img FROM mail_inline_images WHERE hash = decode(h, 'hex');
        IF FOUND THEN
          html := replace(html, 'plimail-inline:' || h,
                          'data:' || img.type || ';base64,' || replace(encode(img.content, 'base64'), E'\n', ''));
          images := images + 1;
        ELSE
          missing := missing + 1;
          RAISE WARNING 'inline images restore: image % of message % is not in mail_inline_images, reference kept', h, r.id;
        END IF;
      END LOOP;
      -- A reference a sender wrote was stored with one more `~`: one is taken off, as the readers do.
      html := regexp_replace(html, 'plimail-inline:~(~*[0-9a-f]{64})', 'plimail-inline:\1', 'g');
      IF html IS DISTINCT FROM r.body_html THEN
        UPDATE messages SET body_html = html WHERE id = r.id;
      END IF;
      bodies := bodies + 1;
    END LOOP;
    last_id := ids[array_upper(ids, 1)];
    COMMIT;
    RAISE NOTICE 'inline images restore: % bodies, % images so far', bodies, images;
  END LOOP;
  RAISE NOTICE 'inline images restore: done, % bodies, % images put back, % references without image', bodies, images, missing;
END $$;

DELETE FROM system_settings WHERE key = 'inline_images_backfill';
