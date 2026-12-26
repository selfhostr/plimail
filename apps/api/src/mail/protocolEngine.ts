// The engine the API talks to: routes every MailEngine call by the account's `protocol`. IMAP accounts go
// to the IMAP engine untouched (same object, same arguments, same results); JMAP accounts to the JMAP engine
// when one is given (read-only: it refuses every write itself). An account of any other protocol (a value the
// old backend stored without checking, or JMAP without an engine) is refused loudly instead of being run as
// IMAP or left looking idle:
// - `health` says `failed` with the reason as `problem`, so /api/health reports the instance degraded;
// - `start` records the reason as the account's sync error (shown in the account list) and logs it;
// - `reconnect` and every action on its mail throw UnsupportedProtocolError.
// An account's protocol never changes: the accounts that are not IMAP are read once at boot (`load`), and a
// JMAP account created later is added with `register` before it starts.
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
import { JmapReadOnlyError } from '@plimail/jmap';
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
  if (protocol === 'imap' || protocol === 'jmap') return null;
  return 'Unknown protocol: only imap and jmap accounts can be added';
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
  'promotionEvidence',
  'syncNow',
  'reloadSyncSelection',
] as const;
const EXTRAS_BY_REFS = ['copy', 'setKeywords', 'setFlagsReport'] as const;
const EXTRAS_BY_REF = ['readPartWindow'] as const;
/** Synchronous, account first; an unsupported account reads null. */
const SYNC_EXTRAS = ['statusCadence', 'bodyIndexProgress', 'backgroundBusy', 'statusFreshness'] as const;

