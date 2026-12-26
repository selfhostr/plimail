// Folder management (specs/api/mail-actions.md#mailcreatefolder, #maildeletefolder, #mailrenamefolder,
// #mailemptyfolder). The server acts first; the database follows only after it succeeded.
import { folderCounts } from '@plimail/imap';
import { sql } from 'kysely';
import type { MailContext } from './context.ts';
import { mappingsOf, rolePaths } from './store.ts';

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
  // Its Promotions folder: nothing is filed until the person turns it on again, which makes a new one.
  await sql`UPDATE account_promotions SET mode = 'off', folder = NULL WHERE account_id = ${accountId} AND folder = ${path}`.execute(
    ctx.db,
  );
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
  await repathPreferences(ctx, accountId, oldPath, newPath, delimiter);
  // the folder (and its subtree) stays left out of the sync, or synced, under its new path
  await reloadSelection(ctx, accountId);
  return newPath;
}

export type FolderMoveRefusal = 'not_found' | 'protected' | 'into_itself' | 'exists' | 'no_hierarchy';

/** A move refused before anything reached the server, or by the engine for the same reasons. */
export class FolderMoveError extends Error {
  readonly status: 400 | 404 | 409;
  readonly code: FolderMoveRefusal;
  constructor(status: 400 | 404 | 409, code: FolderMoveRefusal, message: string) {
    super(message);
    this.name = 'FolderMoveError';
    this.status = status;
    this.code = code;
  }
}

const SPECIAL_USES = new Set([
  '\\inbox',
  '\\sent',
  '\\drafts',
  '\\trash',
  '\\junk',
  '\\archive',
  '\\all',
  '\\flagged',
]);
/** Stock names a client finds a special folder by, at the top level or right under INBOX. */
const STOCK_NAMES = new Set([
  'sent',
  'sent items',
  'sent messages',
  'drafts',
  'draft',
  'trash',
  'deleted',
  'deleted items',
  'deleted messages',
  'junk',
  'spam',
  'archive',
  'archives',
  'all mail',
]);

type FolderRow = { path: string; name: string; delimiter: string | null; special_use: string | null };

/** INBOX, and every folder the app or another client treats as a special one: never moved. */
async function protectedPaths(ctx: MailContext, accountId: string, rows: FolderRow[]): Promise<Set<string>> {
  const account = await ctx.db
    .selectFrom('email_accounts')
    .select('folder_mappings')
    .where('id', '=', accountId)
    .executeTakeFirst();
  const mappings = mappingsOf(account?.folder_mappings);
  const out = new Set<string>(Object.values(mappings).filter((p): p is string => typeof p === 'string'));
  for (const role of ['trash', 'drafts', 'spam', 'archive'] as const) {
    const [first] = await rolePaths(ctx.db, accountId, mappings, role);
    if (first) out.add(first);
  }
  for (const r of rows) {
    const top =
      r.path === r.name ||
      (!!r.delimiter && r.path.toUpperCase() === `INBOX${r.delimiter}${r.name}`.toUpperCase());
    if (
      r.path.toUpperCase() === 'INBOX' ||
      SPECIAL_USES.has((r.special_use ?? '').toLowerCase()) ||
      (top && STOCK_NAMES.has(r.name.toLowerCase()))
    )
      out.add(r.path);
  }
  return out;
}

/**
 * Where "the top" of the hierarchy is: nothing, or INBOX and its delimiter on a server that keeps every
 * folder under INBOX (Courier and some Dovecot setups refuse a folder beside INBOX).
 */
function rootPrefix(rows: FolderRow[], delimiter: string): string {
  const inbox = rows.find((r) => r.path.toUpperCase() === 'INBOX');
  const others = rows.filter((r) => r !== inbox);
  if (!inbox || others.length === 0) return '';
  const prefix = `${inbox.path}${delimiter}`;
  return others.every((r) => r.path.startsWith(prefix)) ? prefix : '';
}

/**
 * Moves a folder, with its subfolders, under `parentPath` (null: the top of the hierarchy) with one IMAP
 * RENAME, then repaths the database as a rename does. Every refusal is a FolderMoveError, before any IMAP
 * command; the engine checks the server's own list again.
 */
