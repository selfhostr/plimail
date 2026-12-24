// What the compose and send routes read and write in the database, apart from scheduled messages
// (scheduled.ts works on `@plimail/smtp`'s store, which takes Kysely). Postgres: pgStore.ts; the route
// tests use memoryStore.ts.
import type { DraftBookkeeping, SentRowMeta, SmtpAccount } from '@plimail/smtp';
import type { AccountStore } from '../accounts/store.ts';
import type { Seal } from './seal.ts';

/** The `email_accounts` columns the send side reads. */
export type AccountRow = SmtpAccount & {
  id: string;
  user_id: string;
  name: string;
  sender_name: string | null;
  signature: string | null;
  enabled: boolean;
  sync_error_code: string | null;
  include_in_unified_inbox: boolean;
};

export type AliasRow = {
  id: string;
  account_id: string;
  name: string;
  email: string;
  reply_to: string | null;
  signature: string | null;
};

/** An address as `messages` stores it in its JSON columns. */
export type StoredAddress = { name?: string | null; email?: string | null; address?: string | null };

/** A `messages` row of the user, with the folder's UIDVALIDITY. */
export type MessageRow = {
  id: string;
  account_id: string;
  folder: string;
  uid: number;
  uid_validity: number | null;
  message_id: string | null;
  subject: string | null;
  from_name: string | null;
  from_email: string | null;
  to_addresses: StoredAddress[];
  cc_addresses: StoredAddress[];
  bcc_addresses: StoredAddress[];
  reply_to: StoredAddress[];
  in_reply_to: string | null;
  thread_references: string | null;
  thread_id: string | null;
  thread_key: string | null;
  flags: string[];
  is_bulk: boolean | null;
  list_unsubscribe: string | null;
  reaction_emoji: string | null;
  has_attachments: boolean | null;
  /** Attachment metadata as sync stored it (`partId`/`part`, `filename`, `size`). */
  attachments: Array<{ partId?: string; part?: string; filename?: string | null; size?: number }>;
  /** True when the row is a draft (`\Draft` flag or a Drafts folder). */
  is_draft: boolean;
};

export type SignatureImageRow = {
  id: string;
  contentType: string;
  data: Buffer;
  width: number;
  height: number;
};

/** Per user: how many signature images and how many bytes. */
export const SIGNATURE_IMAGE_QUOTA = { count: 50, bytes: 20 * 1024 * 1024 } as const;

/** Inbox rows and reply drafts, for the reply-draft marker and lookup (read from the cache only). */
export type ReplyDraftQuery = {
  userId: string;
  ids: string[];
  accountId?: string;
  threaded: boolean;
};

export type ReplyDraftMatch = { exists: boolean; accountId?: string; draft?: MessageRow } | { unknown: true };

/** Accounts, aliases and the connection policy: read through the accounts domain's store (#58). */
export interface SendAccounts {
  /** The user's account, or null (a non-UUID id is null, never an error). */
  account(userId: string, accountId: string): Promise<AccountRow | null>;
  alias(userId: string, accountId: string, aliasId: string): Promise<AliasRow | null>;
  /** The account address and its aliases' addresses, lower-cased, with the alias id. */
  ownAddresses(userId: string, accountId: string): Promise<Array<{ email: string; aliasId: string | null }>>;
  /** `allow_private_hosts`, `allow_insecure_tls`, `allow_nonstandard_ports` of `system_settings`. */
  connectionPolicy(): Promise<{
    allowPrivateHosts: boolean;
    allowInsecureTls: boolean;
    allowNonstandardPorts: boolean;
  }>;
}

