// Folder management (specs/api/mail-actions.md#mailcreatefolder, #maildeletefolder, #mailrenamefolder,
// #mailemptyfolder). The server acts first; the database follows only after it succeeded.
import { sql } from 'kysely';
import type { MailContext } from './context.ts';

/** The account's usual hierarchy delimiter, `/` when it has no folder yet. */
async function delimiterOf(ctx: MailContext, accountId: string): Promise<string> {
  const { rows } = await sql<{ delimiter: string }>`
    SELECT delimiter FROM folders WHERE account_id = ${accountId} AND delimiter IS NOT NULL
    GROUP BY delimiter ORDER BY count(*) DESC LIMIT 1`.execute(ctx.db);
  return rows[0]?.delimiter ?? '/';
}

export async function createFolder(
  ctx: MailContext,
  accountId: string,
  name: string,
  parentPath: string | null,
): Promise<string> {
  const delimiter = await delimiterOf(ctx, accountId);
  const segments = name.split('/').filter((s) => s !== '');
  // Levels joined with "/", as the old backend did: the engine splits on "/" and on the server's own
  // delimiter and joins them with the latter, so the stored delimiter (maybe none yet) never shapes the path.
  const wanted = [...(parentPath ? [parentPath] : []), ...segments].join('/');
  const path = await ctx.ops.createFolder(accountId, wanted);
  const leaf = segments[segments.length - 1] ?? name;
  await sql`INSERT INTO folders (account_id, name, path, delimiter) VALUES (${accountId}, ${leaf}, ${path}, ${delimiter})
    ON CONFLICT (account_id, path) DO NOTHING`.execute(ctx.db);
  return path;
}

export async function deleteFolder(ctx: MailContext, accountId: string, path: string): Promise<void> {
  await ctx.ops.deleteFolder(accountId, path);
  await ctx.db
    .deleteFrom('messages')
    .where('account_id', '=', accountId)
    .where('folder', '=', path)
    .execute();
  await ctx.db.deleteFrom('folders').where('account_id', '=', accountId).where('path', '=', path).execute();
  // A folder made later under the same path is a new folder: synced, as any new one.
  const dropped =
    await sql`DELETE FROM folder_sync_exclusions WHERE account_id = ${accountId} AND path = ${path}`.execute(
      ctx.db,
    );
  if (Number(dropped.numAffectedRows ?? 0) > 0) await reloadSelection(ctx, accountId);
}

/** The engine reads the folder sync choice again; a failure only costs a sync until the account restarts. */
async function reloadSelection(ctx: MailContext, accountId: string): Promise<void> {
  await ctx.ops.reloadSyncSelection(accountId).catch((err: unknown) => {
    ctx.log.warn({ err, accountId }, 'engine did not take the folder sync selection');
  });
}

/** `oldPath` with its last segment replaced by `newName`. */
export async function renameFolder(ctx: MailContext, accountId: string, oldPath: string, newName: string) {
  if (oldPath.toUpperCase() === 'INBOX') throw new Error('INBOX cannot be renamed');
  const row = await ctx.db
    .selectFrom('folders')
    .select('delimiter')
    .where('account_id', '=', accountId)
    .where('path', '=', oldPath)
    .executeTakeFirst();
  const delimiter = row?.delimiter || '/';
  const cut = oldPath.lastIndexOf(delimiter);
  const newPath = cut >= 0 ? `${oldPath.slice(0, cut + delimiter.length)}${newName}` : newName;
  if (newPath === oldPath) return newPath;
  await ctx.ops.renameFolder(accountId, oldPath, newPath);
  // The engine's folder sync sees the rename on the server too, and files the new path in a
  // transaction of its own: a statement below can deadlock with it, or meet its new row. Each pass
  // starts from what the sync committed, so trying again converges.
  await retryOnConflict(() => repath(ctx, accountId, oldPath, newPath, newName, delimiter));
  // the folder (and its subtree) stays left out of the sync, or synced, under its new path
  await reloadSelection(ctx, accountId);
  return newPath;
}

