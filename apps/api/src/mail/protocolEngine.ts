// The engine the API talks to: routes every MailEngine call by the account's `protocol`. IMAP accounts go
// to the IMAP engine untouched (same object, same arguments, same results). No other protocol has an engine
// yet (JMAP's sync is lot 5 of docs/JMAP-PLAN.md), so an account of any other protocol, JMAP or a value the
// old backend stored without checking, is refused loudly instead of being run as IMAP or left looking idle:
// - `health` says `failed` with the reason as `problem`, so /api/health reports the instance degraded;
// - `start` records the reason as the account's sync error (shown in the account list) and logs it;
// - `reconnect` and every action on its mail throw UnsupportedProtocolError.
// New accounts can only be IMAP (routes/accounts.ts), and an account's protocol never changes, so the set
// of such accounts is read once at boot (`load`) and can only shrink.
//
// Capabilities beyond MailEngine (mail/engine.ts EngineExtras, `statusCadence`) are forwarded only when the
// IMAP engine has them, so the routes see the same capabilities as before. protocolEngine.test.ts fails when
// the IMAP engine gains a public method this class neither forwards nor lists as not forwarded.
import type {
  AccountHealth,
  DraftQuery,
  EngineEventOf,
  EngineEventType,
  FetchBodyOptions,
  Flag,
  HeadersWithFlags,
  InboxRulesOptions,
  MailEngine,
  MarkAllReadOptions,
  MessageCategory,
  MessageRef,
  MoveGuard,
} from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';

/** The protocols an account row may name. */
export const ACCOUNT_PROTOCOLS = ['imap', 'jmap'] as const;
export type AccountProtocol = (typeof ACCOUNT_PROTOCOLS)[number];

/** Why an account of `protocol` does not sync, in the words the account list and the health report show. */
export function unsupportedProtocolMessage(protocol: string): string {
  if (protocol === 'jmap') return 'JMAP accounts are not supported yet: this account does not sync';
  return `Accounts of protocol "${protocol}" are not supported: this account does not sync`;
}

/**
 * Why an account of `protocol` cannot be created or tested today, or null for IMAP. JMAP is refused until its
 * engine exists: an account that cannot sync must not be created looking like one that does.
 */
export function protocolRefusal(protocol: string): string | null {
  if (protocol === 'imap') return null;
  if (protocol === 'jmap') return 'JMAP accounts are not supported yet';
  return 'Unknown protocol: only imap accounts can be added';
}

export class UnsupportedProtocolError extends Error {
  override name = 'UnsupportedProtocolError';
  readonly accountId: string;
  readonly protocol: string;

  constructor(accountId: string, protocol: string) {
    super(unsupportedProtocolMessage(protocol));
    this.accountId = accountId;
    this.protocol = protocol;
  }
}

/** Where the engine reads which accounts are not IMAP, and records why they do not sync. */
export type ProtocolDirectory = {
  /** Every account whose protocol is not `imap`. */
  nonImapAccounts(): Promise<Array<{ id: string; protocol: string }>>;
  /** Stores the reason as the account's sync error, as the IMAP engine stores its own. */
  recordUnsupported(accountId: string, message: string): Promise<void>;
};

export function pgProtocolDirectory(db: Database): ProtocolDirectory {
  return {
    async nonImapAccounts() {
      const rows = await db
        .selectFrom('email_accounts')
        .select(['id', 'protocol'])
        .where('protocol', '<>', 'imap')
        .execute();
      return rows.map((r) => ({ id: r.id, protocol: r.protocol }));
    },
    async recordUnsupported(accountId, message) {
      await db
        .updateTable('email_accounts')
        .set({ sync_error: message, sync_error_code: null })
        .where('id', '=', accountId)
        .where(sql<boolean>`sync_error IS DISTINCT FROM ${message}`)
        .execute();
    },
  };
}

/** Capabilities of the IMAP engine outside MailEngine, by what names their account. */
const EXTRAS_BY_ACCOUNT = [
  'createFolder',
  'renameFolder',
  'deleteFolder',
  'supportsUidExpunge',
  'syncNow',
  'reloadSyncSelection',
] as const;
const EXTRAS_BY_REFS = ['copy', 'setKeywords'] as const;
const EXTRAS_BY_REF = ['readPartWindow'] as const;
/** Synchronous, account first; an unsupported account reads null. */
const SYNC_EXTRAS = ['statusCadence'] as const;