/** The tables of the send side itself (messages, folders, contacts, signature images, preferences). */
export interface SendTables extends Omit<DraftBookkeeping, 'changed' | 'ownsAccount' | 'isEncrypted'> {
  /** The snippet of a row: null when none was computed yet, undefined without a row. */
  rowSnippet(accountId: string, folder: string, uid: number): Promise<string | null | undefined>;
  /** `users.preferences`. */
  preferences(userId: string): Promise<Record<string, unknown>>;
  /** A live (not deleted) message row of the user, or null. */
  message(userId: string, id: string): Promise<MessageRow | null>;
  /**
   * Adds flags the mail server confirmed to the row's synced flags, keeping whatever a sync wrote since.
   * A row gone meanwhile is left alone.
   */
  addRowFlags(id: string, flags: string[]): Promise<void>;
  /** The folder's role for read receipts: its special use or well-known name, lower-cased (`sent`, `junk`, ...). */
  folderRole(accountId: string, folder: string): Promise<string>;
  /** The Sent folder: mapping when it names a selectable folder, else `\Sent`. */
  sentFolder(accountId: string): Promise<string | null>;
  writeSentRow(
    accountId: string,
    folder: string,
    uid: number,
    meta: SentRowMeta,
    reaction?: { emoji: string },
  ): Promise<void>;
  learnRecipients(userId: string, addresses: string[], at: Date): Promise<void>;
  /**
   * The fingerprint of a mail about to be sent and the hashed addresses of its envelope
   * (specs/api/mail-sender-verified.md). Nothing is kept for a From the user has not verified: accounts and aliases
   * take any address, and a seal vouches for it.
   */
  recordSeal(userId: string, seal: Seal): Promise<void>;
  /** Reactions already sent from `own` addresses in reply to `inReplyTo`: distinct emojis, and whether `emoji` is one. */
  reactionsSent(
    accountId: string,
    inReplyTo: string,
    own: string[],
    emoji: string,
  ): Promise<{ count: number; same: boolean }>;
  /** For each Inbox id of the user: the reply draft found in the cache. Ids that are not Inbox rows are left out. */
  replyDrafts(q: ReplyDraftQuery): Promise<Map<string, ReplyDraftMatch>>;
  signatureImages(userId: string, ids: string[]): Promise<SignatureImageRow[]>;
  /** Stores an image, or answers `quota` when the user is over 50 images or 20 MB. */
  addSignatureImage(userId: string, img: Omit<SignatureImageRow, 'id'>): Promise<{ id: string } | 'quota'>;
}

export type SendStore = SendAccounts & SendTables;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** SendAccounts on the accounts domain's store (`AppDeps.mailAccounts.store`). */
export function accountsOf(store: AccountStore): SendAccounts {
  const account = async (userId: string, accountId: string): Promise<AccountRow | null> => {
    if (!UUID.test(accountId)) return null;
    const a = await store.find(userId, accountId);
    // The stored access token is never used to send: an OAuth account gets a fresh one from the
    // TokenProvider (oauth/tokens.ts) in smtpConnector, or answers 502 when none is wired.
    return a ? { ...a, enabled: a.enabled !== false, oauth_access_token: null } : null;
  };
  return {
    account,
    async alias(userId, accountId, aliasId) {
      if (!UUID.test(aliasId)) return null;
      const a = await store.findAlias(userId, accountId, aliasId);
      return a
        ? {
            id: a.id,
            account_id: a.account_id,
            name: a.name,
            email: a.email,
            reply_to: a.reply_to,
            signature: a.signature,
          }
        : null;
    },
    async ownAddresses(userId, accountId) {
      const a = await account(userId, accountId);
      if (!a) return [];
      const aliases = await store.aliasesOf([accountId]);
      return [
        { email: a.email_address.toLowerCase(), aliasId: null },
        ...aliases.map((x) => ({ email: x.email.toLowerCase(), aliasId: x.id })),
      ];
    },
    connectionPolicy: () => store.connectionSettings(),
  };
}

/** One SendStore from the accounts adapter and the send side's tables (a class instance keeps its methods). */
export function sendStore(accounts: SendAccounts, tables: SendTables): SendStore {
  const out: Record<string, unknown> = { ...accounts };
  const t = tables as unknown as Record<string, unknown>;
  for (
    let proto = Object.getPrototypeOf(tables);
    proto && proto !== Object.prototype;
    proto = Object.getPrototypeOf(proto)
  ) {
    for (const k of Object.getOwnPropertyNames(proto)) {
      if (k !== 'constructor' && typeof t[k] === 'function' && !(k in out))
        out[k] = (t[k] as () => unknown).bind(tables);
    }
  }
  return out as unknown as SendStore;
}
