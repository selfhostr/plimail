// What the accounts routes need from storage. Postgres in production (pgStore.ts), a Map in unit tests
// (memoryStore.ts); both run the same test suite (test/accountStore.test.ts).

/** One row of `email_accounts`, secrets included: routes strip them before answering. */
export type AccountRow = {
  id: string;
  user_id: string;
  name: string;
  sender_name: string | null;
  email_address: string;
  color: string;
  icon: string | null;
  protocol: string;
  imap_host: string | null;
  imap_port: number | null;
  imap_tls: boolean | null;
  imap_skip_tls_verify: boolean;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_tls: string | null;
  auth_user: string | null;
  auth_pass: string | null;
  smtp_auth_user: string | null;
  smtp_auth_pass: string | null;
  oauth_provider: string | null;
  oauth_tenant_id: string | null;
  oauth_public_client: boolean;
  enabled: boolean | null;
  include_in_unified_inbox: boolean;
  notifications_muted: boolean;
  /** Where it notifies while it is not muted. */
  notification_places: 'all' | 'computer' | 'phone';
  notification_folders: string[];
  last_sync: Date | null;
  sync_error: string | null;
  sync_error_code: string | null;
  sort_order: number | null;
  folder_mappings: Record<string, unknown>;
  signature: string | null;
  signature_id: string | null;
  signature_enabled: boolean;
  created_at: Date | null;
  categorization_enabled: boolean;
  auto_cc_addresses: string[];
  auto_bcc_addresses: string[];
};

export type AliasRow = {
  id: string;
  account_id: string;
  name: string;
  email: string;
  reply_to: string | null;
  signature: string | null;
  signature_id: string | null;
  created_at: Date | null;
};

/** Columns a new account is created with; the rest take the database defaults. */
export type NewAccount = Pick<
  AccountRow,
  | 'name'
  | 'sender_name'
  | 'email_address'
  | 'color'
  | 'icon'
  | 'protocol'
  | 'imap_host'
  | 'imap_port'
  | 'imap_tls'
  | 'imap_skip_tls_verify'
  | 'smtp_host'
  | 'smtp_port'
  | 'smtp_tls'
  | 'auth_user'
  | 'auth_pass'
  | 'smtp_auth_user'
  | 'smtp_auth_pass'
  | 'signature'
  | 'signature_enabled'
>;

/** Columns `PUT /api/accounts/:id` can write. */
export type AccountPatch = Partial<
  Pick<
    AccountRow,
    | 'name'
    | 'sender_name'
    | 'color'
    | 'icon'
    | 'enabled'
    | 'include_in_unified_inbox'
    | 'notifications_muted'
    | 'notification_places'
    | 'notification_folders'
    | 'auth_user'
    | 'auth_pass'
    | 'sort_order'
    | 'imap_host'
    | 'imap_port'
    | 'imap_tls'
    | 'imap_skip_tls_verify'
    | 'smtp_host'
    | 'smtp_port'
    | 'smtp_tls'
    | 'smtp_auth_user'
    | 'smtp_auth_pass'
    | 'folder_mappings'
    | 'signature_enabled'
    | 'categorization_enabled'
    | 'auto_cc_addresses'
    | 'auto_bcc_addresses'
  >
>;

export type AliasInput = { name: string; email: string; reply_to: string | null; signature: string | null };

export type SignatureEntry = { id: string; html: string };

export type ConnectionSettings = {
  allowPrivateHosts: boolean;
  allowInsecureTls: boolean;
  allowNonstandardPorts: boolean;
};

/** Thrown by `AccountStore.insert` when the user already has `max` accounts. */
export class AccountLimitError extends Error {
  readonly max: number;
  constructor(max: number) {
    super(`account limit reached (${max})`);
    this.name = 'AccountLimitError';
    this.max = max;
  }
}

/** The proof that the user receives mail at an account's address (specs/api/accounts.md#address-verification). */
export type AddressVerificationRow = {
  account_id: string;
  user_id: string;
  /** The address the code was sent to, or proven, normalized (addressVerification.ts `normalizeAddress`). */
  address: string;
  /** `email_accounts.email_address` as it was then, byte for byte: the proof holds only while it is unchanged. */
  account_email: string;
  verified_at: Date | null;
  /** HMAC of the pending code; null once used, dropped, or when none was sent. */
  code_hash: string | null;
  code_expires_at: Date | null;
  /** Tries consumed against the pending code. */
  attempts: number;
};

