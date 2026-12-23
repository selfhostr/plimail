import { randomUUID } from 'node:crypto';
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

/** In-memory AccountStore for unit tests: same behaviour as the Postgres one, no database. */
export class MemoryAccountStore implements AccountStore {
  readonly accounts = new Map<string, AccountRow>();
  readonly aliases = new Map<string, AliasRow>();
  readonly library: Array<{ id: string; user_id: string; name: string; html: string }> = [];
  readonly folders = new Map<string, string[]>();
  readonly verifications = new Map<string, AddressVerificationRow>();
  readonly jmap = new Map<string, JmapSettings>();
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

  async jmapSettings(accountId: string): Promise<JmapSettings | null> {
    return this.jmap.get(accountId) ?? null;
  }

  async insert(
    userId: string,
    v: NewAccount,
    opts: { max?: number; jmap?: JmapSettings } = {},
  ): Promise<AccountRow> {
    const mine = [...this.accounts.values()].filter((a) => a.user_id === userId);
    // No await between this count and the write below: concurrent inserts cannot pass the cap together.
    if (opts.max !== undefined && mine.length >= opts.max) throw new AccountLimitError(opts.max);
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
      notification_places: 'all',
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
    if (opts.jmap) this.jmap.set(row.id, opts.jmap);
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

  async saveSentCode(row: AddressVerificationRow): Promise<void> {
    const old = this.verifications.get(row.account_id);
    const keep = old && old.address === row.address && old.account_email === row.account_email;
    this.verifications.set(row.account_id, {
      ...structuredClone(row),
      verified_at: keep ? old.verified_at : null,
    });
  }

  // Each of these runs without an await between its read and its write: atomic, as the SQL statements are.
  async consumeVerificationAttempt(accountId: string, codeHash: string, max: number, now: Date) {
    const v = this.verifications.get(accountId);
    if (!v || v.code_hash !== codeHash || v.attempts >= max) return null;
    if (!v.code_expires_at || v.code_expires_at.getTime() <= now.getTime()) return null;
    v.attempts += 1;
    return v.attempts;
  }

  async markAddressVerified(accountId: string, codeHash: string, at: Date): Promise<boolean> {
    const v = this.verifications.get(accountId);
    if (!v || v.code_hash !== codeHash) return false;
    Object.assign(v, { verified_at: at, code_hash: null, code_expires_at: null, attempts: 0 });
    return true;
  }

  async dropVerificationCode(accountId: string, codeHash: string): Promise<void> {
    const v = this.verifications.get(accountId);
    if (v && v.code_hash === codeHash) Object.assign(v, { code_hash: null, code_expires_at: null });
  }

  readonly verificationSends = new Map<string, { userId: string; address: string; at: number }>();

  async reserveVerificationSend(userId: string, address: string, at: Date): Promise<string> {
    const id = randomUUID();
    this.verificationSends.set(id, { userId, address, at: at.getTime() });
    return id;
  }

  async releaseVerificationSend(id: string): Promise<void> {
    this.verificationSends.delete(id);
  }

  async verificationSendCounts(userId: string, address: string, now: Date): Promise<VerificationSendCounts> {
    const t = now.getTime();
    const since = (ms: number, keep: (x: { userId: string; address: string }) => boolean) =>
      [...this.verificationSends.values()].filter((x) => x.at > t - ms && x.at <= t && keep(x)).length;
    return {
      pairMinute: since(60_000, (x) => x.userId === userId && x.address === address),
      userHour: since(3_600_000, (x) => x.userId === userId),
      userDay: since(86_400_000, (x) => x.userId === userId),
      addressHour: since(3_600_000, (x) => x.address === address),
      instanceHour: since(3_600_000, () => true),
    };
  }
}
