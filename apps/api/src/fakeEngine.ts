// An in-memory MailEngine for the API tests (and the mail routes, #17) until the IMAP engine is wired.
// It keeps the guarantees the interface documents: a ref whose UIDVALIDITY or Message-ID does not match
// is reported and left untouched, reads refuse it, and start is idempotent.
import type {
  AccountHealth,
  DraftQuery,
  EngineEvent,
  EngineEventOf,
  EngineEventType,
  FetchBodyOptions,
  FetchedPart,
  Flag,
  HeadersWithFlags,
  InboxRulesOptions,
  InboxRulesOutcome,
  MailEngine,
  MarkAllReadOptions,
  MarkAllReadResult,
  MessageCategory,
  MessageRef,
  MoveGuard,
  MoveResult,
  RefusalReason,
  RemoveDraftOutcome,
  RemoveResult,
  StoredBody,
} from '@plimail/contract';
import type { Database } from '@plimail/core';
import { recategorize as recategorizeRows, setCategory as setCategoryRows } from '@plimail/imap';

export type FakeMessage = {
  uid: number;
  messageId: string | null;
  flags: Set<string>;
  raw: Uint8Array;
  body: StoredBody;
  /** Decoded bytes of each MIME part, by part id. */
  parts: Map<string, FetchedPart>;
  /** The header block as the server would send it (a string is stored as UTF-8). */
  headers: Uint8Array;
  inReplyTo: string | null;
  references: string[];
};

type FakeFolder = { uidValidity: number; uidNext: number; messages: Map<number, FakeMessage> };

/**
 * Thrown by the reads and by copy when the server copy at the UID is not the caller's message. Same
 * `name` and `code` as packages/imap's, which the API reads.
 */
export class MessageMismatchError extends Error {
  override name = 'MessageMismatchError';
  readonly code: RefusalReason;
  constructor(message: string, code: RefusalReason = 'mismatch') {
    super(message);
    this.code = code;
  }
}

/** Thrown when a ref names an account, folder or UID that does not exist (`code: 'gone'`, as packages/imap). */
export class NotFoundError extends Error {
  override name = 'NotFoundError';
  readonly code = 'gone';
}

export type FakeCall = { method: string; args: unknown[] };

/** A first INBOX sync announces the unread among this many newest messages (packages/imap, #122). */
const FIRST_SYNC_ANNOUNCED = 20;

/** `<id>` once, whether the caller gave the angle brackets or not. */
const bracketed = (messageId: string) => (messageId.startsWith('<') ? messageId : `<${messageId}>`);

const headerBytes = (h: string | Uint8Array): Uint8Array =>
  typeof h === 'string' ? Buffer.from(h, 'utf8') : h;

