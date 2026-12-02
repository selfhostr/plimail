// The signature library's storage (specs/api/signatures.md). Assignment is a link (`signature_id`) plus a
// sanitized copy (`signature`) on the account or alias, which every send path reads; the store is the only
// writer of that copy and keeps it in step with the entry in the same transaction.
import { randomUUID } from 'node:crypto';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';

export const MAX_SIGNATURES = 100;

export type SignatureEntry = {
  id: string;
  name: string;
  html: string;
  created_at: string;
  updated_at: string;
};

export type AssignTarget = { accountId: string; aliasId: string | null; signatureId: string | null };

export type AssignResult =
  | { ok: true; signature: string | null }
  | { ok: false; missing: 'account' | 'alias' | 'signature' };

/** Ids reach the store already checked as UUIDs; ownership is checked here, so another user's id reads as missing. */
export interface SignatureStore {
  /** Ordered by lowercased name, then creation date. */
  list(userId: string): Promise<SignatureEntry[]>;
  /** `null` when the user already keeps `MAX_SIGNATURES`. `html` is already sanitized. */
  create(userId: string, entry: { name: string; html: string }): Promise<SignatureEntry | null>;
  /** An edit of `html` rewrites the copy of everything the entry is assigned to; a rename does not. */
  update(userId: string, id: string, patch: { name?: string; html?: string }): Promise<SignatureEntry | null>;
  /** Unassigns it everywhere first. */
  remove(userId: string, id: string): Promise<boolean>;
  assign(userId: string, target: AssignTarget): Promise<AssignResult>;
}

type Sanitize = (html: string) => string;
const copyOf = (html: string, sanitize: Sanitize): string | null => sanitize(html) || null;

const iso = (d: Date | string): string => (d instanceof Date ? d.toISOString() : new Date(d).toISOString());

export class PgSignatureStore implements SignatureStore {
  private readonly db: Database;
  private readonly sanitize: Sanitize;
  constructor(db: Database, sanitize: Sanitize) {
    this.db = db;
    this.sanitize = sanitize;
  }

  private toEntry(r: {
    id: string;
    name: string;
    html: string;
    created_at: Date | string;
    updated_at: Date | string;
  }): SignatureEntry {
    return {
      id: r.id,
      name: r.name,
      html: r.html,
      created_at: iso(r.created_at),
      updated_at: iso(r.updated_at),
    };
  }

  async list(userId: string): Promise<SignatureEntry[]> {
    const rows = await this.db
      .selectFrom('signatures')
      .select(['id', 'name', 'html', 'created_at', 'updated_at'])
      .where('user_id', '=', userId)
      .orderBy(sql`lower(name)`)
      .orderBy('created_at')
      .execute();
    return rows.map((r) => this.toEntry(r));
  }

  async create(userId: string, entry: { name: string; html: string }): Promise<SignatureEntry | null> {
    // The count and the insert are one statement, so a burst of requests cannot exceed the cap.
    const res = await sql<{
      id: string;
      name: string;
      html: string;
      created_at: Date;
      updated_at: Date;
    }>`
      insert into signatures (user_id, name, html)
      select ${userId}::uuid, ${entry.name}, ${entry.html}
      where (select count(*) from signatures where user_id = ${userId}::uuid) < ${MAX_SIGNATURES}
      returning id, name, html, created_at, updated_at`.execute(this.db);
    const row = res.rows[0];
    return row ? this.toEntry(row) : null;
  }

  async update(
    userId: string,
    id: string,
    patch: { name?: string; html?: string },
  ): Promise<SignatureEntry | null> {
    return this.db.transaction().execute(async (trx) => {
      const set: { name?: string; html?: string; updated_at: Date } = { updated_at: new Date() };
      if (patch.name !== undefined) set.name = patch.name;
      if (patch.html !== undefined) set.html = patch.html;
      const row = await trx
        .updateTable('signatures')
        .set(set)
        .where('id', '=', id)
        .where('user_id', '=', userId)
        .returning(['id', 'name', 'html', 'created_at', 'updated_at'])
        .executeTakeFirst();
      if (!row) return null;
      if (patch.html !== undefined) {
        const copy = copyOf(patch.html, this.sanitize);
        await trx
          .updateTable('email_accounts')
          .set({ signature: copy })
          .where('signature_id', '=', id)
          .where('user_id', '=', userId)
          .execute();
        await trx
          .updateTable('account_aliases')
          .set({ signature: copy })
          .where('signature_id', '=', id)
          .where(
            'account_id',
            'in',
            trx.selectFrom('email_accounts').select('id').where('user_id', '=', userId),
          )
          .execute();
      }
      return this.toEntry(row);
    });
  }