/** Codes sent lately, for the send limits (they outlive the account). */
export type VerificationSendCounts = {
  /** By this user to this address in the last minute. */
  pairMinute: number;
  userHour: number;
  userDay: number;
  /** To this address by anyone in the last hour. */
  addressHour: number;
  /** By anyone to any address in the last hour. */
  instanceHour: number;
};

/** What a JMAP account keeps beside its row: the session URL found at its creation and its mail account. */
export type JmapSettings = { sessionUrl: string; jmapAccountId: string | null };

export interface AccountStore {
  /** The user's accounts, by `sort_order` then `created_at`. */
  list(userId: string): Promise<AccountRow[]>;
  /** The aliases of these accounts, oldest first. */
  aliasesOf(accountIds: string[]): Promise<AliasRow[]>;
  /** The account when it exists and belongs to the user. */
  find(userId: string, id: string): Promise<AccountRow | null>;
  /**
   * Inserts at the end of the user's sidebar (`sort_order` = highest + 1). With `max`, the count and the insert
   * are atomic per user (concurrent inserts never pass it together) and a user already at `max` accounts gets
   * an `AccountLimitError`, nothing inserted.
   */
  insert(
    userId: string,
    values: NewAccount,
    opts?: { max?: number; jmap?: JmapSettings },
  ): Promise<AccountRow>;
  /** A JMAP account's session, as stored with it (`jmap_accounts`); null for any other account. */
  jmapSettings(accountId: string): Promise<JmapSettings | null>;
  update(userId: string, id: string, patch: AccountPatch): Promise<AccountRow | null>;
  /** Deletes the row; messages, folders, aliases and scheduled sends go with it. False when not found. */
  delete(userId: string, id: string): Promise<boolean>;
  /** Rewrites `sort_order` to 0..n-1. False, changing nothing, unless `ids` is exactly the user's accounts. */
  setOrder(userId: string, ids: string[]): Promise<boolean>;
  setSyncError(id: string, error: string | null, code: string | null): Promise<void>;

  findAlias(userId: string, accountId: string, aliasId: string): Promise<AliasRow | null>;
  insertAlias(accountId: string, values: AliasInput): Promise<AliasRow>;
  updateAlias(
    aliasId: string,
    values: Pick<AliasInput, 'name' | 'email' | 'reply_to'>,
  ): Promise<AliasRow | null>;
  deleteAlias(aliasId: string): Promise<boolean>;

  /**
   * Adds `html` to the user's signature library under `name` and assigns it to the account (or to the
   * alias), in one transaction. Null when `html` is empty. Throws when the library is full.
   */
  adoptSignature(
    userId: string,
    target: { accountId: string; aliasId?: string },
    entry: { name: string; html: string },
  ): Promise<SignatureEntry | null>;

  /** Paths of the account's folders that can be selected, for a reindex. */
  selectableFolders(accountId: string): Promise<string[]>;

  /** `system_settings` values (`allow_private_hosts`, ...). */
  connectionSettings(): Promise<ConnectionSettings>;

  /** The address proofs of these accounts. */
  addressVerifications(accountIds: string[]): Promise<AddressVerificationRow[]>;
  /**
   * Stores a newly sent code (row with `code_hash` set and `attempts` 0). A proof already there is kept when the
   * new row is for the same address and the same `account_email`, dropped otherwise.
   */
  saveSentCode(row: AddressVerificationRow): Promise<void>;
  /**
   * Takes one try against the pending code, atomically: only while `code_hash` is still `codeHash`, unexpired at
   * `now`, and under `max` tries. The tries after it, or null when no try was left to take.
   */
  consumeVerificationAttempt(
    accountId: string,
    codeHash: string,
    max: number,
    now: Date,
  ): Promise<number | null>;
  /** Marks the proof, only while the pending code is still `codeHash`; false when it was not. */
  markAddressVerified(accountId: string, codeHash: string, at: Date): Promise<boolean>;
  /** Drops the pending code, only while it is still `codeHash`. */
  dropVerificationCode(accountId: string, codeHash: string): Promise<void>;
  /** Records one code sent by the user to the address; the id, to release it if nothing went out. */
  reserveVerificationSend(userId: string, address: string, at: Date): Promise<string>;
  releaseVerificationSend(id: string): Promise<void>;
  /** The sends that count against the limits at `now`, the reserved one included. */
  verificationSendCounts(userId: string, address: string, now: Date): Promise<VerificationSendCounts>;
}
