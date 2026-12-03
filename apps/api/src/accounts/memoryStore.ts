import { randomUUID } from 'node:crypto';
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

/** In-memory AccountStore for unit tests: same behaviour as the Postgres one, no database. */
export class MemoryAccountStore implements AccountStore {
  readonly accounts = new Map<string, AccountRow>();
  readonly aliases = new Map<string, AliasRow>();
  readonly library: Array<{ id: string; user_id: string; name: string; html: string }> = [];
  readonly folders = new Map<string, string[]>();
  readonly verifications = new Map<string, AddressVerificationRow>();
  settings: ConnectionSettings = {
    allowPrivateHosts: false,
    allowInsecureTls: false,
    allowNonstandardPorts: false,
  };
  private clock = 0;

  private stamp(): Date {
    // Strictly increasing, so ordering by creation is deterministic.
    return new Date(Date.UTC(2026, 0, 1) + ++this.clock * 1000);
  }

  async list(userId: string): Promise<AccountRow[]> {
    return [...this.accounts.values()]
      .filter((a) => a.user_id === userId)
      .sort(
        (a, b) =>
          (a.sort_order ?? 0) - (b.sort_order ?? 0) ||
          (a.created_at?.getTime() ?? 0) - (b.created_at?.getTime() ?? 0),
      )
      .map((a) => structuredClone(a));
  }

  async aliasesOf(accountIds: string[]): Promise<AliasRow[]> {
    return [...this.aliases.values()]
      .filter((a) => accountIds.includes(a.account_id))
      .sort((a, b) => (a.created_at?.getTime() ?? 0) - (b.created_at?.getTime() ?? 0))
      .map((a) => ({ ...a }));
  }

  async find(userId: string, id: string): Promise<AccountRow | null> {
    const a = this.accounts.get(id);
    return a && a.user_id === userId ? structuredClone(a) : null;
  }

  async insert(userId: string, v: NewAccount): Promise<AccountRow> {
    const mine = [...this.accounts.values()].filter((a) => a.user_id === userId);
    const row: AccountRow = {
      ...v,
      id: randomUUID(),
      user_id: userId,
      oauth_provider: null,
      oauth_tenant_id: null,
      oauth_public_client: false,
      enabled: true,
      include_in_unified_inbox: true,
      notifications_muted: false,
      notification_folders: ['INBOX'],
      last_sync: null,
      sync_error: null,
      sync_error_code: null,
      sort_order: Math.max(-1, ...mine.map((a) => a.sort_order ?? 0)) + 1,
      folder_mappings: {},
      signature_id: null,
      created_at: this.stamp(),
      categorization_enabled: false,
      auto_cc_addresses: [],
      auto_bcc_addresses: [],
    };
    this.accounts.set(row.id, row);
    return structuredClone(row);
  }

  async update(userId: string, id: string, patch: AccountPatch): Promise<AccountRow | null> {
    const a = this.accounts.get(id);
    if (!a || a.user_id !== userId) return null;
    Object.assign(a, structuredClone(patch));
    return structuredClone(a);
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const a = this.accounts.get(id);
    if (!a || a.user_id !== userId) return false;
    this.accounts.delete(id);
    for (const [aliasId, al] of this.aliases) if (al.account_id === id) this.aliases.delete(aliasId);
    return true;
  }

  async setOrder(userId: string, ids: string[]): Promise<boolean> {
    const owned = [...this.accounts.values()].filter((a) => a.user_id === userId).map((a) => a.id);
    if (
      ids.length !== owned.length ||
      new Set(ids).size !== ids.length ||
      !ids.every((i) => owned.includes(i))
    ) {
      return false;
    }
    for (const [position, id] of ids.entries()) (this.accounts.get(id) as AccountRow).sort_order = position;
    return true;
  }

  async setSyncError(id: string, error: string | null, code: string | null): Promise<void> {
    const a = this.accounts.get(id);
    if (a) {
      a.sync_error = error;
      a.sync_error_code = code;
    }
  }

  async findAlias(userId: string, accountId: string, aliasId: string): Promise<AliasRow | null> {
    const al = this.aliases.get(aliasId);
    const owner = this.accounts.get(accountId);
    return al && al.account_id === accountId && owner?.user_id === userId ? { ...al } : null;
  }

  async insertAlias(accountId: string, v: AliasInput): Promise<AliasRow> {
    const row: AliasRow = {
      id: randomUUID(),
      account_id: accountId,
      signature_id: null,
      created_at: this.stamp(),
      ...v,
    };
    this.aliases.set(row.id, row);
    return { ...row };
  }

  async updateAlias(
    aliasId: string,
    v: Pick<AliasInput, 'name' | 'email' | 'reply_to'>,
  ): Promise<AliasRow | null> {
    const al = this.aliases.get(aliasId);
    if (!al) return null;
    Object.assign(al, v);
    return { ...al };
  }

  async deleteAlias(aliasId: string): Promise<boolean> {
    return this.aliases.delete(aliasId);
  }

  async adoptSignature(
    userId: string,
    target: { accountId: string; aliasId?: string },
    entry: { name: string; html: string },
  ): Promise<SignatureEntry | null> {
    if (!entry.html.trim()) return null;
    if (this.library.filter((s) => s.user_id === userId).length >= 100)
      throw new Error('the signature library is full');
    const created = { id: randomUUID(), user_id: userId, ...entry };
    this.library.push(created);
    const holder = target.aliasId ? this.aliases.get(target.aliasId) : this.accounts.get(target.accountId);
    if (holder) {
      holder.signature_id = created.id;
      holder.signature = created.html || null;
    }
    return { id: created.id, html: created.html };
  }

  async selectableFolders(accountId: string): Promise<string[]> {
    return [...(this.folders.get(accountId) ?? [])].sort();
  }

  async connectionSettings(): Promise<ConnectionSettings> {
    return { ...this.settings };
  }

  async addressVerifications(accountIds: string[]): Promise<AddressVerificationRow[]> {
    return accountIds.flatMap((id) => {
      const v = this.verifications.get(id);
      return v && this.accounts.has(id) ? [structuredClone(v)] : [];
    });
  }

  async putAddressVerification(row: AddressVerificationRow): Promise<void> {
    this.verifications.set(row.account_id, structuredClone(row));
  }

  async countVerificationAttempt(accountId: string): Promise<number> {
    const v = this.verifications.get(accountId);
    if (!v) return 0;
    v.attempts += 1;
    return v.attempts;
  }
}
