import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type {
  AccountPatch,
  AccountRow,
  AccountStore,
  AddressVerificationRow,
  AliasInput,
  AliasRow,
  ConnectionSettings,
  NewAccount,
  SignatureEntry,
} from './store.ts';

/** Same limit as the signature library (specs/api/signatures.md). */
const MAX_SIGNATURES_PER_USER = 100;

const ACCOUNT_COLUMNS = [
  'id',
  'user_id',
  'name',
  'sender_name',
  'email_address',
  'color',
  'icon',
  'protocol',
  'imap_host',
  'imap_port',
  'imap_tls',
  'imap_skip_tls_verify',
  'smtp_host',
  'smtp_port',
  'smtp_tls',
  'auth_user',
  'auth_pass',
  'smtp_auth_user',
  'smtp_auth_pass',
  'oauth_provider',
  'oauth_tenant_id',
  'oauth_public_client',
  'enabled',
  'include_in_unified_inbox',
  'notifications_muted',
  'last_sync',
  'sync_error',
  'sync_error_code',
  'sort_order',
  'folder_mappings',
  'signature',
  'signature_id',
  'signature_enabled',
  'created_at',
  'categorization_enabled',
  'auto_cc_addresses',
  'auto_bcc_addresses',
] as const;

const ALIAS_COLUMNS = [
  'id',
  'account_id',
  'name',
  'email',
  'reply_to',
  'signature',
  'signature_id',
  'created_at',
] as const;

/** The folders that push, as an expression for a select on `email_accounts` (no row = INBOX only). */
const NOTIFICATION_FOLDERS = sql<
  string[]
>`COALESCE((SELECT folders FROM account_notification_folders n WHERE n.account_id = email_accounts.id), ARRAY['INBOX']::text[])`.as(
  'notification_folders',
);

type NotificationFoldersDb = { account_notification_folders: { account_id: string; folders: string[] } };

const toAccount = (row: Record<string, unknown>): AccountRow => row as unknown as AccountRow;

export class PgAccountStore implements AccountStore {
  private readonly db: Database;
  constructor(db: Database) {
    this.db = db;
  }

  async list(userId: string): Promise<AccountRow[]> {
    const rows = await this.db
      .selectFrom('email_accounts')
      .select(ACCOUNT_COLUMNS)
      .select(NOTIFICATION_FOLDERS)
      .where('user_id', '=', userId)
      .orderBy('sort_order')
      .orderBy('created_at')
      .execute();
    return rows.map(toAccount);
  }

  async aliasesOf(accountIds: string[]): Promise<AliasRow[]> {
    if (accountIds.length === 0) return [];
    return (await this.db
      .selectFrom('account_aliases')
      .select(ALIAS_COLUMNS)
      .where('account_id', 'in', accountIds)
      .orderBy('created_at')
      .execute()) as AliasRow[];
  }

  async find(userId: string, id: string): Promise<AccountRow | null> {
    const row = await this.db
      .selectFrom('email_accounts')
      .select(ACCOUNT_COLUMNS)
      .select(NOTIFICATION_FOLDERS)
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return row ? toAccount(row) : null;
  }

  async insert(userId: string, v: NewAccount): Promise<AccountRow> {
    const row = await this.db
      .insertInto('email_accounts')
      .values({
        ...v,
        user_id: userId,
        sort_order: sql<number>`(SELECT COALESCE(MAX(sort_order), -1) + 1 FROM email_accounts WHERE user_id = ${userId})`,
      })
      .returning(ACCOUNT_COLUMNS)
      .returning(NOTIFICATION_FOLDERS)
      .executeTakeFirstOrThrow();
    return toAccount(row);
  }

  async update(userId: string, id: string, patch: AccountPatch): Promise<AccountRow | null> {
    const { folder_mappings, notification_folders, ...rest } = patch;
    if (notification_folders !== undefined) {
      if (!(await this.find(userId, id))) return null;
      await this.db
        .withTables<NotificationFoldersDb>()
        .insertInto('account_notification_folders')
        .values({ account_id: id, folders: notification_folders })
        .onConflict((oc) => oc.column('account_id').doUpdateSet({ folders: notification_folders }))
        .execute();
      if (Object.keys(rest).length === 0 && folder_mappings === undefined) return this.find(userId, id);
    }
    const set = {
      ...rest,
      ...(folder_mappings !== undefined ? { folder_mappings: JSON.stringify(folder_mappings) } : {}),
    };
    const row = await this.db
      .updateTable('email_accounts')
      .set(set)
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .returning(ACCOUNT_COLUMNS)
      .returning(NOTIFICATION_FOLDERS)
      .executeTakeFirst();
    return row ? toAccount(row) : null;
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const res = await this.db
      .deleteFrom('email_accounts')
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  }

