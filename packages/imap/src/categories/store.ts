// The database side of the categories: the per-user switch and social domains the classifier reads, the
// category writes (one message or many), Recategorize, and the state a dropped moved row leaves behind.

import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import type { CarriedState, DroppedRow } from './carry.ts';
import {
  classifyCategory,
  type HeaderCategory,
  isMailCategory,
  type MailCategory,
  recategorizeRow,
  socialDomainsOf,
} from './classify.ts';

/** Categorization is on for an account when its own flag or its owner's `categorizationEnabled` preference is. */
export type CategorySettings = { userId: string; enabled: boolean; socialDomains: ReadonlySet<string> };

export async function loadCategorySettings(
  db: Database,
  accountId: string,
): Promise<CategorySettings | null> {
  const account = await db
    .selectFrom('email_accounts as a')
    .innerJoin('users as u', 'u.id', 'a.user_id')
    .select([
      'a.user_id',
      'a.categorization_enabled',
      sql<boolean | null>`(u.preferences->>'categorizationEnabled')::boolean`.as('global_enabled'),
    ])
    .where('a.id', '=', accountId)
    .executeTakeFirst();
  if (!account) return null;
  const enabled = account.categorization_enabled === true || account.global_enabled === true;
  if (!enabled) return { userId: account.user_id, enabled, socialDomains: new Set() };
  const sources = await db
    .selectFrom('category_list_sources')
    .select(['source_type', 'value', 'resolved_domains'])
    .where('user_id', '=', account.user_id)
    .where('enabled', '=', true)
    .execute();
  return { userId: account.user_id, enabled, socialDomains: socialDomainsOf(sources) };
}

/** Classifies the rows of a sync batch; null when categorization is off for the account. */
export type Classifier = (row: {
  fromEmail: string;
  headerCategory?: HeaderCategory | null;
}) => Exclude<MailCategory, 'primary'> | null;

/** Short-lived per-account settings, dropped by `invalidate(userId)` when the user changes them. */
export class CategorySettingsCache {
  private readonly entries = new Map<
    string,
    { at: number; value: Promise<CategorySettings | null>; userId?: string | undefined }
  >();
  private readonly db: Database;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(db: Database, options: { ttlMs?: number; now?: () => number } = {}) {
    this.db = db;
    this.ttlMs = options.ttlMs ?? 60_000;
    this.now = options.now ?? Date.now;
  }

  settings(accountId: string): Promise<CategorySettings | null> {
    const hit = this.entries.get(accountId);
    if (hit && this.now() - hit.at < this.ttlMs) return hit.value;
    const value = loadCategorySettings(this.db, accountId);
    const entry: { at: number; value: typeof value; userId?: string | undefined } = { at: this.now(), value };
    this.entries.set(accountId, entry);
    value.then(
      (s) => {
        entry.userId = s?.userId;
      },
      // A failed read is not cached: the next batch asks again.
      () => {
        if (this.entries.get(accountId) === entry) this.entries.delete(accountId);
      },
    );
    return value;
  }

  async classifier(accountId: string): Promise<Classifier | null> {
    const s = await this.settings(accountId);
    if (!s?.enabled) return null;
    return (row) =>
      classifyCategory(
        { fromEmail: row.fromEmail, headerCategory: row.headerCategory ?? null },
        s.socialDomains,
      );
  }

  /** Forgets the user's accounts (and reads still in flight); without a user, everything. */
  invalidate(userId?: string): void {
    for (const [accountId, entry] of [...this.entries]) {
      if (userId === undefined || entry.userId === undefined || entry.userId === userId)
        this.entries.delete(accountId);
    }
  }
}

/**
 * Sets one category on the given rows of the user's accounts, as chosen ('primary' is stored as
 * 'primary', not NULL, so Recategorize and a resync leave it alone). Returns the ids it changed; an id
 * of another user's message is skipped, never written.
 */