/** Every capability name this class forwards, for the test that keeps it in step with the IMAP engine. */
export const FORWARDED_EXTRAS = [
  ...EXTRAS_BY_ACCOUNT,
  ...EXTRAS_BY_REFS,
  ...EXTRAS_BY_REF,
  ...SYNC_EXTRAS,
] as const;
export type ForwardedExtra = (typeof FORWARDED_EXTRAS)[number];

type AnyFn = (...args: unknown[]) => unknown;

export class ProtocolEngine implements MailEngine {
  private readonly imap: MailEngine;
  private readonly directory: ProtocolDirectory;
  private readonly log: Logger;
  /** Accounts that are not IMAP, with their protocol. */
  private readonly unsupported = new Map<string, string>();

  constructor(imap: MailEngine, directory: ProtocolDirectory, log: Logger) {
    this.imap = imap;
    this.directory = directory;
    this.log = log;
    const self = this as unknown as Record<string, unknown>;
    const engine = imap as unknown as Record<string, unknown>;
    const pick = (name: string): AnyFn | null => {
      const fn = engine[name];
      return typeof fn === 'function' ? (fn as AnyFn) : null;
    };
    for (const name of EXTRAS_BY_ACCOUNT) {
      const fn = pick(name);
      if (fn) {
        self[name] = async (accountId: string, ...rest: unknown[]) => {
          this.guard(accountId);
          return fn.call(imap, accountId, ...rest);
        };
      }
    }
    for (const name of EXTRAS_BY_REFS) {
      const fn = pick(name);
      if (fn) {
        self[name] = async (refs: MessageRef[], ...rest: unknown[]) => {
          this.guardRefs(refs);
          return fn.call(imap, refs, ...rest);
        };
      }
    }
    for (const name of EXTRAS_BY_REF) {
      const fn = pick(name);
      if (fn) {
        self[name] = async (ref: MessageRef, ...rest: unknown[]) => {
          this.guard(ref.accountId);
          return fn.call(imap, ref, ...rest);
        };
      }
    }
    for (const name of SYNC_EXTRAS) {
      const fn = pick(name);
      if (fn) {
        self[name] = (accountId: string, ...rest: unknown[]) =>
          this.unsupported.has(accountId) ? null : fn.call(imap, accountId, ...rest);
      }
    }
  }

  /** Reads the accounts that are not IMAP. Call before any account starts; a failure must stop the boot. */
  async load(): Promise<void> {
    const rows = await this.directory.nonImapAccounts();
    for (const r of rows) this.unsupported.set(r.id, r.protocol);
    if (rows.length) {
      this.log.warn(
        { accounts: rows.map((r) => ({ id: r.id, protocol: r.protocol })) },
        'mail accounts of an unsupported protocol: they do not sync',
      );
    }
  }

  /** The protocol the engine routes the account by. */
  protocolOf(accountId: string): string {
    return this.unsupported.get(accountId) ?? 'imap';
  }

  private guard(accountId: string): void {
    if (this.unsupported.has(accountId)) {
      throw new UnsupportedProtocolError(accountId, this.protocolOf(accountId));
    }
  }

  private guardRefs(refs: MessageRef[]): void {
    for (const ref of refs) this.guard(ref.accountId);
  }

  private async refuse(accountId: string): Promise<UnsupportedProtocolError> {
    const err = new UnsupportedProtocolError(accountId, this.protocolOf(accountId));
    try {
      await this.directory.recordUnsupported(accountId, err.message);
    } catch (e) {
      this.log.error({ err: e, accountId }, 'could not record why the account does not sync');
    }
    this.log.warn({ accountId, protocol: err.protocol }, 'mail account not started: unsupported protocol');
    return err;
  }

  async start(accountId: string): Promise<void> {
    // Resolves: the API starts every account of a user on each WebSocket connect, and one that cannot run must
    // not fail the others. The reason is on the account and in the health report.
    if (this.unsupported.has(accountId)) {
      await this.refuse(accountId);
      return;
    }
    return this.imap.start(accountId);
  }

  async stop(accountId: string): Promise<void> {
    if (this.unsupported.has(accountId)) return;
    return this.imap.stop(accountId);
  }

  async reconnect(accountId: string): Promise<void> {
    if (this.unsupported.has(accountId)) throw await this.refuse(accountId);
    return this.imap.reconnect(accountId);
  }

  async reindex(accountId: string): Promise<void> {
    this.guard(accountId);
    return this.imap.reindex(accountId);
  }

