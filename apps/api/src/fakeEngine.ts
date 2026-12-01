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
  /** Decoded bytes of each MIME part, by part id. */
  parts: Map<string, { content: Uint8Array; contentType: string }>;
  headers: string;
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

export type FakeCall = { method: string; args: unknown[] };

export class FakeMailEngine implements MailEngine {
  /** Every call, in order, for assertions. */
  readonly calls: FakeCall[] = [];
  private readonly accounts = new Map<string, Map<string, FakeFolder>>();
  private readonly running = new Set<string>();
  private readonly errors = new Map<string, string>();
  private readonly listeners = new Map<EngineEvent['type'], Set<(e: EngineEvent) => void>>();
  private readonly failures = new Map<string, Error>();

  // ── Test helpers ──

  /** Adds a message and returns its UID. */
  seed(
    accountId: string,
    folder: string,
    msg: {
      messageId: string | null;
      flags?: string[];
      body?: Partial<StoredBody>;
      raw?: Uint8Array;
      parts?: Record<string, { content: Uint8Array; contentType: string }>;
      headers?: string;
    },
  ): number {
    const f = this.folder(accountId, folder, true);
    const uid = f.uidNext++;
    f.messages.set(uid, {
      uid,
      messageId: msg.messageId,
      flags: new Set(msg.flags ?? []),
      raw: msg.raw ?? new Uint8Array(),
      body: { html: null, text: null, attachments: [], ...msg.body },
      parts: new Map(Object.entries(msg.parts ?? {})),
      headers: msg.headers ?? (msg.messageId ? `Message-ID: <${msg.messageId}>` : ''),
    });
    return uid;
  }

  /** Makes the next call of `method` throw `error` (once). */
  failNext(method: string, error: Error = new Error(`${method} failed`)): void {
    this.failures.set(method, error);
  }

  /** Creates an empty folder (an existing one is kept). */
  addFolder(accountId: string, folder: string): void {
    this.folder(accountId, folder, true);
  }

  /** Folder paths of an account. */
  folders(accountId: string): string[] {
    return [...(this.accounts.get(accountId)?.keys() ?? [])];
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
    this.record('start', [accountId]);
    if (this.running.has(accountId)) return;
    this.running.add(accountId);
    this.errors.delete(accountId);
    if (!this.accounts.has(accountId)) this.accounts.set(accountId, new Map());
  }

  async stop(accountId: string): Promise<void> {
    this.record('stop', [accountId]);
    this.running.delete(accountId);
  }

  async syncFolder(accountId: string, folder: string): Promise<void> {
    this.record('syncFolder', [accountId, folder]);
    this.folder(accountId, folder, false);
    this.emit({ type: 'sync_complete', accountId, folder });
  }

  async fetchBody(ref: MessageRef): Promise<StoredBody> {
    this.record('fetchBody', [ref]);
    return structuredClone(this.message(ref).body);
  }

  async setFlags(refs: MessageRef[], flags: Flag[], mode: 'add' | 'remove'): Promise<void> {
    this.record('setFlags', [refs, flags, mode]);
    for (const ref of refs) {
      const msg = this.message(ref);
      for (const flag of flags) {
        if (mode === 'add') msg.flags.add(flag);
        else msg.flags.delete(flag);
      }
    }
  }

  async move(refs: MessageRef[], target: string): Promise<MoveResult> {
    this.record('move', [refs, target]);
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
    this.record('remove', [refs]);
    for (const ref of refs) this.checked(ref);
    for (const ref of refs) this.folder(ref.accountId, ref.folder, false).messages.delete(ref.uid);
  }

  async append(accountId: string, folder: string, raw: Uint8Array, flags: Flag[]): Promise<number> {
    this.record('append', [accountId, folder, raw, flags]);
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

  // ── Capabilities proposed in #41 (not in MailEngine yet; see apps/api/src/mail/engine.ts) ──

  async fetchRaw(ref: MessageRef): Promise<Uint8Array> {
    this.record('fetchRaw', [ref]);
    return this.message(ref).raw;
  }

  async fetchPart(
    ref: MessageRef,
    partId: string,
  ): Promise<{ content: Uint8Array; contentType: string } | null> {
    this.record('fetchPart', [ref, partId]);
    return this.message(ref).parts.get(partId) ?? null;
  }

  async fetchHeaders(ref: MessageRef): Promise<string> {
    this.record('fetchHeaders', [ref]);
    return this.message(ref).headers;
  }

  async copy(
    refs: MessageRef[],
    target: string,
  ): Promise<Array<{ from: MessageRef; newUid: number | null }>> {
    this.record('copy', [refs, target]);
    const dest = this.folder(refs[0]?.accountId ?? '', target, false);
    return refs.map((from) => {
      const msg = this.message(from);
      const newUid = dest.uidNext++;
      dest.messages.set(newUid, { ...msg, uid: newUid, flags: new Set(msg.flags) });
      return { from, newUid };
    });
  }

  async createFolder(accountId: string, path: string): Promise<string> {
    this.record('createFolder', [accountId, path]);
    this.folder(accountId, path, true);
    return path;
  }

  async renameFolder(accountId: string, oldPath: string, newPath: string): Promise<void> {
    this.record('renameFolder', [accountId, oldPath, newPath]);
    this.folder(accountId, oldPath, false);
    const account = this.accounts.get(accountId) as Map<string, FakeFolder>;
    for (const [path, f] of [...account]) {
      if (path !== oldPath && !path.startsWith(`${oldPath}/`)) continue;
      account.delete(path);
      account.set(newPath + path.slice(oldPath.length), f);
    }
  }

  async deleteFolder(accountId: string, path: string): Promise<void> {
    this.record('deleteFolder', [accountId, path]);
    this.folder(accountId, path, false);
    this.accounts.get(accountId)?.delete(path);
  }

  async emptyFolder(accountId: string, path: string): Promise<void> {
    this.record('emptyFolder', [accountId, path]);
    this.folder(accountId, path, false).messages.clear();
  }

  async syncFolders(accountId: string): Promise<void> {
    this.record('syncFolders', [accountId]);
    this.emit({ type: 'folders_synced', accountId });
  }

  // ── Internals ──

  /** Records a call, then throws the failure `failNext` armed for it, if any. */
  private record(method: string, args: unknown[]): void {
    this.calls.push({ method, args });
    const err = this.failures.get(method);
    if (err) {
      this.failures.delete(method);
      throw err;
    }
  }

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
