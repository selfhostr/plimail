import { type RawBuilder, sql } from 'kysely';

/**
 * The cached counts of a folder, from its rows: what list totals and the old badges read, never proof of a sync.
 * `account` and `path` are SQL: values, or columns of the `folders` row being updated. Both counts leave out the rows
 * marked deleted, as the lists do; the unread one is written so that the partial index `idx_messages_list_unread`
 * (is_deleted = false AND is_read = false) answers it. A `FILTER` over the folder read every one of its rows.
 */
export function folderCounts(account: RawBuilder<unknown>, path: RawBuilder<unknown>) {
  const mine = sql`m.account_id = ${account} AND m.folder = ${path} AND m.is_deleted = false`;
  return {
    total_count: sql<number>`(SELECT count(*) FROM messages m WHERE ${mine})`,
    unread_count: sql<number>`(SELECT count(*) FROM messages m WHERE ${mine} AND m.is_read = false)`,
  };
}
