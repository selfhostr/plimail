# Inline images of stored bodies: background jobs and rollback

A stored body (`messages.body_html`) keeps each image once, in `mail_inline_images` (migration 0086, rules in the
header of `packages/mime/src/store/inlineImages.ts`). A body with images taken out STARTS with the marker
`<!--plimail-inline:1-->`; only inside such a body is `plimail-inline:<sha256 hex>` a reference. An unmarked body is
whole, whatever it says. Three things outside the normal read and write path, all in `apps/api`, started from
`main.ts`. The jobs only touch `messages.body_html`: no other table holds a stored body or a reference (a test lists
the columns that look like one).

## Conversion of the existing bodies

`mail/inlineImagesBackfill.ts`. Starts 60 s after the app, one body in memory at a time, walked by primary key.
Candidates are unmarked bodies with `octet_length(body_html) > 2048` (no TOAST read). One row: read with its md5,
`compactHtml`, check that `expandInlineImages` gives the original string exactly (otherwise the row stays, with a
warning), save the images (`saveInlineImages`, each statement committed alone, before the row is written, so a live
store of the same logo never waits for this job), then `UPDATE messages SET body_html = ... WHERE id = ... AND
md5(body_html) = <md5 read>` with a lock wait of 3 s. A body stored meanwhile is never overwritten; the images saved
for it stay and are removed by the cleanup after 7 days. Only `body_html` changes: `plimail_sync_messages_upd` has no
such column in its WHEN list, so no sync change and no client event. `keepBodySettled` writes with the same kind of
compare: whoever commits second finds the body changed and writes nothing.
A pause follows each row (40 ms plus 150 ms per MB of the body, at most 2 s). A body over 32 MB is left. Bodies
`compactHtml` leaves whole on purpose (nothing to take out, hidden references, too large) count as done.

State is one `system_settings` row, `inline_images_backfill`: the cursor (after each batch of 100), `done_at` once the
walk reached the end, `retry` (ids), `skipped` (ids), `trying`. A started walk continues from its cursor; a finished
one is not walked again. A body over 1 MB is written as `trying` before it is read: a process killed on it (memory)
skips it at the next start (`skipped`, logged, never tried again). A row that is locked for the whole wait, or fails,
is tried again at the end of the pass, then goes to `retry`; every start tries the `retry` ids again, until they pass.
The walk is marked done anyway, or one bad row would switch the cleanup off for ever. One walk at a time over all
processes: session advisory lock 7361204920. An error on a row is logged and the walk goes on; ten in a row end it.
One info line at the end: rows converted, bytes before and after, images, rows left and why, and how many remain
to retry.

## Removal of unused images

`mail/inlineImagesCleanup.ts`. First pass 15 minutes after the start, then every 24 hours; nothing (a log line says
so) before the conversion is marked done. An image is deleted only if `used_at` is older than 7 days and no marked
body names it. Phase 1 reads the references of the bodies in batches of 200 (server side, only hashes come back)
and keeps the images it did not see; a failed batch or a stop of the app ends the pass with nothing deleted. Phase 2
is one `DELETE` per 5000 of those that decides alone: it repeats the `used_at` condition and finds the references
of all marked bodies once (a materialized CTE, then `NOT EXISTS`; a `NOT IN` is not hashed past a few thousand
bodies and took 149 s at 60 000), in its own snapshot, so a body moved (delete and insert, or update, in one
transaction) or copied during phase 1 into a part already read is seen. A body stored after that snapshot saved its
images first, which moves `used_at`: the DELETE waits for that row and then fails the condition. Session advisory
lock 7361204921.

## Rollback

`apps/api/scripts/inline-images-restore.sql`, run with psql while the new app is stopped. It is a condition of going
back to an image without these changes: that image reads a compact body as it is, opens a draft without its images and
saves it so, for good. Drafts live in `messages` like every other body, and `messages.body_html` is the only column
that holds a compact body. Drafts (flag `\Draft`) are restored first, then every other marked body, in one UPDATE
each: images back as `data:` URIs (newlines of `encode` removed), one `~` taken off the text a sender wrote, marker
removed. A second run, or one after an interruption, finds only the bodies not done. 200 bodies per commit. A body
whose image is gone gets `body_html` and `body_text` NULL, which the old app counts as never fetched and fetches
again; if the server cannot give it back (`unfetchable_uids`), the body is kept and the image becomes `data:,`. A
body that fails is warned about and left marked. The check that follows counts the bodies still marked and raises
an error if any remains (psql, with `ON_ERROR_STOP`, stops there and the next statement does not run). The last
statement deletes the `inline_images_backfill` row, so a later upgrade converts again.

### Order of operations

Going forward (upgrade): deploy the new image (migration 0086 runs at start); the conversion starts 60 s later and
runs for about a quarter of an hour per 20 000 messages. Watch for the log line `the stored bodies were converted`;
the cleanup does nothing before it. To stop the conversion: stop the app (it ends at the next row and keeps its
cursor), or leave it, it is safe at any time; to keep it from running, there is no switch: stop the app.

Going back: 1. stop the app (every process). 2. `psql -v ON_ERROR_STOP=1 < apps/api/scripts/inline-images-restore.sql`,
and read the last NOTICE lines: 0 bodies still marked (the script errors out otherwise: run it again). 3. start the
old image. Do not start it before the check passed. `mail_inline_images` can stay.
