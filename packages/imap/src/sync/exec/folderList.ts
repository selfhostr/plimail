// Folder list sync (SPEC rule 48): LIST, upsert every mailbox, prune what the server no longer has.

import type { Database } from '@plimail/core';
import type { ListResponse } from 'imapflow';
import { sql } from 'kysely';
import { forceClose } from '../../conn/connect.ts';
import { defaultTimings } from '../../conn/constants.ts';
import { TimeoutError } from '../../conn/errors.ts';
import { withTimeout } from '../../conn/pool.ts';
import { ws } from '../../events/index.ts';
import { type FolderEntry, type FolderRoles, parseFolderMappings, resolveFolderRoles } from './roles.ts';
import type { SyncDeps } from './types.ts';

export type FolderListResult = {
  folders: FolderEntry[];
  /** Paths whose rows and cached messages were deleted. */
  pruned: string[];
  /** A folder appeared, went or changed its name, delimiter, role or selectability. */
  changed: boolean;
  roles: FolderRoles;
};

export function folderEntry(
  m: Pick<ListResponse, 'path' | 'name' | 'delimiter' | 'specialUse' | 'flags'>,
): FolderEntry {
  return {
    path: m.path,
    name: m.name,
    delimiter: m.delimiter || null,
    specialUse: m.specialUse ?? null,
    noSelect: m.flags.has('\\Noselect') || m.flags.has('\\NonExistent'),
  };
}

/** The folders the server listed, plus INBOX when the LIST left it out. */
export function withInbox(listed: readonly FolderEntry[]): FolderEntry[] {
  if (listed.some((f) => f.path === 'INBOX')) return [...listed];
  return [
    ...listed,
    {
      path: 'INBOX',
      name: 'INBOX',
      delimiter: listed[0]?.delimiter ?? '/',
      specialUse: null,
      noSelect: false,
    },
  ];
}

export async function loadFolderRoles(db: Database, accountId: string): Promise<FolderRoles> {
  const [rows, account] = await Promise.all([
    db
      .selectFrom('folders')
      .select(['path', 'name', 'delimiter', 'special_use', 'no_select'])
      .where('account_id', '=', accountId)
      .execute(),
    db.selectFrom('email_accounts').select('folder_mappings').where('id', '=', accountId).executeTakeFirst(),
  ]);
  const folders = rows.map(
    (r): FolderEntry => ({
      path: r.path,
      name: r.name,
      delimiter: r.delimiter,
      specialUse: r.special_use,
      noSelect: r.no_select,
    }),
  );
  return resolveFolderRoles(folders, parseFolderMappings(account?.folder_mappings));
}

const sameEntry = (a: FolderEntry, b: FolderEntry): boolean =>
  a.name === b.name &&
  a.delimiter === b.delimiter &&
  a.specialUse === b.specialUse &&
  a.noSelect === b.noSelect;

/**
 * Writes the LIST to `folders`. An empty LIST prunes nothing: a server that answers nothing has
 * not deleted every folder. INBOX is never pruned.
 */
export async function storeFolderList(
  db: Database,
  accountId: string,
  listed: readonly FolderEntry[],
): Promise<{ pruned: string[]; changed: boolean; first: boolean }> {
  const folders = withInbox(listed);
  return db.transaction().execute(async (tx) => {
    const before = new Map(
      (
        await tx
          .selectFrom('folders')
          .select(['path', 'name', 'delimiter', 'special_use', 'no_select'])
          .where('account_id', '=', accountId)
          .execute()
      ).map((r) => [
        r.path,
        {
          path: r.path,
          name: r.name,
          delimiter: r.delimiter,
          specialUse: r.special_use,
          noSelect: r.no_select,
        },
      ]),
    );
    const differs = folders.some((f) => {
      const was = before.get(f.path);
      return !was || !sameEntry(was, f);
    });
    await tx
      .insertInto('folders')
      .values(
        folders.map((f) => ({
          account_id: accountId,
          path: f.path,
          name: f.name,
          delimiter: f.delimiter,
          special_use: f.specialUse,
          no_select: f.noSelect,
        })),
      )
      .onConflict((oc) =>
        oc.columns(['account_id', 'path']).doUpdateSet({
          name: sql`excluded.name`,
          delimiter: sql`excluded.delimiter`,
          special_use: sql`excluded.special_use`,
          no_select: sql`excluded.no_select`,
          updated_at: sql`now()`,
        }),
      )
      .execute();
    const first = before.size === 0;
    if (listed.length === 0) return { pruned: [], changed: differs, first };

    const keep = folders.map((f) => f.path);
    const gone = await tx
      .deleteFrom('folders')
      .where('account_id', '=', accountId)
      .where('path', '<>', 'INBOX')
      .where('path', '<>', sql<string>`ALL(${keep}::text[])`)
      .returning('path')
      .execute();
    const pruned = gone.map((g) => g.path);
    if (pruned.length > 0) {
      await tx
        .deleteFrom('messages')
        .where('account_id', '=', accountId)
        .where('folder', '=', sql<string>`ANY(${pruned}::text[])`)
        .execute();
      await tx
        .deleteFrom('unfetchable_uids')
        .where('account_id', '=', accountId)
        .where('folder', '=', sql<string>`ANY(${pruned}::text[])`)
        .execute();
    }
    return { pruned, changed: differs || pruned.length > 0, first };
  });
}

/** Errors are logged and answered with null, as the old engine did: the next run tries again. */
export async function syncFolderList(deps: SyncDeps, accountId: string): Promise<FolderListResult | null> {
  try {
    const list = await deps.withClient(accountId, async (client) => {
      try {
        return await withTimeout(
          client.list(),
          deps.folderListTimeoutMs ?? defaultTimings.folderListTimeoutMs,
          'IMAP folder list timed out',
        );
      } catch (err) {
        // never reused with a command in flight (INV-18)
        if (err instanceof TimeoutError) forceClose(client);
        throw err;
      }
    });
    const listed = list.map(folderEntry);
    const { pruned, changed, first } = await storeFolderList(deps.db, accountId, listed);
    if (pruned.length > 0)
      deps.log.warn({ accountId, pruned }, 'folder list: folders gone from the server, cache dropped');
    const roles = await loadFolderRoles(deps.db, accountId);
    // The frontend refetches the folders on it: a LIST that changed nothing is not news. Neither is a
    // new account's first LIST, which the old engine did not announce either: the frontend loads that
    // account's folders when it shows them, and `folder_counts` refreshes a list it already loaded.
    if (changed && !first) deps.emit(accountId, ws.foldersSynced(accountId));
    return { folders: withInbox(listed), pruned, changed, roles };
  } catch (err) {
    deps.log.warn({ err, accountId }, 'folder list sync failed');
    return null;
  }
}