/** The database side of a rename: the folder and its subtree, their messages and snoozes. */
async function repath(
  ctx: MailContext,
  accountId: string,
  oldPath: string,
  newPath: string,
  newName: string,
  delimiter: string,
): Promise<void> {
  // The folder and its subtree. Rows a racing sync already filed under the new paths win.
  const prefix = `${oldPath}${delimiter}`;
  const moved = (col: string) =>
    sql`(${sql.ref(col)} = ${oldPath} OR starts_with(${sql.ref(col)}, ${prefix}))`;
  // SQL character length, not the UTF-16 length of JS: an emoji in the path counts one, as in substr.
  const renamed = (col: string) => sql`${newPath} || substr(${sql.ref(col)}, length(${oldPath}::text) + 1)`;
  await sql`DELETE FROM messages o WHERE o.account_id = ${accountId} AND ${moved('o.folder')}
    AND EXISTS (SELECT 1 FROM messages n WHERE n.account_id = o.account_id AND n.uid = o.uid
      AND n.folder = ${renamed('o.folder')})`.execute(ctx.db);
  await sql`UPDATE messages SET folder = ${renamed('folder')} WHERE account_id = ${accountId} AND ${moved('folder')}`.execute(
    ctx.db,
  );
  await sql`DELETE FROM folders o WHERE o.account_id = ${accountId} AND ${moved('o.path')}
    AND EXISTS (SELECT 1 FROM folders n WHERE n.account_id = o.account_id AND n.path = ${renamed('o.path')})`.execute(
    ctx.db,
  );
  await sql`UPDATE folders SET path = ${renamed('path')} WHERE account_id = ${accountId} AND ${moved('path')}`.execute(
    ctx.db,
  );
  await sql`UPDATE folders SET name = ${newName} WHERE account_id = ${accountId} AND path = ${newPath}`.execute(
    ctx.db,
  );
  // The choice of synced folders follows the folder; a row already at the new path wins.
  await sql`DELETE FROM folder_sync_exclusions o WHERE o.account_id = ${accountId} AND ${moved('o.path')}
    AND EXISTS (SELECT 1 FROM folder_sync_exclusions n WHERE n.account_id = o.account_id
      AND n.path = ${renamed('o.path')})`.execute(ctx.db);
  await sql`UPDATE folder_sync_exclusions SET path = ${renamed('path')} WHERE account_id = ${accountId} AND ${moved('path')}`.execute(
    ctx.db,
  );
  await sql`UPDATE snoozed_messages SET snoozed_folder = ${renamed('snoozed_folder')}
    WHERE account_id = ${accountId} AND ${moved('snoozed_folder')}`.execute(ctx.db);
  // The folders the account notifies about (a row only when the list was ever set): same rewrite, kept in
  // order, without a duplicate when a racing sync already filed the new path.
  await sql`UPDATE account_notification_folders SET folders = ARRAY(
      SELECT f FROM (
        SELECT CASE WHEN ${moved('u.f')} THEN ${renamed('u.f')} ELSE u.f END AS f, min(u.i) AS i
        FROM unnest(folders) WITH ORDINALITY AS u(f, i) GROUP BY 1
      ) t ORDER BY i)
    WHERE account_id = ${accountId}
      AND EXISTS (SELECT 1 FROM unnest(folders) AS u(f) WHERE ${moved('u.f')})`.execute(ctx.db);
  await sql`UPDATE snoozed_messages SET original_folder = ${renamed('original_folder')}
    WHERE account_id = ${accountId} AND ${moved('original_folder')}`.execute(ctx.db);
}

/** Postgres codes a concurrent writer causes: deadlock, serialization failure, unique violation. */
const CONFLICTS = new Set(['40P01', '40001', '23505']);

/**
 * Runs `work` again (up to `attempts` times in all) while it fails on a conflict with a concurrent
 * writer; any other error, or the last conflict, is thrown.
 */
export async function retryOnConflict<T>(work: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await work();
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (i >= attempts || typeof code !== 'string' || !CONFLICTS.has(code)) throw err;
      await new Promise((r) => setTimeout(r, 20 * i));
    }
  }
}

/** Starts emptying a folder; false when it is already being emptied (INV-03). */
export function emptyFolder(ctx: MailContext, userId: string, accountId: string, path: string): boolean {
  const key = `${accountId}\u0000${path}`;
  if (ctx.runtime.emptying.has(key)) return false;
  ctx.runtime.emptying.add(key);
  ctx.runtime.background(ctx.log, 'empty folder', async () => {
    try {
      // The highest UID known before the server empties the folder: a mail that arrives (and is synced)
      // while the folder is being emptied has a higher UID, is not expunged, and must keep its row.
      const seen = await ctx.db
        .selectFrom('messages')
        .select((eb) => eb.fn.max('uid').as('max'))
        .where('account_id', '=', accountId)
        .where('folder', '=', path)
        .executeTakeFirst();
      await ctx.ops.emptyFolder(accountId, path);
      if (seen?.max != null) {
        await ctx.db
          .deleteFrom('messages')
          .where('account_id', '=', accountId)
          .where('folder', '=', path)
          .where('uid', '<=', seen.max)
          .execute();
      }
      // The cached counts follow what is left (usually nothing), counted as the sync counts them.
      const mine = sql`m.account_id = ${accountId} AND m.folder = ${path}`;
      await ctx.db
        .updateTable('folders')
        .set({
          total_count: sql<number>`(SELECT count(*) FROM messages m WHERE ${mine} AND NOT m.is_deleted)`,
          unread_count: sql<number>`(SELECT count(*) FILTER (WHERE m.is_read = false) FROM messages m WHERE ${mine})`,
        })
        .where('account_id', '=', accountId)
        .where('path', '=', path)
        .execute();
      ctx.notify(userId, { type: 'folder_emptied', accountId, folder: path, ok: true });
      ctx.notify(userId, { type: 'sync_complete', accountId });
    } catch (err) {
      ctx.log.warn({ err, accountId }, 'empty folder failed; rows left for the next sync');
      ctx.notify(userId, { type: 'folder_emptied', accountId, folder: path, ok: false });
    } finally {
      ctx.runtime.emptying.delete(key);
    }
  });
  return true;
}

/** `List-Unsubscribe`: the first https link and the first mailto, as written between angle brackets. */
export function parseListUnsubscribe(header: string): { url: string | null; mailto: string | null } {
  let url: string | null = null;
  let mailto: string | null = null;
  for (const m of header.matchAll(/<([^>]+)>/g)) {
    const value = (m[1] ?? '').trim();
    if (!url && /^https:\/\//i.test(value)) url = value;
    if (!mailto && /^mailto:/i.test(value)) mailto = value;
  }
  return { url, mailto };
}
