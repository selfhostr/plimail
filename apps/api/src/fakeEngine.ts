// An in-memory MailEngine for the API tests (and the mail routes, #17) until the IMAP engine is wired.
// It keeps the guarantees the interface documents: a ref whose UIDVALIDITY or Message-ID does not match
// is reported and left untouched, reads refuse it, and start is idempotent.
import type {
  AccountHealth,
  DraftQuery,
  EngineEvent,
  EngineEventOf,
  EngineEventType,
  FetchedPart,
  Flag,
  MailEngine,
  MessageRef,
  MoveResult,
  RefusalReason,
  RemoveDraftOutcome,
  RemoveResult,
  StoredBody,
} from '@plimail/contract';

export type FakeMessage = {
  uid: number;
  messageId: string | null;
  flags: Set<string>;
  raw: Uint8Array;
  body: StoredBody;
  /** Parts readable with fetchParts, by part id. */
  parts: Map<string, FetchedPart>;
  inReplyTo: string | null;
  references: string[];
};

type FakeFolder = { uidValidity: number; uidNext: number; messages: Map<number, FakeMessage> };

/** Thrown by the reads when the server copy at the UID is not the caller's message. */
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
  private readonly listeners = new Map<EngineEventType, Set<(e: EngineEvent) => void>>();
  private nextUidValidity = 1;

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
      parts?: FetchedPart[];
      inReplyTo?: string | null;
      references?: string[];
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
      parts: new Map((msg.parts ?? []).map((p) => [p.partId, p])),
      inReplyTo: msg.inReplyTo ?? null,
      references: msg.references ?? [],
    });
    return uid;
  }

  /** The ref of a seeded message, with the folder's current UIDVALIDITY. */
  ref(accountId: string, folder: string, uid: number): MessageRef {
    const f = this.folder(accountId, folder, false);
    const msg = f.messages.get(uid);
    if (!msg) throw new NotFoundError(`no message at UID ${uid} in ${folder}`);
    return { accountId, folder, uid, uidValidity: f.uidValidity, messageId: msg.messageId };
  }

  /** Renumbers a folder, as a server does after a rebuild: every ref read before is now stale. */
  renumber(accountId: string, folder: string): void {
    this.folder(accountId, folder, false).uidValidity = this.nextUidValidity++;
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
    this.emit({ type: 'account_error', accountId, error, code: 'connection' });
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
  }

  async syncFolders(accountId: string): Promise<void> {
    this.calls.push({ method: 'syncFolders', args: [accountId] });
    if (!this.accounts.has(accountId)) throw new NotFoundError(`unknown account ${accountId}`);
  }

  async fetchBody(ref: MessageRef): Promise<StoredBody> {
    this.calls.push({ method: 'fetchBody', args: [ref] });
    return structuredClone(this.message(ref).body);
  }

  async fetchParts(ref: MessageRef, partIds: string[]): Promise<FetchedPart[]> {
    this.calls.push({ method: 'fetchParts', args: [ref, partIds] });
    const msg = this.readable(ref);
    return partIds.flatMap((id) => {
      const part = msg.parts.get(id);
      return part ? [structuredClone(part)] : [];
    });
  }

  async fetchRaw(ref: MessageRef): Promise<Uint8Array> {
    this.calls.push({ method: 'fetchRaw', args: [ref] });
    return this.readable(ref).raw.slice();
  }

  async findUidByMessageId(accountId: string, folder: string, messageId: string): Promise<number | null> {
    this.calls.push({ method: 'findUidByMessageId', args: [accountId, folder, messageId] });
    for (const msg of this.folder(accountId, folder, false).messages.values()) {
      if (msg.messageId === messageId) return msg.uid;
    }
    return null;
  }

  async findDrafts(accountId: string, folder: string, query: DraftQuery): Promise<MessageRef[]> {
    this.calls.push({ method: 'findDrafts', args: [accountId, folder, query] });
    const wanted = new Set([...(query.inReplyTo ?? []), ...(query.references ?? [])]);
    const f = this.folder(accountId, folder, false);
    return [...f.messages.values()]
      .filter(
        (m) => (m.inReplyTo !== null && wanted.has(m.inReplyTo)) || m.references.some((r) => wanted.has(r)),
      )
      .map((m) => ({ accountId, folder, uid: m.uid, uidValidity: f.uidValidity, messageId: m.messageId }));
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
    const result: MoveResult = { moved: [], failed: [] };
    for (const ref of refs) {
      if (ref.folder === target) {
        result.failed.push({ ref, reason: 'same_folder' });
        continue;
      }
      const check = this.check(ref);
      if (check === 'gone') {
        result.failed.push({ ref, reason: 'stale' });
        continue;
      }
      if (typeof check === 'string') {
        result.failed.push({ ref, reason: check });
        continue;
      }
      this.folder(ref.accountId, ref.folder, false).messages.delete(ref.uid);
      const dest = this.folder(ref.accountId, target, true);
      const newUid = dest.uidNext++;
      dest.messages.set(newUid, { ...check, uid: newUid });
      result.moved.push({ from: ref, newUid });
    }
    return result;
  }

  async remove(refs: MessageRef[]): Promise<RemoveResult> {
    this.calls.push({ method: 'remove', args: [refs] });
    return refs.map((ref) => {
      const check = this.check(ref);
      if (typeof check === 'string') return { ref, outcome: check };
      this.folder(ref.accountId, ref.folder, false).messages.delete(ref.uid);
      return { ref, outcome: 'removed' as const };
    });
  }

  async removeDraft(accountId: string, folder: string, uid: number): Promise<RemoveDraftOutcome> {
    this.calls.push({ method: 'removeDraft', args: [accountId, folder, uid] });
    const f = this.folder(accountId, folder, false);
    const msg = f.messages.get(uid);
    if (!msg) return 'gone';
    if (!msg.flags.has('\\Draft')) return 'not_a_draft';
    f.messages.delete(uid);
    return 'removed';
  }

  async emptyFolder(accountId: string, folder: string): Promise<number> {
    this.calls.push({ method: 'emptyFolder', args: [accountId, folder] });
    const f = this.folder(accountId, folder, false);
    const n = f.messages.size;
    f.messages.clear();
    return n;
  }

  async append(accountId: string, folder: string, raw: Uint8Array, flags: Flag[]): Promise<number | null> {
    this.calls.push({ method: 'append', args: [accountId, folder, raw, flags] });
    return this.seed(accountId, folder, { messageId: null, flags, raw });
  }

  health(accountId: string): AccountHealth {
    const connected = this.running.has(accountId);
    return {
      connected,
      idling: connected,
      mode: connected ? 'idle' : null,
      lastSyncAt: null,
      lastError: this.errors.get(accountId) ?? null,
    };
  }

  on<T extends EngineEventType>(type: T, fn: (event: EngineEventOf<T>) => void): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    // emit() only hands a listener the events of the type it subscribed to.
    const listener = fn as (e: EngineEvent) => void;
    set.add(listener);
    return () => set.delete(listener);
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
      f = { uidValidity: this.nextUidValidity++, uidNext: 1, messages: new Map() };
      account.set(folder, f);
    }
    return f;
  }

  private message(ref: MessageRef): FakeMessage {
    const msg = this.folder(ref.accountId, ref.folder, false).messages.get(ref.uid);
    if (!msg) throw new NotFoundError(`no message at UID ${ref.uid} in ${ref.folder}`);
    return msg;
  }

  /** The message at the UID when the ref still names it, else why not. */
  private check(ref: MessageRef): FakeMessage | RefusalReason | 'gone' {
    const f = this.folder(ref.accountId, ref.folder, false);
    if (ref.uidValidity !== undefined && ref.uidValidity !== f.uidValidity) return 'uidvalidity_changed';
    const msg = f.messages.get(ref.uid);
    if (!msg) return 'gone';
    if (msg.messageId !== ref.messageId) return 'mismatch';
    return msg;
  }

  /** For the reads: the message, or an error saying why the ref no longer names it. */
  private readable(ref: MessageRef): FakeMessage {
    const check = this.check(ref);
    if (check === 'gone') throw new NotFoundError(`no message at UID ${ref.uid} in ${ref.folder}`);
    if (typeof check === 'string')
      throw new MessageMismatchError(`UID ${ref.uid} in ${ref.folder}: ${check}`);
    return check;
  }
}