export class FakeMailEngine implements MailEngine {
  /** Every call, in order, for assertions. */
  readonly calls: FakeCall[] = [];
  private readonly accounts = new Map<string, Map<string, FakeFolder>>();
  private readonly running = new Set<string>();
  private readonly errors = new Map<string, string>();
  private readonly cooldowns = new Map<string, string>();
  private readonly listeners = new Map<EngineEventType, Set<(e: EngineEvent) => void>>();
  private readonly failures = new Map<string, Error>();
  private nextUidValidity = 1;
  /** Accounts whose first start already filled them (once per engine, as packages/imap's walk, #122). */
  private readonly walked = new Set<string>();
  /** Per account, the folder list `folders_synced` last announced. */
  private readonly announcedFolders = new Map<string, string>();
  /** Where the categories are written, as packages/imap writes them; without it they stay in `categories`. */
  private categoryDb: Database | null = null;
  /** Categories set without a database, by message row id. */
  readonly categories = new Map<string, MessageCategory>();
  /** What `recategorize` answers without a database (null: categorization off). */
  recategorizeResult: number | null = 0;
  /** Accounts whose reindex runs now (`reindexRunning`). */
  private readonly reindexes = new Set<string>();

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
      parts?: Record<string, { content: Uint8Array; contentType: string; filename?: string | null }>;
      headers?: string | Uint8Array;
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
      parts: new Map(
        Object.entries(msg.parts ?? {}).map(([partId, p]) => [
          partId,
          { partId, contentType: p.contentType, filename: p.filename ?? null, data: p.content },
        ]),
      ),
      headers: headerBytes(msg.headers ?? (msg.messageId ? `Message-ID: ${bracketed(msg.messageId)}` : '')),
      inReplyTo: msg.inReplyTo ?? null,
      references: msg.references ?? [],
    });
    return uid;
  }

  /**
   * Categories go to this database through packages/imap's own queries (`messages.category`, scoped to the
   * user, Recategorize reading the switch), as the real engine does.
   */
  useDatabase(db: Database): void {
    this.categoryDb = db;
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

  /**
   * Another client changed a message's flags, and a sync saw it: `flags_synced` only when read or starred
   * changed, as packages/imap (#122). A keyword or `\Recent` alone reloads nothing.
   */
  changeFlagsOnServer(
    accountId: string,
    folder: string,
    uid: number,
    change: { add?: string[]; remove?: string[] },
  ): void {
    const msg = this.folder(accountId, folder, false).messages.get(uid);
    if (!msg) throw new NotFoundError(`no message at UID ${uid} in ${folder}`);
    const visible = () => `${msg.flags.has('\\Seen')}/${msg.flags.has('\\Flagged')}`;
    const before = visible();
    for (const flag of change.add ?? []) msg.flags.add(flag);
    for (const flag of change.remove ?? []) msg.flags.delete(flag);
    if (visible() !== before) this.emit({ type: 'flags_synced', accountId });
  }

  /**
   * Makes the account fail: `account_error` now, and `health().lastError` until it is started again.
   * With `cooldownUntil`, `health()` reports that backoff until a reconnect clears it.
   */
  fail(accountId: string, error: string, cooldownUntil?: Date): void {
    this.errors.set(accountId, error);
    if (cooldownUntil) this.cooldowns.set(accountId, cooldownUntil.toISOString());
    this.running.delete(accountId);
    this.emit({ type: 'account_error', accountId, error, code: 'connection' });
  }

  // ── MailEngine ──

  async start(accountId: string): Promise<void> {
    this.record('start', [accountId]);
    if (this.running.has(accountId)) return;
    this.running.add(accountId);
    this.errors.delete(accountId);
    if (!this.accounts.has(accountId)) this.accounts.set(accountId, new Map());
    this.firstFill(accountId);
  }

  async stop(accountId: string): Promise<void> {
    this.record('stop', [accountId]);
    this.running.delete(accountId);
  }

  async reconnect(accountId: string): Promise<void> {
    this.record('reconnect', [accountId]);
    this.errors.delete(accountId);
    this.cooldowns.delete(accountId);
    this.running.add(accountId);
    if (!this.accounts.has(accountId)) this.accounts.set(accountId, new Map());
    this.emit({ type: 'account_connected', accountId });
    this.firstFill(accountId);
  }

  async reindex(accountId: string): Promise<void> {
    this.record('reindex', [accountId]);
    this.reindexes.add(accountId);
    try {
      const folders = [...(this.accounts.get(accountId)?.values() ?? [])];
      const total = folders.reduce((n, f) => n + f.messages.size, 0);
      this.emit({ type: 'backfill_all_start', accountId });
      let synced = 0;
      for (const f of folders) {
        synced += f.messages.size;
        this.emit({ type: 'backfill_progress', accountId, synced, total });
      }
      this.emit({ type: 'backfill_complete', accountId });
      this.emit({ type: 'backfill_all_complete', accountId });
    } finally {
      this.reindexes.delete(accountId);
    }
  }

  reindexRunning(accountId: string): boolean {
    return this.reindexes.has(accountId);
  }

  async syncFolder(accountId: string, folder: string): Promise<void> {
    this.record('syncFolder', [accountId, folder]);
    this.folder(accountId, folder, false);
    // An on-demand run that ends normally always ends with one, as packages/imap (MailEngine.syncFolder).
    this.emit({ type: 'sync_complete', accountId });
  }

  async syncFolders(accountId: string): Promise<void> {
    this.record('syncFolders', [accountId]);
    this.announceFolders(accountId);
  }

  async fetchBody(ref: MessageRef, opts: FetchBodyOptions = {}): Promise<StoredBody> {
    this.record('fetchBody', [ref, opts]);
    return structuredClone(this.message(ref).body);
  }

  async fetchParts(ref: MessageRef, partIds: string[]): Promise<FetchedPart[]> {
    this.record('fetchParts', [ref, partIds]);
    const msg = this.readable(ref);
    return partIds.flatMap((id) => {
      const part = msg.parts.get(id);
      return part ? [structuredClone(part)] : [];
    });
  }

  /**
   * How `readPartWindow` serves parts, all stored base64 on the wire: `binary` as a server with BINARY
   * (decoded windows when asked), `base64` as one without (always the encoded lines).
   */
  partWire: 'binary' | 'base64' = 'binary';

  /** One window of a part, as packages/imap's `readPartWindow` (an extra outside MailEngine). */
  async readPartWindow(
    ref: MessageRef,
    partId: string,
    window: { start: number; length: number; binary?: boolean; meta?: boolean },
  ): Promise<{
    bytes: Uint8Array;
    binary: boolean;
    meta?: { type: string; encoding: string | null; size: number | null };
  } | null> {
    this.record('readPartWindow', [ref, partId, window]);
    const part = this.readable(ref).parts.get(partId);
    if (!part) return null;
    const binary = window.binary === true && this.partWire === 'binary';
    const wire = binary ? part.data : base64Lines(part.data);
    return {
      bytes: wire.slice(window.start, window.start + window.length),
      binary,
      ...(window.meta
        ? { meta: { type: part.contentType, encoding: 'base64', size: base64Lines(part.data).byteLength } }
        : {}),
    };
  }

  async fetchRaw(ref: MessageRef): Promise<Uint8Array> {
    this.record('fetchRaw', [ref]);
    return this.readable(ref).raw.slice();
  }

  async findUidByMessageId(accountId: string, folder: string, messageId: string): Promise<number | null> {
    this.record('findUidByMessageId', [accountId, folder, messageId]);
    for (const msg of this.folder(accountId, folder, false).messages.values()) {
      if (msg.messageId === messageId) return msg.uid;
    }
    return null;
  }

  async findDrafts(accountId: string, folder: string, query: DraftQuery): Promise<MessageRef[]> {
    this.record('findDrafts', [accountId, folder, query]);
    const wanted = new Set([...(query.inReplyTo ?? []), ...(query.references ?? [])]);
    const f = this.folder(accountId, folder, false);
    return [...f.messages.values()]
      .filter(
        (m) => (m.inReplyTo !== null && wanted.has(m.inReplyTo)) || m.references.some((r) => wanted.has(r)),
      )
      .map((m) => ({ accountId, folder, uid: m.uid, uidValidity: f.uidValidity, messageId: m.messageId }));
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

  /** Folders (`accountId\u0000folder`) that cannot keep keywords: `setKeywords` reports them `unsupported`. */
  readonly noKeywordFolders = new Set<string>();

  async setKeywords(refs: MessageRef[], keywords: string[], mode: 'add' | 'remove') {
    this.record('setKeywords', [refs, keywords, mode]);
    const applied: MessageRef[] = [];
    const unsupported: MessageRef[] = [];
    for (const ref of refs) {
      if (this.noKeywordFolders.has(`${ref.accountId}\u0000${ref.folder}`)) {
        unsupported.push(ref);
        continue;
      }
      const msg = this.message(ref);
      for (const k of keywords) {
        if (mode === 'add') msg.flags.add(k);
        else msg.flags.delete(k);
      }
      applied.push(ref);
    }
    return { applied, gone: [] as MessageRef[], refused: [] as Array<{ ref: MessageRef }>, unsupported };
  }

  /** I6: records `guardMove` and `releaseGuard` in `calls`; `heldGuards` counts the guards not yet released. */
  heldGuards = 0;

  guardMove(refs: MessageRef[]): MoveGuard {
    this.record('guardMove', [refs]);
    this.heldGuards++;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.heldGuards--;
        this.record('releaseGuard', [refs]);
      },
    };
  }

  async move(refs: MessageRef[], target: string): Promise<MoveResult> {
    this.record('move', [refs, target]);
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
    this.record('remove', [refs]);
    return refs.map((ref) => {
      const check = this.check(ref);
      if (typeof check === 'string') return { ref, outcome: check };
      this.folder(ref.accountId, ref.folder, false).messages.delete(ref.uid);
      return { ref, outcome: 'removed' as const };
    });
  }

  async removeDraft(accountId: string, folder: string, uid: number): Promise<RemoveDraftOutcome> {
    this.record('removeDraft', [accountId, folder, uid]);
    const f = this.folder(accountId, folder, false);
    const msg = f.messages.get(uid);
    if (!msg) return 'gone';
    if (!msg.flags.has('\\Draft')) return 'not_a_draft';
    f.messages.delete(uid);
    return 'removed';
  }

  async emptyFolder(accountId: string, folder: string): Promise<number> {
    this.record('emptyFolder', [accountId, folder]);
    const f = this.folder(accountId, folder, false);
    const n = f.messages.size;
    f.messages.clear();
    return n;
  }

  async append(
    accountId: string,
    folder: string,
    raw: Uint8Array,
    flags: Flag[],
    internalDate?: Date,
  ): Promise<number | null> {
    this.record(
      'append',
      internalDate ? [accountId, folder, raw, flags, internalDate] : [accountId, folder, raw, flags],
    );
    return this.seed(accountId, folder, { messageId: null, flags, raw });
  }

  /** The fake's own view is always "fine" while running: tests replace `health` to report a problem. */
  health(accountId: string): AccountHealth {
    const connected = this.running.has(accountId);
    const error = this.errors.get(accountId) ?? null;
    const cooldownUntil = this.cooldowns.get(accountId) ?? null;
    return {
      connected,
      idling: connected,
      mode: connected ? 'idle' : null,
      lastSyncAt: null,
      lastError: error,
      cooldownUntil,
      // A backoff under way is a reconnect; an error with no backoff left is a ladder that gave up.
      state: connected ? 'idle' : cooldownUntil ? 'reconnecting' : error ? 'failed' : 'stopped',
      problem: connected ? null : error ? `error: ${error}` : 'not connected',
      lastSyncAgeMs: 0,
    };
  }

  async setCategory(userId: string, messageRowIds: string[], category: MessageCategory): Promise<string[]> {
    this.record('setCategory', [userId, messageRowIds, category]);
    if (this.categoryDb) return setCategoryRows(this.categoryDb, userId, messageRowIds, category);
    for (const id of messageRowIds) this.categories.set(id, category);
    return [...messageRowIds];
  }

  async recategorize(accountId: string): Promise<number | null> {
    this.record('recategorize', [accountId]);
    if (this.categoryDb) return recategorizeRows(this.categoryDb, accountId);
    return this.recategorizeResult;
  }

  invalidateCategories(userId: string): void {
    this.record('invalidateCategories', [userId]);
  }

  /**
   * As packages/imap: `\Seen` on the unseen messages up to the ceiling (default: the folder's highest UID),
   * refused for a folder renumbered since `uidValidity`; a ceiling and a UIDVALIDITY come together or not
   * at all (TypeError otherwise). The fake has no cache, so nothing is skipped.
   */
  async markAllRead(
    accountId: string,
    folder: string,
    options: MarkAllReadOptions = {},
  ): Promise<MarkAllReadResult> {
    this.record('markAllRead', [accountId, folder, options]);
    // as packages/imap: a ceiling of one numbering checked against another would mark unseen mail read
    if ((options.uidCeiling === undefined) !== (options.uidValidity === undefined))
      throw new TypeError('markAllRead: uidCeiling and uidValidity go together');
    const f = this.folder(accountId, folder, false);
    if (options.uidValidity !== undefined && options.uidValidity !== f.uidValidity)
      throw new MessageMismatchError(`${folder} was renumbered`, 'uidvalidity_changed');
    const uidCeiling = options.uidCeiling ?? Math.max(0, ...f.messages.keys());
    if (uidCeiling <= 0) return { marked: 0, skipped: 0, uidCeiling: 0 };
    // The bracket, as packages/imap: begun when the operation is taken, ended once the server took it.
    options.marker?.begin();
    try {
      let marked = 0;
      for (const msg of f.messages.values()) {
        if (msg.uid > uidCeiling || msg.flags.has('\\Seen')) continue;
        msg.flags.add('\\Seen');
        marked++;
      }
      return { marked, skipped: 0, uidCeiling };
    } finally {
      options.marker?.end();
    }
  }

  /** The fake has no rules: every row stays where it is. */
  async applyInboxRules(
    accountId: string,
    rowIds: string[],
    options: InboxRulesOptions = {},
  ): Promise<InboxRulesOutcome> {
    this.record('applyInboxRules', [accountId, rowIds, options]);
    return { status: 'ran', skipped: [], remaining: [...rowIds], muted: [], notify: [] };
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

  /** `withFlags`: the server's flags too, sorted, as packages/imap. */
  async fetchHeaders(ref: MessageRef): Promise<Uint8Array>;
  async fetchHeaders(ref: MessageRef, opts: { withFlags: true }): Promise<HeadersWithFlags>;
  async fetchHeaders(
    ref: MessageRef,
    opts: { withFlags?: boolean } = {},
  ): Promise<Uint8Array | HeadersWithFlags> {
    this.record('fetchHeaders', opts.withFlags ? [ref, opts] : [ref]);
    const msg = this.message(ref);
    return opts.withFlags ? { headers: msg.headers, flags: [...msg.flags].sort() } : msg.headers;
  }

  // ── Not in MailEngine (yet): copy and folder management (see apps/api/src/mail/engine.ts) ──

  async copy(
    refs: MessageRef[],
    target: string,
  ): Promise<Array<{ from: MessageRef; newUid: number | null }>> {
    this.record('copy', [refs, target]);
    const dest = this.folder(refs[0]?.accountId ?? '', target, false);
    // As packages/imap (#125): a ref that no longer names its message is not copied, the others are,
    // and then the copy throws (a refusal before a gone UID).
    const copied: Array<{ from: MessageRef; newUid: number | null }> = [];
    let refused: RefusalReason | null = null;
    let gone = false;
    for (const from of refs) {
      const msg = this.check(from);
      if (msg === 'gone') gone = true;
      else if (typeof msg === 'string') refused ??= msg;
      else {
        const newUid = dest.uidNext++;
        dest.messages.set(newUid, { ...msg, uid: newUid, flags: new Set(msg.flags) });
        copied.push({ from, newUid });
      }
    }
    if (refused) throw new MessageMismatchError('ref(s) refused: not copied', refused);
    if (gone) throw new NotFoundError('ref(s) gone: not copied');
    return copied;
  }

  async createFolder(accountId: string, path: string): Promise<string> {
    this.record('createFolder', [accountId, path]);
    this.folder(accountId, path, true);
    return path;
  }

  /** What `promotionEvidence` answers: whether the server moves mail whole, and the UIDs that must stay. */
  readonly promotions = { canMove: true, unfit: new Set<number>() };

  async promotionEvidence(accountId: string, mails: ReadonlyArray<{ uid: number }>) {
    this.record('promotionEvidence', [accountId, mails]);
    const uids = mails.map((m) => m.uid).filter((uid) => !this.promotions.unfit.has(uid));
    return { canMove: this.promotions.canMove, namesUids: true, fit: new Set(uids) };
  }

  async renameFolder(accountId: string, oldPath: string, newPath: string): Promise<void> {
    this.record('renameFolder', [accountId, oldPath, newPath]);
    this.folder(accountId, oldPath, false);
    const account = this.accounts.get(accountId) as Map<string, FakeFolder>;
    // As packages/imap checks against the server's LIST before its RENAME.
    if (newPath.startsWith(`${oldPath}/`))
      throw Object.assign(new Error('a folder cannot be moved into itself'), { code: 'into_itself' });
    if (account.has(newPath)) throw Object.assign(new Error(`${newPath} already exists`), { code: 'exists' });
    for (const [path, f] of [...account]) {
      if (path !== oldPath && !path.startsWith(`${oldPath}/`)) continue;
      account.delete(path);
      account.set(newPath + path.slice(oldPath.length), f);
    }
  }

  async reloadSyncSelection(accountId: string): Promise<void> {
    this.record('reloadSyncSelection', [accountId]);
  }

  async deleteFolder(accountId: string, path: string): Promise<void> {
    this.record('deleteFolder', [accountId, path]);
    this.folder(accountId, path, false);
    this.accounts.get(accountId)?.delete(path);
  }

  // ── Internals ──

  /** `folders_synced` when the folder list differs from the one last announced (MailEngine.syncFolders). */
  private announceFolders(accountId: string): void {
    const list = this.folders(accountId).sort().join('\u0000');
    if (this.announcedFolders.get(accountId) === list) return;
    this.announcedFolders.set(accountId, list);
    this.emit({ type: 'folders_synced', accountId });
  }

  /**
   * The first start of an account, as packages/imap's first tick (#122): the folder list appears, the
   * unread among the 20 newest INBOX messages are announced (preview ids are `<account>:INBOX:<uid>`, the
   * fake has no rows), then every other folder is filled inside `backfill_all_start` ..
   * `backfill_all_complete`, with a progress and a complete for each folder that has mail.
   */
  private firstFill(accountId: string): void {
    if (this.walked.has(accountId)) return;
    this.walked.add(accountId);
    this.announceFolders(accountId);
    const news = this.messages(accountId, 'INBOX')
      .sort((a, b) => b.uid - a.uid)
      .slice(0, FIRST_SYNC_ANNOUNCED)
      .filter((m) => !m.flags.has('\\Seen'))
      .reverse()
      .map((m) => ({
        id: `${accountId}:INBOX:${m.uid}`,
        accountId,
        folder: 'INBOX',
        subject: null,
        fromName: null,
        fromEmail: null,
      }));
    if (news.length > 0) {
      const last = news.slice(-5);
      this.emit({
        type: 'new_messages',
        accountId,
        folder: 'INBOX',
        messages: last,
        count: news.length,
        alertMessages: last,
        alertCount: news.length,
      });
    }
    this.emit({ type: 'backfill_all_start', accountId });
    for (const path of this.folders(accountId)) {
      const size = path === 'INBOX' ? 0 : this.messages(accountId, path).length;
      if (size === 0) continue;
      this.emit({ type: 'backfill_progress', accountId, synced: 0, total: size });
      this.emit({ type: 'backfill_complete', accountId });
    }
    this.emit({ type: 'backfill_all_complete', accountId });
  }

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
      throw new MessageMismatchError(`UID ${ref.uid} in ${ref.folder}: ${check}`, check);
    return check;
  }
}

/** Base64 in 76-character CRLF lines, as a part is sent on the wire. */
function base64Lines(data: Uint8Array): Uint8Array {
  const b64 = Buffer.from(data).toString('base64');
  return new Uint8Array(Buffer.from(b64.replace(/.{76}/g, '$&\r\n'), 'latin1'));
}
