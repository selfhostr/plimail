import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';
import type { FolderState, StatusSample } from './rules.ts';

/** What the scheduler needs from storage. Tests use a fake; `createStatusStore` is the real one. */
export interface StatusStore {
  /** Selectable folders of an account. */
  listSelectable(accountId: string): Promise<FolderState[]>;
  /** Allocated BEFORE the network call, so a slower, older sample can be told from a newer one. */
  nextRevision(): Promise<string>;
  /** False when a newer sample is already stored: the older one is dropped. */
  recordSample(folderId: string, revision: string, sample: StatusSample): Promise<boolean>;
  /** Keeps the last good counts. */
  recordError(folderId: string, revision: string, message: string): Promise<void>;
  /** Rule 74: only when the stored uid_validity still equals the observed one. */
  checkpoint(folderId: string, sample: StatusSample): Promise<boolean>;
}

/**
 * A stored revision above the sequence's last value was never issued by it: rows restored or copied from
 * another database (a data-only restore leaves the sequence behind). Ordering a new sample against it means
 * nothing, and honouring it would drop every sample of the folder until the sequence caught up, hours later,
 * while the API kept serving the copied counts.
 */
const lastIssuedRevision = sql<string>`(select last_value from folder_status_revision)`;

export function createStatusStore(db: Database, log?: Pick<Logger, 'warn'>): StatusStore {
  return {
    async listSelectable(accountId) {
      const rows = await db
        .selectFrom('folders')
        .selectAll()
        .where('account_id', '=', accountId)
        .where('no_select', '=', false)
        .execute();
      return rows.map(
        (r): FolderState => ({
          id: r.id,
          path: r.path,
          cachedTotal: r.total_count,
          cachedUnread: r.unread_count,
          attemptedAt: r.status_attempted_at,
          server:
            r.server_counts_at && r.server_total_count !== null && r.server_unread_count !== null
              ? {
                  total: Number(r.server_total_count),
                  unread: Number(r.server_unread_count),
                  at: r.server_counts_at,
                }
              : null,
          statusError: r.status_error,
          checkpoint: {
            uidNext: r.status_synced_uid_next,
            uidValidity: r.status_synced_uid_validity,
            modseq: r.status_synced_modseq,
            at: r.status_synced_at,
          },
        }),
      );
    },

    async nextRevision() {
      const { rows } = await sql<{ n: string }>`select nextval('folder_status_revision')::text as n`.execute(
        db,
      );
      return rows[0]?.n ?? '0';
    },

    async recordSample(folderId, revision, s) {
      const res = await db
        .updateTable('folders')
        .set({
          server_total_count: s.messages,
          server_unread_count: s.unseen,
          server_uid_next: s.uidNext,
          server_uid_validity: s.uidValidity,
          server_highest_modseq: s.highestModseq,
          server_counts_at: sql<Date>`now()`,
          server_count_revision: revision,
          status_attempted_at: sql<Date>`now()`,
          status_attempt_revision: revision,
          status_error: null,
        })
        .where('id', '=', folderId)
        .where((eb) =>
          eb.or([
            eb('server_count_revision', 'is', null),
            eb('server_count_revision', '<', revision),
            eb('server_count_revision', '>', lastIssuedRevision),
          ]),
        )
        // the statement's snapshot: the revision this update replaced
        .returning(
          sql<
            string | null
          >`(select p.server_count_revision::text from folders p where p.id = ${folderId})`.as('replaced'),
        )
        .executeTakeFirst();
      if (!res) return false;
      if (res.replaced !== null && BigInt(res.replaced) > BigInt(revision)) {
        log?.warn(
          { folderId, replaced: res.replaced, revision },
          'folder status: stored revision was never issued by this database (restored rows), replaced',
        );
      }
      return true;
    },

    async recordError(folderId, revision, message) {
      await db
        .updateTable('folders')
        .set({
          status_error: message.slice(0, 300),
          status_attempted_at: sql<Date>`now()`,
          status_attempt_revision: revision,
        })
        .where('id', '=', folderId)
        .where((eb) =>
          eb.or([
            eb('status_attempt_revision', 'is', null),
            eb('status_attempt_revision', '<', revision),
            eb('status_attempt_revision', '>', lastIssuedRevision),
          ]),
        )
        .execute();
    },

    async checkpoint(folderId, s) {
      const res = await db
        .updateTable('folders')
        .set({
          status_synced_uid_next: s.uidNext,
          status_synced_uid_validity: s.uidValidity,
          status_synced_modseq: s.highestModseq,
          status_synced_at: sql<Date>`now()`,
        })
        .where('id', '=', folderId)
        .where('uid_validity', '=', s.uidValidity)
        .executeTakeFirst();
      return Number(res.numUpdatedRows) > 0;
    },
  };
}