  async syncFolders(accountId: string): Promise<void> {
    this.guard(accountId);
    return this.imap.syncFolders(accountId);
  }

  async syncFolder(accountId: string, folder: string): Promise<void> {
    this.guard(accountId);
    return this.imap.syncFolder(accountId, folder);
  }

  async fetchBody(ref: MessageRef, opts?: FetchBodyOptions) {
    this.guard(ref.accountId);
    return this.imap.fetchBody(ref, opts);
  }

  async fetchParts(ref: MessageRef, partIds: string[]) {
    this.guard(ref.accountId);
    return this.imap.fetchParts(ref, partIds);
  }

  async fetchRaw(ref: MessageRef): Promise<Uint8Array> {
    this.guard(ref.accountId);
    return this.imap.fetchRaw(ref);
  }

  fetchHeaders(ref: MessageRef): Promise<Uint8Array>;
  fetchHeaders(ref: MessageRef, opts: { withFlags: true }): Promise<HeadersWithFlags>;
  async fetchHeaders(ref: MessageRef, opts?: { withFlags: true }): Promise<Uint8Array | HeadersWithFlags> {
    this.guard(ref.accountId);
    return opts ? this.imap.fetchHeaders(ref, opts) : this.imap.fetchHeaders(ref);
  }

  async findUidByMessageId(accountId: string, folder: string, messageId: string): Promise<number | null> {
    this.guard(accountId);
    return this.imap.findUidByMessageId(accountId, folder, messageId);
  }

  async findDrafts(accountId: string, folder: string, query: DraftQuery): Promise<MessageRef[]> {
    this.guard(accountId);
    return this.imap.findDrafts(accountId, folder, query);
  }

  async setFlags(refs: MessageRef[], flags: Flag[], mode: 'add' | 'remove'): Promise<void> {
    this.guardRefs(refs);
    return this.imap.setFlags(refs, flags, mode);
  }

  async move(refs: MessageRef[], target: string) {
    this.guardRefs(refs);
    return this.imap.move(refs, target);
  }

  /** In memory only: a guard over refs of another protocol holds nothing, as no sync of theirs runs. */
  guardMove(refs: MessageRef[]): MoveGuard {
    return this.imap.guardMove(refs);
  }

  async remove(refs: MessageRef[]) {
    this.guardRefs(refs);
    return this.imap.remove(refs);
  }

  async removeDraft(accountId: string, folder: string, uid: number) {
    this.guard(accountId);
    return this.imap.removeDraft(accountId, folder, uid);
  }

  async emptyFolder(accountId: string, folder: string): Promise<number> {
    this.guard(accountId);
    return this.imap.emptyFolder(accountId, folder);
  }

  async append(accountId: string, folder: string, raw: Uint8Array, flags: Flag[], internalDate?: Date) {
    this.guard(accountId);
    return this.imap.append(accountId, folder, raw, flags, internalDate);
  }

  async markAllRead(accountId: string, folder: string, options?: MarkAllReadOptions) {
    this.guard(accountId);
    return this.imap.markAllRead(accountId, folder, options);
  }

  reindexRunning(accountId: string): boolean {
    if (this.unsupported.has(accountId)) return false;
    return this.imap.reindexRunning(accountId);
  }

  async applyInboxRules(accountId: string, rowIds: string[], options?: InboxRulesOptions) {
    this.guard(accountId);
    return this.imap.applyInboxRules(accountId, rowIds, options);
  }

  health(accountId: string): AccountHealth {
    if (!this.unsupported.has(accountId)) return this.imap.health(accountId);
    const problem = unsupportedProtocolMessage(this.protocolOf(accountId));
    return {
      connected: false,
      idling: false,
      mode: null,
      lastSyncAt: null,
      lastError: problem,
      cooldownUntil: null,
      state: 'failed',
      problem,
      lastSyncAgeMs: 0,
    };
  }

  setCategory(userId: string, messageRowIds: string[], category: MessageCategory): Promise<string[]> {
    return this.imap.setCategory(userId, messageRowIds, category);
  }

  async recategorize(accountId: string): Promise<number | null> {
    this.guard(accountId);
    return this.imap.recategorize(accountId);
  }

  invalidateCategories(userId: string): void {
    this.imap.invalidateCategories(userId);
  }

  on<T extends EngineEventType>(type: T, fn: (event: EngineEventOf<T>) => void): () => void {
    return this.imap.on(type, fn);
  }
}