  async remove(userId: string, id: string): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const owned = await trx
        .selectFrom('signatures')
        .select('id')
        .where('id', '=', id)
        .where('user_id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (!owned) return false;
      await trx
        .updateTable('email_accounts')
        .set({ signature_id: null, signature: null })
        .where('signature_id', '=', id)
        .where('user_id', '=', userId)
        .execute();
      await trx
        .updateTable('account_aliases')
        .set({ signature_id: null, signature: null })
        .where('signature_id', '=', id)
        .where(
          'account_id',
          'in',
          trx.selectFrom('email_accounts').select('id').where('user_id', '=', userId),
        )
        .execute();
      await trx.deleteFrom('signatures').where('id', '=', id).where('user_id', '=', userId).execute();
      return true;
    });
  }

  async assign(userId: string, target: AssignTarget): Promise<AssignResult> {
    return this.db.transaction().execute(async (trx): Promise<AssignResult> => {
      // The old library read the entry first (shared lock), then the alias or the account, so with several
      // ids missing the answer names the entry before the alias before the account.
      let copy: string | null = null;
      if (target.signatureId) {
        // Shared lock: a concurrent edit waits for the assignment, then rewrites the copy too.
        const entry = await trx
          .selectFrom('signatures')
          .select('html')
          .where('id', '=', target.signatureId)
          .where('user_id', '=', userId)
          .forShare()
          .executeTakeFirst();
        if (!entry) return { ok: false, missing: 'signature' };
        copy = copyOf(entry.html, this.sanitize);
      }
      if (target.aliasId) {
        const alias = await trx
          .selectFrom('account_aliases')
          .innerJoin('email_accounts', 'email_accounts.id', 'account_aliases.account_id')
          .select('account_aliases.id')
          .where('account_aliases.id', '=', target.aliasId)
          .where('account_aliases.account_id', '=', target.accountId)
          .where('email_accounts.user_id', '=', userId)
          .executeTakeFirst();
        if (!alias) return { ok: false, missing: 'alias' };
      } else {
        const account = await trx
          .selectFrom('email_accounts')
          .select('id')
          .where('id', '=', target.accountId)
          .where('user_id', '=', userId)
          .executeTakeFirst();
        if (!account) return { ok: false, missing: 'account' };
      }
      const set = { signature_id: target.signatureId, signature: copy };
      if (target.aliasId) {
        await trx.updateTable('account_aliases').set(set).where('id', '=', target.aliasId).execute();
      } else {
        await trx.updateTable('email_accounts').set(set).where('id', '=', target.accountId).execute();
      }
      return { ok: true, signature: copy };
    });
  }
}

/** In-memory store for the route tests: accounts and aliases are declared with `addAccount`. */
export class MemorySignatureStore implements SignatureStore {
  private readonly entries = new Map<string, SignatureEntry & { userId: string }>();
  /** accountId -> owner, signature link and copy; aliases likewise. */
  readonly accounts = new Map<
    string,
    { userId: string; signatureId: string | null; signature: string | null }
  >();
  readonly aliases = new Map<
    string,
    { accountId: string; signatureId: string | null; signature: string | null }
  >();
  private readonly sanitize: Sanitize;
  private clock = Date.now();

  constructor(sanitize: Sanitize = (h) => h) {
    this.sanitize = sanitize;
  }

  addAccount(userId: string, accountId: string, aliasIds: string[] = []): void {
    this.accounts.set(accountId, { userId, signatureId: null, signature: null });
    for (const id of aliasIds) this.aliases.set(id, { accountId, signatureId: null, signature: null });
  }

  private now(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  private strip(e: SignatureEntry & { userId: string }): SignatureEntry {
    const { userId: _u, ...entry } = e;
    return entry;
  }

  async list(userId: string): Promise<SignatureEntry[]> {
    return [...this.entries.values()]
      .filter((e) => e.userId === userId)
      .sort(
        (a, b) =>
          a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
          a.created_at.localeCompare(b.created_at),
      )
      .map((e) => this.strip(e));
  }

  async create(userId: string, entry: { name: string; html: string }): Promise<SignatureEntry | null> {
    const owned = [...this.entries.values()].filter((e) => e.userId === userId).length;
    if (owned >= MAX_SIGNATURES) return null;
    const at = this.now();
    const row = { id: randomUUID(), userId, ...entry, created_at: at, updated_at: at };
    this.entries.set(row.id, row);
    return this.strip(row);
  }

  async update(
    userId: string,
    id: string,
    patch: { name?: string; html?: string },
  ): Promise<SignatureEntry | null> {
    const row = this.entries.get(id);
    if (!row || row.userId !== userId) return null;
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.html !== undefined) {
      row.html = patch.html;
      const copy = copyOf(patch.html, this.sanitize);
      for (const t of [...this.accounts.values(), ...this.aliases.values()]) {
        if (t.signatureId === id) t.signature = copy;
      }
    }
    row.updated_at = this.now();
    return this.strip(row);
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const row = this.entries.get(id);
    if (!row || row.userId !== userId) return false;
    for (const t of [...this.accounts.values(), ...this.aliases.values()]) {
      if (t.signatureId === id) {
        t.signatureId = null;
        t.signature = null;
      }
    }
    this.entries.delete(id);
    return true;
  }

  async assign(userId: string, target: AssignTarget): Promise<AssignResult> {
    // Entry, then alias (which names its account), then account: the order of the old library.
    let copy: string | null = null;
    if (target.signatureId) {
      const entry = this.entries.get(target.signatureId);
      if (!entry || entry.userId !== userId) return { ok: false, missing: 'signature' };
      copy = copyOf(entry.html, this.sanitize);
    }
    const account = this.accounts.get(target.accountId);
    const owned = account !== undefined && account.userId === userId;
    let alias: { signatureId: string | null; signature: string | null } | null = null;
    if (target.aliasId) {
      const found = this.aliases.get(target.aliasId);
      if (!owned || !found || found.accountId !== target.accountId) return { ok: false, missing: 'alias' };
      alias = found;
    } else if (!owned) {
      return { ok: false, missing: 'account' };
    }
    const holder = alias ?? (account as NonNullable<typeof account>);
    holder.signatureId = target.signatureId;
    holder.signature = copy;
    return { ok: true, signature: copy };
  }
}
