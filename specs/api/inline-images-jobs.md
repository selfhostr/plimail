# Inline images of stored bodies: background jobs and rollback

A stored body (`messages.body_html`) keeps each image once, in `mail_inline_images` (migration 0086, rules in the
header of `packages/mime/src/store/inlineImages.ts`); the body holds the reference `plimail-inline:<sha256 hex>`.
Three things outside the normal read and write path, all in `apps/api` and started from `main.ts`.

## Conversion of the existing bodies

`mail/inlineImagesBackfill.ts`. Starts 60 s after the app, one body in memory at a time, walked by primary key.
Candidates are chosen with `octet_length(body_html) > 2048` (no TOAST read), then one row at a time: read with its
md5, extract, check that expanding gives the original string exactly (otherwise the row stays, with a warning), save
the images, `UPDATE messages SET body_html = ... WHERE id = ... AND md5(body_html) = <md5 read>` in one transaction,
so a body stored meanwhile is never overwritten (the images saved for it are rolled back). Only `body_html`
changes: `plimail_sync_messages_upd` has no such column in its WHEN list, so no sync change and no client event.
A body that names an image already in the table is stored the new way: not touched, never escaped
(`alreadyCompact`). A body with reference-looking text but no image of the table is an old one in which a sender wrote
that text: `compactHtml` escapes it (one `~`), exactly once, as for a new body. `keepBodySettled` and this job both
write with a compare on the body they read, so whichever commits second finds the body changed and writes nothing.
A pause follows each row (40 ms plus 150 ms per MB of the body, at most 2 s). A body over 128 MB is left.

State is one `system_settings` row, `inline_images_backfill`: the cursor (written after each batch of 100) and,
once the walk reached the end without an error, `done_at`. A started walk continues from its cursor; a finished one
is never walked again, so a large body without image, or one that failed the check, costs one read in the life of
the instance and not one per start. A walk that met an error is not marked finished and restarts from the top at
the next start. One walk at a time over all processes: session advisory lock 7361204920 on the connection it holds.
An error on a row is logged and the walk goes on; ten in a row end it. One info line at the end gives rows
converted, bytes before and after, images, and the rows left with the reason.

## Removal of unused images

`mail/inlineImagesCleanup.ts`. First pass 15 minutes after the start, then every 24 hours; nothing before the
conversion is finished. An image is deleted only if `used_at` is older than 7 days and no body names it. Phase 1
reads the references of the bodies in batches of 200 (server side, only hashes come back) and keeps the images it
did not see; a failed batch or a stop of the app ends the pass with nothing deleted. Phase 2 is one `DELETE` per
5000 of those that decides alone: it repeats the `used_at` condition and looks at all bodies in its own snapshot, so
a body moved (delete and insert, or update, in one transaction) or copied during phase 1 into a part already read is
seen. A body stored after that snapshot saved its images, which sets `used_at`: the DELETE waits for that row and
then fails the condition. Session advisory lock 7361204921. Only `messages.body_html` is scanned, and only plain references (a `~` after the colon is text a sender wrote, not a name).

## Rollback

`apps/api/scripts/inline-images-restore.sql`, run with psql while the new app is stopped: puts every image back as a
base64 `data:` URI (newlines of `encode` removed; one `~` taken off a reference a sender wrote, as `expandInlineImages` does), 200 bodies per commit, and deletes the `inline_images_backfill`
row so a later upgrade converts again. A reference whose image is gone stays and is reported with a WARNING.