  async setOrder(userId: string, ids: string[]): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const rows = await trx
        .selectFrom('email_accounts')
        .select('id')
        .where('user_id', '=', userId)
        .forUpdate()
        .execute();
      const owned = new Set(rows.map((r) => r.id));
      if (ids.length !== owned.size || new Set(ids).size !== ids.length || !ids.every((i) => owned.has(i))) {
        return false;
      }
      for (const [position, id] of ids.entries()) {
        await trx
          .updateTable('email_accounts')
          .set({ sort_order: position })
          .where('id', '=', id)
          .where('user_id', '=', userId)
          .execute();
      }
      return true;
    });
  }

  async setSyncError(id: string, error: string | null, code: string | null): Promise<void> {
    await this.db
      .updateTable('email_accounts')
      .set({ sync_error: error, sync_error_code: code })
      .where('id', '=', id)
      .execute();
  }

  async findAlias(userId: string, accountId: string, aliasId: string): Promise<AliasRow | null> {
    const row = await this.db
      .selectFrom('account_aliases as al')
      .innerJoin('email_accounts as a', 'a.id', 'al.account_id')
      .select([
        'al.id',
        'al.account_id',
        'al.name',
        'al.email',
        'al.reply_to',
        'al.signature',
        'al.signature_id',
        'al.created_at',
      ])
      .where('al.id', '=', aliasId)
      .where('al.account_id', '=', accountId)
      .where('a.user_id', '=', userId)
      .executeTakeFirst();
    return (row as AliasRow | undefined) ?? null;
  }

  async insertAlias(accountId: string, v: AliasInput): Promise<AliasRow> {
    return (await this.db
      .insertInto('account_aliases')
      .values({ account_id: accountId, ...v })
      .returning(ALIAS_COLUMNS)
      .executeTakeFirstOrThrow()) as AliasRow;
  }

  async updateAlias(
    aliasId: string,
    v: Pick<AliasInput, 'name' | 'email' | 'reply_to'>,
  ): Promise<AliasRow | null> {
    const row = await this.db
      .updateTable('account_aliases')
      .set(v)
      .where('id', '=', aliasId)
      .returning(ALIAS_COLUMNS)
      .executeTakeFirst();
    return (row as AliasRow | undefined) ?? null;
  }

  async deleteAlias(aliasId: string): Promise<boolean> {
    const res = await this.db.deleteFrom('account_aliases').where('id', '=', aliasId).executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  }

  async adoptSignature(
    userId: string,
    target: { accountId: string; aliasId?: string },
    entry: { name: string; html: string },
  ): Promise<SignatureEntry | null> {
    if (!entry.html.trim()) return null;
    return this.db.transaction().execute(async (trx) => {
      // The count and the insert are one statement, so concurrent creates cannot both see room.
      const created = await trx
        .insertInto('signatures')
        .columns(['user_id', 'name', 'html'])
        .expression(
          sql`SELECT ${userId}::uuid, ${entry.name}, ${entry.html}
              WHERE (SELECT COUNT(*) FROM signatures WHERE user_id = ${userId}) < ${MAX_SIGNATURES_PER_USER}` as never,
        )
        .returning(['id', 'html'])
        .executeTakeFirst();
      if (!created) throw new Error(`the signature library is full (${MAX_SIGNATURES_PER_USER})`);
      if (target.aliasId) {
        await trx
          .updateTable('account_aliases')
          .set({ signature_id: created.id, signature: created.html || null })
          .where('id', '=', target.aliasId)
          .where('account_id', '=', target.accountId)
          .execute();
      } else {
        await trx
          .updateTable('email_accounts')
          .set({ signature_id: created.id, signature: created.html || null })
          .where('id', '=', target.accountId)
          .where('user_id', '=', userId)
          .execute();
      }
      return { id: created.id, html: created.html };
    });
  }

  async selectableFolders(accountId: string): Promise<string[]> {
    const rows = await this.db
      .selectFrom('folders')
      .select('path')
      .where('account_id', '=', accountId)
      .where('no_select', '=', false)
      .orderBy('path')
      .execute();
    return rows.map((r) => r.path);
  }

  async connectionSettings(): Promise<ConnectionSettings> {
    const rows = await this.db
      .selectFrom('system_settings')
      .select(['key', 'value'])
      .where('key', 'in', ['allow_private_hosts', 'allow_insecure_tls', 'allow_nonstandard_ports'])
      .execute();
    const on = (key: string) => rows.some((r) => r.key === key && r.value === 'true');
    return {
      allowPrivateHosts: on('allow_private_hosts'),
      allowInsecureTls: on('allow_insecure_tls'),
      allowNonstandardPorts: on('allow_nonstandard_ports'),
    };
  }

  async addressVerifications(accountIds: string[]): Promise<AddressVerificationRow[]> {
    if (!accountIds.length) return [];
    const { rows } = await sql<AddressVerificationRow>`
      SELECT account_id, user_id, address, verified_at, code_hash, code_expires_at, attempts, sent_at, sends,
             sends_since
      FROM email_account_verifications
      WHERE account_id = ANY(${accountIds}::uuid[])`.execute(this.db);
    return rows.map((r) => ({ ...r, attempts: Number(r.attempts), sends: Number(r.sends) }));
  }

  async putAddressVerification(r: AddressVerificationRow): Promise<void> {
    await sql`
      INSERT INTO email_account_verifications
        (account_id, user_id, address, verified_at, code_hash, code_expires_at, attempts, sent_at, sends, sends_since)
      VALUES (${r.account_id}, ${r.user_id}, ${r.address}, ${r.verified_at}, ${r.code_hash}, ${r.code_expires_at},
              ${r.attempts}, ${r.sent_at}, ${r.sends}, ${r.sends_since})
      ON CONFLICT (account_id) DO UPDATE SET
        user_id = EXCLUDED.user_id, address = EXCLUDED.address, verified_at = EXCLUDED.verified_at,
        code_hash = EXCLUDED.code_hash, code_expires_at = EXCLUDED.code_expires_at,
        attempts = EXCLUDED.attempts, sent_at = EXCLUDED.sent_at, sends = EXCLUDED.sends,
        sends_since = EXCLUDED.sends_since`.execute(this.db);
  }

  async countVerificationAttempt(accountId: string): Promise<number> {
    const { rows } = await sql<{ attempts: number }>`
      UPDATE email_account_verifications SET attempts = attempts + 1
      WHERE account_id = ${accountId}
      RETURNING attempts`.execute(this.db);
    return Number(rows[0]?.attempts ?? 0);
  }
}
