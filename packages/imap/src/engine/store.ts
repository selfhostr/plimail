// What the engine reads from and writes to Postgres outside the sync itself: the account row behind the
// credentials, the account error shown to the user, and the rows the reads and the flag queue start from.
import type { MessageRef } from '@plimail/contract';
import { type Database, decrypt, type Logger } from '@plimail/core';
import { sql } from 'kysely';
import { parseSyncIntervalSeconds } from '../conn/index.ts';
import type { ImapCredentials } from '../conn/types.ts';

export type AccountRow = {
  id: string;
  user_id: string;
  email_address: string;
  protocol: string;
  enabled: boolean | null;
  imap_host: string | null;
  imap_port: number | null;
  imap_tls: boolean | null;
  imap_skip_tls_verify: boolean;
  auth_user: string | null;
  auth_pass: string | null;
  oauth_provider: string | null;
  oauth_access_token: string | null;
  oauth_tenant_id: string | null;
  created_at: Date | null;
  /** `users.preferences.syncInterval`, seconds. */
  sync_interval: unknown;
};

export type LoadedAccount = { userId: string; creds: ImapCredentials };

/** A message row as the reads check it: the cache's Message-ID and its folder's UIDVALIDITY. */
export type MessageAt = { id: string; messageId: string | null; uidValidity: number | null };

export type FlagMarker = 'read' | 'star';

export interface EngineStore {
  /** Null when the account is gone, disabled or not IMAP: the connection layer then stops it. */
  account(accountId: string): Promise<LoadedAccount | null>;
  setAccountError(accountId: string, error: string, code: string): Promise<void>;
  clearAccountError(accountId: string): Promise<void>;
  messageAt(accountId: string, folder: string, uid: number): Promise<MessageAt | null>;
  /** The ref of a message row, for the flag queue. */
  refOf(messageRowId: string): Promise<MessageRef | null>;
  /** Sets (`at`) or removes (null) the local-wins marker of a read or star change. */
  setFlagMarker(messageRowId: string, flag: FlagMarker, at: Date | null): Promise<void>;
  /** The highest UID the cache holds in a folder (0 when none), and the folder's UIDVALIDITY. */
  folderCeiling(
    accountId: string,
    folder: string,
  ): Promise<{ uidCeiling: number; uidValidity: number | null }>;
  /** UIDs of the folder's live rows the cache holds as unread, up to `upTo`. */
  unreadUids(accountId: string, folder: string, upTo: number): Promise<number[]>;
  /**
   * Restarts the local-wins window of the folder's live rows the cache holds as read up to `upTo`, among
   * those whose read marker dates from `since` or later: a mark all read the server has not confirmed yet.
   */
  holdRead(accountId: string, folder: string, upTo: number, since: Date): Promise<number>;
}

const OAUTH_PROVIDERS = new Set(['google', 'microsoft']);

/**
 * Maps an account row onto what the connection layer needs. Secrets are decrypted here; one that does
 * not decrypt is logged and left out, so the login fails loudly as an auth error instead of limping.
 */
export function credentialsFromRow(
  row: AccountRow,
  encryptionKey: string,
  log: { error(obj: object, msg: string): void },
): ImapCredentials | null {
  if (row.enabled === false || row.protocol !== 'imap' || !row.imap_host) return null;
  const secret = (value: string | null, what: string): string | undefined => {
    if (!value) return undefined;
    const plain = decrypt(value, encryptionKey, {
      error: (obj, msg) => log.error({ ...obj, accountId: row.id, what }, msg),
    });
    return plain ?? undefined;
  };
  const oauthProvider =
    row.oauth_provider && OAUTH_PROVIDERS.has(row.oauth_provider) ? row.oauth_provider : null;
  const creds: ImapCredentials = {
    host: row.imap_host,
    port: row.imap_port ?? 993,
    secure: row.imap_tls ?? true,
    user: row.auth_user || row.email_address,
    oauthProvider: oauthProvider as ImapCredentials['oauthProvider'],
    oauthTenant: row.oauth_tenant_id,
    email: row.email_address,
    skipTlsVerify: row.imap_skip_tls_verify,
    createdAt: row.created_at,
    syncIntervalMs: parseSyncIntervalSeconds(row.sync_interval),
  };
  const pass = secret(row.auth_pass, 'auth_pass');
  if (pass !== undefined) creds.pass = pass;
  if (oauthProvider) {
    const token = secret(row.oauth_access_token, 'oauth_access_token');
    if (token !== undefined) creds.accessToken = token;
  }
  return creds;
}