export async function setCategory(
  db: Database,
  userId: string,
  messageRowIds: readonly string[],
  category: MailCategory,
): Promise<string[]> {
  if (!isMailCategory(category)) throw new RangeError(`unknown category: ${String(category)}`);
  if (messageRowIds.length === 0) return [];
  const rows = await db
    .updateTable('messages as m')
    .set({ category })
    .from('email_accounts as a')
    .whereRef('a.id', '=', 'm.account_id')
    .where('a.user_id', '=', userId)
    .where('m.id', '=', sql<string>`ANY(${[...messageRowIds]}::uuid[])`)
    .returning('m.id')
    .execute();
  return rows.map((r) => r.id);
}

export const RECATEGORIZE_BATCH = 500;

/**
 * Recategorize: every live row of the account nobody categorized yet (NULL) gets what the row alone says
 * (social domain, else the bulk verdict). Rows already categorized, by the classifier, a rule or the
 * user, are left as they are. Returns the rows examined, or null when categorization is off.
 */
export async function recategorize(
  db: Database,
  accountId: string,
  batch = RECATEGORIZE_BATCH,
): Promise<number | null> {
  const settings = await loadCategorySettings(db, accountId);
  if (!settings?.enabled) return null;
  let processed = 0;
  let after: string | null = null;
  // Keyset on id, never OFFSET: a row given a category leaves `category IS NULL` while a Primary one stays,
  // so an offset would skip rows that were never examined.
  for (;;) {
    const rows = await db
      .selectFrom('messages')
      .select(['id', 'from_email', 'is_bulk'])
      .where('account_id', '=', accountId)
      .where('category', 'is', null)
      .where((eb) => eb.or([eb('is_deleted', 'is', null), eb('is_deleted', '=', false)]))
      .$if(after !== null, (q) => q.where('id', '>', after as string))
      .orderBy('id')
      .limit(batch)
      .execute();
    const last = rows.at(-1);
    if (!last) break;
    const ids: string[] = [];
    const categories: string[] = [];
    for (const r of rows) {
      const c = recategorizeRow({ fromEmail: r.from_email, isBulk: r.is_bulk }, settings.socialDomains);
      if (c) {
        ids.push(r.id);
        categories.push(c);
      }
    }
    if (ids.length > 0) {
      // `category IS NULL` again: a user or a rule may have chosen one since the read.
      await sql`UPDATE messages m SET category = v.category
        FROM unnest(${ids}::uuid[], ${categories}::text[]) AS v(id, category)
        WHERE m.id = v.id AND m.category IS NULL`.execute(db);
    }
    processed += rows.length;
    after = last.id;
    if (rows.length < batch) break;
  }
  return processed;
}

/** What a moved row leaves behind, read before it is dropped. */
export async function movedRowState(
  db: Database,
  accountId: string,
  folder: string,
  uids: readonly number[],
): Promise<DroppedRow[]> {
  if (uids.length === 0) return [];
  const rows = await db
    .selectFrom('messages')
    .select(['message_id', 'date', 'category', 'unsubscribed_at', 'unsubscribe_state', 'bcc_addresses'])
    .where('account_id', '=', accountId)
    .where('folder', '=', folder)
    .where('uid', '=', sql<string>`ANY(${uids.map(String)}::bigint[])`)
    .execute();
  return rows.map((r) => ({
    accountId,
    messageId: r.message_id,
    date: r.date === null ? null : new Date(r.date),
    category: r.category,
    unsubscribedAt: r.unsubscribed_at === null ? null : new Date(r.unsubscribed_at),
    unsubscribeState: r.unsubscribe_state,
    bccAddresses: r.bcc_addresses,
  }));
}

/** Puts a dropped row's state back on the row the destination's sync filed for the same message. */
export async function applyCarried(db: Database, messageRowId: string, state: CarriedState): Promise<void> {
  await db
    .updateTable('messages')
    .set({
      category: state.category,
      unsubscribed_at: state.unsubscribedAt,
      unsubscribe_state: state.unsubscribeState,
      bcc_addresses: state.bccAddresses == null ? null : JSON.stringify(state.bccAddresses),
    })
    .where('id', '=', messageRowId)
    .execute();
}