export async function moveFolder(
  ctx: MailContext,
  accountId: string,
  path: string,
  parentPath: string | null,
): Promise<string> {
  const rows: FolderRow[] = await ctx.db
    .selectFrom('folders')
    .select(['path', 'name', 'delimiter', 'special_use'])
    .where('account_id', '=', accountId)
    .execute();
  const source = rows.find((r) => r.path === path);
  if (!source) throw new FolderMoveError(404, 'not_found', 'Folder not found');
  const parent = parentPath === null ? null : rows.find((r) => r.path === parentPath);
  if (parentPath !== null && !parent)
    throw new FolderMoveError(404, 'not_found', 'Destination folder not found');
  const delimiter = source.delimiter || parent?.delimiter || '';
  const isUnder = (p: string, of: string) => p === of || (!!delimiter && p.startsWith(`${of}${delimiter}`));
  const guarded = await protectedPaths(ctx, accountId, rows);
  if (rows.some((r) => isUnder(r.path, path) && guarded.has(r.path)))
    throw new FolderMoveError(
      400,
      'protected',
      guarded.has(path)
        ? 'This folder cannot be moved'
        : 'This folder holds a special folder and cannot be moved',
    );
  if (parentPath !== null && isUnder(parentPath, path))
    throw new FolderMoveError(
      400,
      'into_itself',
      'A folder cannot be moved into itself or one of its subfolders',
    );
  if (!delimiter) {
    if (parentPath === null) return path;
    throw new FolderMoveError(400, 'no_hierarchy', 'This server has no subfolders');
  }
  const cut = path.lastIndexOf(delimiter);
  const leaf = cut >= 0 ? path.slice(cut + delimiter.length) : path;
  const newPath = `${parentPath === null ? rootPrefix(rows, delimiter) : `${parentPath}${delimiter}`}${leaf}`;
  if (newPath === path) return path;
  if (newPath.toUpperCase() === 'INBOX' || rows.some((r) => r.path === newPath))
    throw new FolderMoveError(409, 'exists', 'A folder with this name already exists there');
  try {
    await ctx.ops.renameFolder(accountId, path, newPath);
  } catch (err) {
    // The same checks, made by the engine against the server's own LIST: the cached rows were behind.
    const code = (err as { code?: unknown } | null)?.code;
    if (code === 'exists')
      throw new FolderMoveError(409, 'exists', 'A folder with this name already exists there');
    if (code === 'into_itself')
      throw new FolderMoveError(
        400,
        'into_itself',
        'A folder cannot be moved into itself or one of its subfolders',
      );
    throw err;
  }
  await retryOnConflict(() => repath(ctx, accountId, path, newPath, leaf, delimiter));
  await repathPreferences(ctx, accountId, path, newPath, delimiter);
  await reloadSelection(ctx, accountId);
  return newPath;
}

/** The preferences that name folders as `accountId:path` (or the older `{ [accountId]: path[] }`). */
const FOLDER_PREFERENCES = ['favoriteFolders', 'hiddenFolders'] as const;

/**
 * `value` with every path of the account at `oldPath` or below it moved under `newPath`; a key that would
 * appear twice is kept once, where it first was. Any other shape or key is left as it is.
 */
export function repathFolderKeys(
  value: unknown,
  accountId: string,
  oldPath: string,
  newPath: string,
  delimiter: string,
): unknown {
  const repath = (p: string) =>
    p === oldPath
      ? newPath
      : delimiter && p.startsWith(`${oldPath}${delimiter}`)
        ? newPath + p.slice(oldPath.length)
        : p;
  if (Array.isArray(value)) {
    const prefix = `${accountId}:`;
    const mapped = value.map((k) =>
      typeof k === 'string' && k.startsWith(prefix) ? prefix + repath(k.slice(prefix.length)) : k,
    );
    return mapped.filter((k, i) => typeof k !== 'string' || mapped.indexOf(k) === i);
  }
  if (value === null || typeof value !== 'object') return value;
  const paths = (value as Record<string, unknown>)[accountId];
  if (!Array.isArray(paths)) return value;
  const mapped = paths.map((p) => (typeof p === 'string' ? repath(p) : p));
  return {
    ...value,
    [accountId]: mapped.filter((p, i) => typeof p !== 'string' || mapped.indexOf(p) === i),
  };
}

/** The owner's starred and hidden folders follow a renamed or moved folder (and its subtree). */
async function repathPreferences(
  ctx: MailContext,
  accountId: string,
  oldPath: string,
  newPath: string,
  delimiter: string,
): Promise<void> {
  await ctx.db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ id: string; preferences: Record<string, unknown> | null }>`
      SELECT u.id, u.preferences FROM users u JOIN email_accounts a ON a.user_id = u.id
      WHERE a.id = ${accountId} FOR UPDATE OF u`.execute(trx);
    for (const user of rows) {
      const prefs = user.preferences ?? {};
      const patch: Record<string, unknown> = {};
      for (const key of FOLDER_PREFERENCES) {
        if (!(key in prefs)) continue;
        const next = repathFolderKeys(prefs[key], accountId, oldPath, newPath, delimiter);
        if (JSON.stringify(next) !== JSON.stringify(prefs[key])) patch[key] = next;
      }
      if (Object.keys(patch).length === 0) continue;
      await sql`UPDATE users SET preferences = COALESCE(preferences, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb
        WHERE id = ${user.id}`.execute(trx);
    }
  });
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
  await sql`UPDATE account_promotions SET folder = ${renamed('folder')} WHERE account_id = ${accountId} AND ${moved('folder')}`.execute(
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
      await ctx.db
        .updateTable('folders')
        .set(folderCounts(sql`${accountId}`, sql`${path}`))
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
  for (const m of header.matchAll(/<([^<>]+)>/g)) {
    const value = (m[1] ?? '').trim();
    if (!url && /^https:\/\//i.test(value)) url = value;
    if (!mailto && /^mailto:/i.test(value)) mailto = value;
  }
  return { url, mailto };
}
