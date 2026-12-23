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
  JmapSettings,
  NewAccount,
  SignatureEntry,
  VerificationSendCounts,
} from './store.ts';
import { AccountLimitError } from './store.ts';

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

/** Where the account notifies while it is not muted (`account_notification_places`, no row = everywhere). */
const NOTIFICATION_PLACES = sql<
  AccountRow['notification_places']
>`COALESCE((SELECT places FROM account_notification_places p WHERE p.account_id = email_accounts.id), 'all')`.as(
  'notification_places',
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
      .select([NOTIFICATION_FOLDERS, NOTIFICATION_PLACES])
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
      .select([NOTIFICATION_FOLDERS, NOTIFICATION_PLACES])
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return row ? toAccount(row) : null;
  }

  async insert(
    userId: string,
    v: NewAccount,
    opts: { max?: number; jmap?: JmapSettings } = {},
  ): Promise<AccountRow> {
    const { max } = opts;
    return this.db.transaction().execute(async (trx) => {
      if (max !== undefined) {
        // One insert at a time per user (same lock as the OAuth link): the count below sees a settled list.
        await sql`SELECT pg_advisory_xact_lock(hashtext(${`oauth-account:${userId}`}))`.execute(trx);
        const { n } = await trx
          .selectFrom('email_accounts')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .where('user_id', '=', userId)
          .executeTakeFirstOrThrow();
        if (Number(n) >= max) throw new AccountLimitError(max);
      }
      const row = await trx
        .insertInto('email_accounts')
        .values({
          ...v,
          user_id: userId,
          sort_order: sql<number>`(SELECT COALESCE(MAX(sort_order), -1) + 1 FROM email_accounts WHERE user_id = ${userId})`,
        })
        .returning(ACCOUNT_COLUMNS)
        .returning([NOTIFICATION_FOLDERS, NOTIFICATION_PLACES])
        .executeTakeFirstOrThrow();
      // In the same transaction: a JMAP account never exists without its session.
      if (opts.jmap) {
        await sql`INSERT INTO jmap_accounts (account_id, session_url, jmap_account_id)
                  VALUES (${row.id}::uuid, ${opts.jmap.sessionUrl}, ${opts.jmap.jmapAccountId})`.execute(trx);
      }
      return toAccount(row);
    });
  }

  async jmapSettings(accountId: string): Promise<JmapSettings | null> {
    const { rows } = await sql<{ session_url: string | null; jmap_account_id: string | null }>`
      SELECT session_url, jmap_account_id FROM jmap_accounts WHERE account_id = ${accountId}::uuid`.execute(
      this.db,
    );
    const r = rows[0];
    return r?.session_url ? { sessionUrl: r.session_url, jmapAccountId: r.jmap_account_id } : null;
  }

  async update(userId: string, id: string, patch: AccountPatch): Promise<AccountRow | null> {
    const { folder_mappings, notification_folders, notification_places, ...rest } = patch;
    if (notification_places !== undefined) {
      if (!(await this.find(userId, id))) return null;
      if (notification_places === 'all')
        await sql`DELETE FROM account_notification_places WHERE account_id = ${id}::uuid`.execute(this.db);
      else
        await sql`INSERT INTO account_notification_places (account_id, places)
          VALUES (${id}::uuid, ${notification_places})
          ON CONFLICT (account_id) DO UPDATE SET places = EXCLUDED.places`.execute(this.db);
      if (
        Object.keys(rest).length === 0 &&
        folder_mappings === undefined &&
        notification_folders === undefined
      )
        return this.find(userId, id);
    }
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
      .returning([NOTIFICATION_FOLDERS, NOTIFICATION_PLACES])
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
      SELECT account_id, user_id, address, account_email, verified_at, code_hash, code_expires_at, attempts
      FROM email_account_verifications
      WHERE account_id = ANY(${accountIds}::uuid[])`.execute(this.db);
    return rows.map((r) => ({ ...r, attempts: Number(r.attempts) }));
  }

  async saveSentCode(r: AddressVerificationRow): Promise<void> {
    await sql`
      INSERT INTO email_account_verifications
        (account_id, user_id, address, account_email, verified_at, code_hash, code_expires_at, attempts)
      VALUES (${r.account_id}, ${r.user_id}, ${r.address}, ${r.account_email}, NULL, ${r.code_hash},
              ${r.code_expires_at}, 0)
      ON CONFLICT (account_id) DO UPDATE SET
        verified_at = CASE
          WHEN email_account_verifications.address = EXCLUDED.address
           AND email_account_verifications.account_email = EXCLUDED.account_email
          THEN email_account_verifications.verified_at END,
        user_id = EXCLUDED.user_id, address = EXCLUDED.address, account_email = EXCLUDED.account_email,
        code_hash = EXCLUDED.code_hash, code_expires_at = EXCLUDED.code_expires_at, attempts = 0`.execute(
      this.db,
    );
  }

  async consumeVerificationAttempt(accountId: string, codeHash: string, max: number, now: Date) {
    const { rows } = await sql<{ attempts: number }>`
      UPDATE email_account_verifications SET attempts = attempts + 1
      WHERE account_id = ${accountId} AND code_hash = ${codeHash} AND attempts < ${max}
        AND code_expires_at > ${now}
      RETURNING attempts`.execute(this.db);
    return rows[0] ? Number(rows[0].attempts) : null;
  }

  async markAddressVerified(accountId: string, codeHash: string, at: Date): Promise<boolean> {
    const r = await sql`
      UPDATE email_account_verifications
      SET verified_at = ${at}, code_hash = NULL, code_expires_at = NULL, attempts = 0
      WHERE account_id = ${accountId} AND code_hash = ${codeHash}`.execute(this.db);
    return Number(r.numAffectedRows ?? 0) > 0;
  }

  async dropVerificationCode(accountId: string, codeHash: string): Promise<void> {
    await sql`
      UPDATE email_account_verifications SET code_hash = NULL, code_expires_at = NULL
      WHERE account_id = ${accountId} AND code_hash = ${codeHash}`.execute(this.db);
  }

  async reserveVerificationSend(userId: string, address: string, at: Date): Promise<string> {
    // What is past the longest window is not needed any more.
    await sql`DELETE FROM address_verification_sends WHERE sent_at < ${new Date(at.getTime() - 86_400_000)}`.execute(
      this.db,
    );
    const { rows } = await sql<{ id: string }>`
      INSERT INTO address_verification_sends (user_id, address, sent_at) VALUES (${userId}, ${address}, ${at})
      RETURNING id`.execute(this.db);
    return (rows[0] as { id: string }).id;
  }

  async releaseVerificationSend(id: string): Promise<void> {
    await sql`DELETE FROM address_verification_sends WHERE id = ${id}`.execute(this.db);
  }

  async verificationSendCounts(userId: string, address: string, now: Date): Promise<VerificationSendCounts> {
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const { rows } = await sql<Record<keyof VerificationSendCounts, string>>`
      SELECT
        count(*) FILTER (WHERE user_id = ${userId} AND address = ${address} AND sent_at > ${ago(60_000)}) AS "pairMinute",
        count(*) FILTER (WHERE user_id = ${userId} AND sent_at > ${ago(3_600_000)}) AS "userHour",
        count(*) FILTER (WHERE user_id = ${userId} AND sent_at > ${ago(86_400_000)}) AS "userDay",
        count(*) FILTER (WHERE address = ${address} AND sent_at > ${ago(3_600_000)}) AS "addressHour",
        count(*) FILTER (WHERE sent_at > ${ago(3_600_000)}) AS "instanceHour"
      FROM address_verification_sends
      WHERE sent_at > ${ago(86_400_000)} AND sent_at <= ${now}`.execute(this.db);
    const r = rows[0];
    return {
      pairMinute: Number(r?.pairMinute ?? 0),
      userHour: Number(r?.userHour ?? 0),
      userDay: Number(r?.userDay ?? 0),
      addressHour: Number(r?.addressHour ?? 0),
      instanceHour: Number(r?.instanceHour ?? 0),
    };
  }
}
