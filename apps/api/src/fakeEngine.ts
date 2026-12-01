// An in-memory MailEngine for the API tests (and the mail routes, #17) until the IMAP engine is wired.
// It keeps the guarantees the interface documents: move and remove refuse when the Message-ID found at
// the UID differs from the one the caller holds, and start is idempotent.
import type { EngineEvent, MailEngine, MessageRef } from '@plimail/contract';

type Flag = Parameters<MailEngine['setFlags']>[1][number];
type StoredBody = Awaited<ReturnType<MailEngine['fetchBody']>>;
type MoveResult = Awaited<ReturnType<MailEngine['move']>>;
type AccountHealth = ReturnType<MailEngine['health']>;

export type FakeMessage = {
  uid: number;
  messageId: string | null;
  flags: Set<string>;
  raw: Uint8Array;
  body: StoredBody;
};

type FakeFolder = { uidNext: number; messages: Map<number, FakeMessage> };

/** Thrown by move and remove when the server copy at the UID is not the caller's message. */
export class MessageMismatchError extends Error {
  override name = 'MessageMismatchError';
}

/** Thrown when a ref names an account, folder or UID that does not exist. */
export class NotFoundError extends Error {
  override name = 'NotFoundError';
}

export type FakeCall = { method: keyof MailEngine; args: unknown[] };

export class FakeMailEngine implements MailEngine {
  /** Every call, in order, for assertions. */
  readonly calls: FakeCall[] = [];
  private readonly accounts = new Map<string, Map<string, FakeFolder>>();
  private readonly running = new Set<string>();
  private readonly errors = new Map<string, string>();
  private readonly listeners = new Map<EngineEvent['type'], Set<(e: EngineEvent) => void>>();

  // ── Test helpers ──

  /** Adds a message and returns its UID. */
  seed(
    accountId: string,
    folder: string,
    msg: { messageId: string | null; flags?: string[]; body?: Partial<StoredBody>; raw?: Uint8Array },
  ): number {
    const f = this.folder(accountId, folder, true);
    const uid = f.uidNext++;
    f.messages.set(uid, {
      uid,
      messageId: msg.messageId,
      flags: new Set(msg.flags ?? []),
      raw: msg.raw ?? new Uint8Array(),
      body: { html: null, text: null, attachments: [], ...msg.body },
    });
    return uid;
  }

  /** The messages of a folder, by UID. */
  messages(accountId: string, folder: string): FakeMessage[] {
    return [...(this.accounts.get(accountId)?.get(folder)?.messages.values() ?? [])];
  }

  /** Delivers an event to the listeners, as the real engine would. */
  emit(event: EngineEvent): void {
    for (const fn of this.listeners.get(event.type) ?? []) fn(event);
  }

  /** Makes the account fail: `account_error` now, and `health().lastError` until it is started again. */
  fail(accountId: string, error: string): void {
    this.errors.set(accountId, error);
    this.running.delete(accountId);
    this.emit({ type: 'account_error', accountId, error });
  }

  // ── MailEngine ──

  async start(accountId: string): Promise<void> {
    this.calls.push({ method: 'start', args: [accountId] });
    if (this.running.has(accountId)) return;
    this.running.add(accountId);
    this.errors.delete(accountId);
    if (!this.accounts.has(accountId)) this.accounts.set(accountId, new Map());
  }

  async stop(accountId: string): Promise<void> {
    this.calls.push({ method: 'stop', args: [accountId] });
    this.running.delete(accountId);
  }

  async syncFolder(accountId: string, folder: string): Promise<void> {
    this.calls.push({ method: 'syncFolder', args: [accountId, folder] });
    this.folder(accountId, folder, false);
    this.emit({ type: 'sync_complete', accountId, folder });
  }

  async fetchBody(ref: MessageRef): Promise<StoredBody> {
    this.calls.push({ method: 'fetchBody', args: [ref] });
    return structuredClone(this.message(ref).body);
  }

  async setFlags(refs: MessageRef[], flags: Flag[], mode: 'add' | 'remove'): Promise<void> {
    this.calls.push({ method: 'setFlags', args: [refs, flags, mode] });
    for (const ref of refs) {
      const msg = this.message(ref);
      for (const flag of flags) {
        if (mode === 'add') msg.flags.add(flag);
        else msg.flags.delete(flag);
      }
    }
  }

  async move(refs: MessageRef[], target: string): Promise<MoveResult> {
    this.calls.push({ method: 'move', args: [refs, target] });
    for (const ref of refs) this.checked(ref);
    const moved: MoveResult['moved'] = [];
    for (const ref of refs) {
      const msg = this.checked(ref);
      this.folder(ref.accountId, ref.folder, false).messages.delete(ref.uid);
      const dest = this.folder(ref.accountId, target, true);
      const newUid = dest.uidNext++;
      dest.messages.set(newUid, { ...msg, uid: newUid });
      moved.push({ from: ref, newUid });
    }
    return { moved };
  }

  async remove(refs: MessageRef[]): Promise<void> {
    this.calls.push({ method: 'remove', args: [refs] });
    for (const ref of refs) this.checked(ref);
    for (const ref of refs) this.folder(ref.accountId, ref.folder, false).messages.delete(ref.uid);
  }

  async append(accountId: string, folder: string, raw: Uint8Array, flags: Flag[]): Promise<number> {
    this.calls.push({ method: 'append', args: [accountId, folder, raw, flags] });
    return this.seed(accountId, folder, { messageId: null, flags, raw });
  }

  health(accountId: string): AccountHealth {
    const connected = this.running.has(accountId);
    return { connected, idling: connected, lastSyncAt: null, lastError: this.errors.get(accountId) ?? null };
  }

  on(type: EngineEvent['type'], fn: (event: EngineEvent) => void): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  }

  // ── Internals ──

  private folder(accountId: string, folder: string, create: boolean): FakeFolder {
    let account = this.accounts.get(accountId);
    if (!account) {
      if (!create) throw new NotFoundError(`unknown account ${accountId}`);
      account = new Map();
      this.accounts.set(accountId, account);
    }
    let f = account.get(folder);
    if (!f) {
      if (!create) throw new NotFoundError(`unknown folder ${folder}`);
      f = { uidNext: 1, messages: new Map() };
      account.set(folder, f);
    }
    return f;
  }

  private message(ref: MessageRef): FakeMessage {
    const msg = this.folder(ref.accountId, ref.folder, false).messages.get(ref.uid);
    if (!msg) throw new NotFoundError(`no message at UID ${ref.uid} in ${ref.folder}`);
    return msg;
  }

  /** The message at the UID, only when its Message-ID is the caller's. */
  private checked(ref: MessageRef): FakeMessage {
    const msg = this.message(ref);
    if (msg.messageId !== ref.messageId) {
      throw new MessageMismatchError(
        `UID ${ref.uid} in ${ref.folder} holds ${msg.messageId ?? 'no Message-ID'}, not ${ref.messageId ?? 'no Message-ID'}`,
      );
    }
    return msg;
  }
}