/** The JMAP engine: MailEngine plus the extras it has. */
export type JmapEngineLike = MailEngine & Partial<Record<ForwardedExtra, unknown>>;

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
  private readonly jmap: JmapEngineLike | null;
  private readonly directory: ProtocolDirectory;
  private readonly log: Logger;
  /** Accounts that are not IMAP, with their protocol. */
  private readonly unsupported = new Map<string, string>();

  constructor(
    imap: MailEngine,
    directory: ProtocolDirectory,
    log: Logger,
    opts: { jmap?: JmapEngineLike } = {},
  ) {
    this.imap = imap;
    this.jmap = opts.jmap ?? null;
    this.directory = directory;
    this.log = log;
    const self = this as unknown as Record<string, unknown>;
    const pickOf =
      (target: unknown) =>
      (name: string): AnyFn | null => {
        const fn = (target as Record<string, unknown> | null)?.[name];
        return typeof fn === 'function' ? (fn as AnyFn) : null;
      };
    const pick = pickOf(imap);
    const pickJmap = pickOf(this.jmap);
    // An extra is offered when the IMAP engine has it (the routes see what they saw before); a JMAP account
    // gets the JMAP engine's, or the refusal when it has none.
    const route = (name: string, accountId: string, fn: AnyFn, args: unknown[]) => {
      if (this.isJmap(accountId)) {
        const j = pickJmap(name);
        if (j) return j.call(this.jmap, ...args);
      }
      this.guard(accountId);
      return fn.call(imap, ...args);
    };
    for (const name of EXTRAS_BY_ACCOUNT) {
      const fn = pick(name);
      if (fn) {
        self[name] = async (accountId: string, ...rest: unknown[]) =>
          route(name, accountId, fn, [accountId, ...rest]);
      }
    }
    for (const name of EXTRAS_BY_REFS) {
      const fn = pick(name);
      if (fn) {
        self[name] = async (refs: MessageRef[], ...rest: unknown[]) => {
          const owner = this.oneEngineFor(refs);
          return route(name, owner, fn, [refs, ...rest]);
        };
      }
    }
    for (const name of EXTRAS_BY_REF) {
      const fn = pick(name);
      if (fn) {
        self[name] = async (ref: MessageRef, ...rest: unknown[]) =>
          route(name, ref.accountId, fn, [ref, ...rest]);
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

  /** A JMAP account the JMAP engine runs. */
  private isJmap(accountId: string): boolean {
    return this.jmap !== null && this.unsupported.get(accountId) === 'jmap';
  }

  /**
   * The account whose engine takes a batch of refs. A batch is one engine's: refs of a JMAP account mixed
   * with others are refused whole, before anything is sent anywhere.
   */
  private oneEngineFor(refs: MessageRef[]): string {
    const first = refs[0]?.accountId ?? '';
    const jmap = refs.some((r) => this.isJmap(r.accountId));
    if (jmap && refs.some((r) => !this.isJmap(r.accountId))) throw new JmapReadOnlyError();
    if (!jmap) this.guardRefs(refs);
    return first;
  }

  /** The engine of a JMAP account, or null. */
  private jmapFor(accountId: string): JmapEngineLike | null {
    return this.isJmap(accountId) ? this.jmap : null;
  }

  /** A JMAP account created after boot: routed to the JMAP engine from now on (before it starts). */
  register(accountId: string, protocol: string): void {
    if (protocol === 'imap') return;
    this.unsupported.set(accountId, protocol);
  }

  /** Reads the accounts that are not IMAP. Call before any account starts; a failure must stop the boot. */
  async load(): Promise<void> {
    const rows = await this.directory.nonImapAccounts();
    for (const r of rows) this.unsupported.set(r.id, r.protocol);
    const refused = rows.filter((r) => !this.isJmap(r.id));
    if (refused.length) {
      this.log.warn(
        { accounts: refused.map((r) => ({ id: r.id, protocol: r.protocol })) },
        'mail accounts of an unsupported protocol: they do not sync',
      );
    }
  }

  /** The protocol the engine routes the account by. */
  protocolOf(accountId: string): string {
    return this.unsupported.get(accountId) ?? 'imap';
  }

  /** Throws for an account no engine runs (JMAP accounts are the JMAP engine's, checked before). */
  private guard(accountId: string): void {
    if (this.unsupported.has(accountId)) {
      throw new UnsupportedProtocolError(accountId, this.protocolOf(accountId));
    }
  }

  private guardRefs(refs: MessageRef[]): void {
    for (const ref of refs) this.guard(ref.accountId);
  }

  /** The engine for a batch of refs, all of one engine (see `oneEngineFor`). */
  private engineForRefs(refs: MessageRef[]): MailEngine {
    if (refs.length === 0) return this.imap;
    return this.jmapFor(this.oneEngineFor(refs)) ?? this.imap;
  }

  /** The engine of an account; throws for one no engine runs. */
  private engineFor(accountId: string): MailEngine {
    const jmap = this.jmapFor(accountId);
    if (jmap) return jmap;
    this.guard(accountId);
    return this.imap;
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
    const jmap = this.jmapFor(accountId);
    if (jmap) return jmap.start(accountId);
    // Resolves: the API starts every account of a user on each WebSocket connect, and one that cannot run must
    // not fail the others. The reason is on the account and in the health report.
    if (this.unsupported.has(accountId)) {
      await this.refuse(accountId);
      return;
    }
    return this.imap.start(accountId);
  }

  async stop(accountId: string): Promise<void> {
    const jmap = this.jmapFor(accountId);
    if (jmap) return jmap.stop(accountId);
    if (this.unsupported.has(accountId)) return;
    return this.imap.stop(accountId);
  }

  async reconnect(accountId: string): Promise<void> {
    const jmap = this.jmapFor(accountId);
    if (jmap) return jmap.reconnect(accountId);
    if (this.unsupported.has(accountId)) throw await this.refuse(accountId);
    return this.imap.reconnect(accountId);
  }

  async reindex(accountId: string): Promise<void> {
    return this.engineFor(accountId).reindex(accountId);
  }

  async syncFolders(accountId: string): Promise<void> {
    return this.engineFor(accountId).syncFolders(accountId);
  }

  async syncFolder(accountId: string, folder: string): Promise<void> {
    return this.engineFor(accountId).syncFolder(accountId, folder);
  }

  async fetchBody(ref: MessageRef, opts?: FetchBodyOptions) {
    return this.engineFor(ref.accountId).fetchBody(ref, opts);
  }

  async fetchParts(ref: MessageRef, partIds: string[]) {
    return this.engineFor(ref.accountId).fetchParts(ref, partIds);
  }

  async fetchRaw(ref: MessageRef): Promise<Uint8Array> {
    return this.engineFor(ref.accountId).fetchRaw(ref);
  }

  fetchHeaders(ref: MessageRef): Promise<Uint8Array>;
  fetchHeaders(ref: MessageRef, opts: { withFlags: true }): Promise<HeadersWithFlags>;
  async fetchHeaders(ref: MessageRef, opts?: { withFlags: true }): Promise<Uint8Array | HeadersWithFlags> {
    const engine = this.engineFor(ref.accountId);
    return opts ? engine.fetchHeaders(ref, opts) : engine.fetchHeaders(ref);
  }

  async findUidByMessageId(
    accountId: string,
    folder: string,
    messageId: string,
    opts?: { since?: Date },
  ): Promise<number | null> {
    return this.engineFor(accountId).findUidByMessageId(accountId, folder, messageId, opts);
  }

  async findDrafts(accountId: string, folder: string, query: DraftQuery): Promise<MessageRef[]> {
    return this.engineFor(accountId).findDrafts(accountId, folder, query);
  }

  async setFlags(refs: MessageRef[], flags: Flag[], mode: 'add' | 'remove'): Promise<void> {
    return this.engineForRefs(refs).setFlags(refs, flags, mode);
  }

  async move(refs: MessageRef[], target: string) {
    return this.engineForRefs(refs).move(refs, target);
  }

  /** In memory only: a guard over refs no engine runs holds nothing, as no sync of theirs runs. */
  guardMove(refs: MessageRef[]): MoveGuard {
    if (refs.some((r) => this.isJmap(r.accountId))) {
      const jmap = this.jmap as JmapEngineLike;
      const mine = refs.filter((r) => this.isJmap(r.accountId));
      const others = refs.filter((r) => !this.isJmap(r.accountId));
      const a = jmap.guardMove(mine);
      const b = this.imap.guardMove(others);
      return {
        release() {
          a.release();
          b.release();
        },
      };
    }
    return this.imap.guardMove(refs);
  }

  async remove(refs: MessageRef[]) {
    return this.engineForRefs(refs).remove(refs);
  }

  async removeDraft(accountId: string, folder: string, uid: number) {
    return this.engineFor(accountId).removeDraft(accountId, folder, uid);
  }

  async emptyFolder(accountId: string, folder: string): Promise<number> {
    return this.engineFor(accountId).emptyFolder(accountId, folder);
  }

  async append(accountId: string, folder: string, raw: Uint8Array, flags: Flag[], internalDate?: Date) {
    return this.engineFor(accountId).append(accountId, folder, raw, flags, internalDate);
  }

  async markAllRead(accountId: string, folder: string, options?: MarkAllReadOptions) {
    return this.engineFor(accountId).markAllRead(accountId, folder, options);
  }

  reindexRunning(accountId: string): boolean {
    const jmap = this.jmapFor(accountId);
    if (jmap) return jmap.reindexRunning(accountId);
    if (this.unsupported.has(accountId)) return false;
    return this.imap.reindexRunning(accountId);
  }

  async applyInboxRules(accountId: string, rowIds: string[], options?: InboxRulesOptions) {
    return this.engineFor(accountId).applyInboxRules(accountId, rowIds, options);
  }

  health(accountId: string): AccountHealth {
    const jmap = this.jmapFor(accountId);
    if (jmap) return jmap.health(accountId);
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

  /** Database only: the categories of rows of any account. */
  setCategory(userId: string, messageRowIds: string[], category: MessageCategory): Promise<string[]> {
    return this.imap.setCategory(userId, messageRowIds, category);
  }

  async recategorize(accountId: string): Promise<number | null> {
    return this.engineFor(accountId).recategorize(accountId);
  }

  invalidateCategories(userId: string): void {
    this.imap.invalidateCategories(userId);
    this.jmap?.invalidateCategories(userId);
  }

  on<T extends EngineEventType>(type: T, fn: (event: EngineEventOf<T>) => void): () => void {
    const off = this.imap.on(type, fn);
    const offJmap = this.jmap?.on(type, fn);
    return () => {
      off();
      offJmap?.();
    };
  }
}