export function createEngineStore(db: Database, encryptionKey: string, log: Logger): EngineStore {
  return {
    async account(accountId) {
      const row = await db
        .selectFrom('email_accounts as a')
        .innerJoin('users as u', 'u.id', 'a.user_id')
        .select([
          'a.id',
          'a.user_id',
          'a.email_address',
          'a.protocol',
          'a.enabled',
          'a.imap_host',
          'a.imap_port',
          'a.imap_tls',
          'a.imap_skip_tls_verify',
          'a.auth_user',
          'a.auth_pass',
          'a.oauth_provider',
          'a.oauth_access_token',
          'a.oauth_tenant_id',
          'a.created_at',
          sql<unknown>`u.preferences->'syncInterval'`.as('sync_interval'),
        ])
        .where('a.id', '=', accountId)
        .executeTakeFirst();
      if (!row) return null;
      const creds = credentialsFromRow(row, encryptionKey, log);
      return creds ? { userId: row.user_id, creds: { ...creds, ownerId: row.user_id } } : null;
    },

    async setAccountError(accountId, error, code) {
      await db
        .updateTable('email_accounts')
        .set({ sync_error: error, sync_error_code: code })
        .where('id', '=', accountId)
        .execute();
    },

    async clearAccountError(accountId) {
      await db
        .updateTable('email_accounts')
        .set({ sync_error: null, sync_error_code: null })
        .where('id', '=', accountId)
        .where((eb) => eb.or([eb('sync_error', 'is not', null), eb('sync_error_code', 'is not', null)]))
        .execute();
    },

    async messageAt(accountId, folder, uid) {
      const row = await db
        .selectFrom('messages as m')
        .leftJoin('folders as f', (j) =>
          j.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
        )
        .select(['m.id', 'm.message_id', 'f.uid_validity'])
        .where('m.account_id', '=', accountId)
        .where('m.folder', '=', folder)
        .where('m.uid', '=', String(uid))
        .executeTakeFirst();
      if (!row) return null;
      return {
        id: row.id,
        messageId: row.message_id,
        uidValidity: row.uid_validity === null ? null : Number(row.uid_validity),
      };
    },

    async refOf(messageRowId) {
      const row = await db
        .selectFrom('messages as m')
        .leftJoin('folders as f', (j) =>
          j.onRef('f.account_id', '=', 'm.account_id').onRef('f.path', '=', 'm.folder'),
        )
        .select(['m.account_id', 'm.folder', 'm.uid', 'm.message_id', 'f.uid_validity'])
        .where('m.id', '=', messageRowId)
        .executeTakeFirst();
      if (!row) return null;
      return {
        accountId: row.account_id,
        folder: row.folder,
        uid: Number(row.uid),
        messageId: row.message_id,
        ...(row.uid_validity === null ? {} : { uidValidity: Number(row.uid_validity) }),
      };
    },

    async setFlagMarker(messageRowId, flag, at) {
      const column = flag === 'read' ? 'read_changed_at' : 'star_changed_at';
      await db
        .updateTable('messages')
        .set({ [column]: at })
        .where('id', '=', messageRowId)
        .execute();
    },

    async folderCeiling(accountId, folder) {
      // one statement, one snapshot: a renumbering sync commits the new UIDVALIDITY and the removal of the
      // old rows together, so the ceiling never belongs to another numbering than the UIDVALIDITY
      const { rows } = await sql<{ max: string | null; uid_validity: string | null }>`
        SELECT
          (SELECT max(uid) FROM messages WHERE account_id = ${accountId} AND folder = ${folder}) AS max,
          (SELECT uid_validity FROM folders WHERE account_id = ${accountId} AND path = ${folder}) AS uid_validity`.execute(
        db,
      );
      const row = rows[0];
      return {
        uidCeiling: row?.max == null ? 0 : Number(row.max),
        uidValidity: row?.uid_validity == null ? null : Number(row.uid_validity),
      };
    },

    async unreadUids(accountId, folder, upTo) {
      const rows = await db
        .selectFrom('messages')
        .select('uid')
        .where('account_id', '=', accountId)
        .where('folder', '=', folder)
        .where('is_read', '=', false)
        .where('is_deleted', '=', false)
        .where('uid', '<=', String(upTo))
        .execute();
      return rows.map((r) => Number(r.uid));
    },

    async holdRead(accountId, folder, upTo, since) {
      const res = await db
        .updateTable('messages')
        .set({ read_changed_at: sql`now()` })
        .where('account_id', '=', accountId)
        .where('folder', '=', folder)
        .where('is_read', '=', true)
        .where('is_deleted', '=', false)
        .where('uid', '<=', String(upTo))
        .where('read_changed_at', '>=', since)
        .executeTakeFirst();
      return Number(res.numUpdatedRows);
    },
  };
}
