// The mail routes' only door to the engine: every call goes through here, so an interface change stays in
// this file.
//
// What this adapter guarantees to the routes:
// - Destructive calls (move, remove) get a per-message answer: done, refused (the server holds another
//   message at that UID, or the folder was renumbered: INV-01, INV-02) or failed. A call that throws
//   (connection lost) fails its whole batch.
// - A message without a Message-ID is never handed to remove, and to move only with the fallback evidence
//   (INV-01: INTERNALDATE + sender + subject, no twin) in its ref; without that nothing proves the UID
//   still holds it and it comes back failed.
// - Capabilities MailEngine does not have (copy, folder management) are called when the engine
//   object provides them, and throw EngineUnsupportedError otherwise.
import type {
  AttachmentMeta,
  FetchBodyOptions,
  MailEngine,
  MarkAllReadOptions,
  MarkAllReadResult,
  MessageCategory,
  MessageRef,
  MoveGuard,
} from '@plimail/contract';
import type { Logger } from '@plimail/core';
import type { FileReason, PromotionEvidence } from '@plimail/imap';
import { parseMessage } from '@plimail/mime';
import type { BodyIndexProgress, StatusFreshness } from '../health.ts';
import type { PartWindow, ReadWindow } from './partStream.ts';

type Flag = Parameters<MailEngine['setFlags']>[1][number];

export type BodyFromEngine = Awaited<ReturnType<MailEngine['fetchBody']>>;

export type MovedRef = { ref: MessageRef; newUid: number | null };

export type MoveReport = { moved: MovedRef[]; refused: MessageRef[]; failed: MessageRef[] };

export type RemoveReport = { deleted: MessageRef[]; refused: MessageRef[]; failed: MessageRef[] };

export type FlagReport = { done: MessageRef[]; failed: MessageRef[] };

/** What the engine did with keywords: stored (`applied`), left alone (`gone`, `refused`, `unsupported`). */
export type KeywordReport = {
  applied: MessageRef[];
  gone: MessageRef[];
  refused: Array<{ ref: MessageRef }>;
  unsupported: MessageRef[];
};

export type FetchedPart = { content: Uint8Array; contentType: string | null };

/** The engine lacks this capability (not in MailEngine yet). Routes answer it like a failed fetch. */
export class EngineUnsupportedError extends Error {
  override name = 'EngineUnsupportedError';
}

/** Capabilities MailEngine does not declare. The fake engine has them. */
export type EngineExtras = {
  copy?(refs: MessageRef[], target: string): Promise<Array<{ from: MessageRef; newUid: number | null }>>;
  /**
   * Creates the folder (an existing one is not an error) and returns its real server path. `path` names
   * its levels with `/` (or the server delimiter); the engine joins them with the server delimiter.
   */
  createFolder?(accountId: string, path: string): Promise<string>;
  renameFolder?(accountId: string, oldPath: string, newPath: string): Promise<void>;
  deleteFolder?(accountId: string, path: string): Promise<void>;
  /**
   * Adds or removes IMAP keywords (labels). `unsupported`: the folder cannot keep keywords (PERMANENTFLAGS
   * without `\\*`), nothing was stored on those. Same checks as `setFlags` (UIDVALIDITY, Message-ID).
   */
  setKeywords?(refs: MessageRef[], keywords: string[], mode: 'add' | 'remove'): Promise<KeywordReport>;
  /** Whether the server expunges chosen UIDs only (UIDPLUS); a plain EXPUNGE takes the whole folder's `\Deleted`. */
  supportsUidExpunge?(accountId: string): Promise<boolean>;
  /** The last look at inbox mail before it goes to the Promotions folder; with no mail, what the server can do. */
  promotionEvidence?(
    accountId: string,
    mails: ReadonlyArray<{ uid: number; reason: FileReason }>,
  ): Promise<PromotionEvidence>;
  /** The "sync now" button: wakes the account's own sync cycle, never opens a connection of its own. */
  syncNow?(accountId: string): Promise<void>;
  /** Progress of the background body indexer of the account (/api/health); undefined or null when none. */
  bodyIndexProgress?(accountId: string): BodyIndexProgress | null | undefined;
  /** True while the user is active (last 8 s) or a sync of the account runs: background work waits. */
  backgroundBusy?(accountId: string): boolean;
  /** Whether every folder of the account has a recent successful STATUS (/api/health); undefined or null when not checked. */
  statusFreshness?(accountId: string): StatusFreshness | null | undefined;
  /** Reads again which folders the account does not sync (`folder_sync_exclusions`). */
  reloadSyncSelection?(accountId: string): Promise<void>;
  /**
   * One window of a part (partial FETCH, BINARY when asked and supported), each on its own short lease:
   * the attachment stream (mail/partStream.ts). Null when the message has no such part.
   */
  readPartWindow?(
    ref: MessageRef,
    partId: string,
    window: { start: number; length: number; binary?: boolean; meta?: boolean },
  ): Promise<PartWindow | null>;
};

export type FlagName = 'seen' | 'flagged';

const IMAP_FLAG: Record<FlagName, Flag> = { seen: '\\Seen', flagged: '\\Flagged' };

const hasIdentity = (ref: MessageRef) => typeof ref.messageId === 'string' && ref.messageId.trim() !== '';

export class MailOps {
  private readonly engine: MailEngine & EngineExtras;
  private readonly log: Logger | undefined;

  /** `log` records the calls that threw (connection lost): the report only says "failed". */
  constructor(engine: MailEngine, log?: Logger) {
    this.engine = engine as MailEngine & EngineExtras;
    this.log = log;
  }

  start(accountId: string): Promise<void> {
    return this.engine.start(accountId);
  }

  /** Database only (no IMAP keyword): the row ids changed, none for another user's message. */
  setCategory(userId: string, ids: string[], category: MessageCategory): Promise<string[]> {
    return this.engine.setCategory(userId, ids, category);
  }

  syncFolder(accountId: string, folder: string): Promise<void> {
    return this.engine.syncFolder(accountId, folder);
  }

  /** A tick of the account's own cycle when the engine has one; else (fake engine) an INBOX sync. */
  syncNow(accountId: string): Promise<void> {
    return this.engine.syncNow ? this.engine.syncNow(accountId) : this.engine.syncFolder(accountId, 'INBOX');
  }

  syncFolders(accountId: string): Promise<void> {
    return this.engine.syncFolders(accountId);
  }

  /** `background`: a hover prefetch, not the user reading (the engine keeps its pace and priorities). */
  fetchBody(ref: MessageRef, opts: FetchBodyOptions = {}): Promise<BodyFromEngine> {
    return this.engine.fetchBody(ref, opts);
  }

  fetchRaw(ref: MessageRef): Promise<Uint8Array> {
    return this.engine.fetchRaw(ref);
  }

  /** The window reader of one part, or null when the engine cannot read windows (then use fetchPart). */
  partWindows(ref: MessageRef, partId: string): ReadWindow | null {
    const read = this.engine.readPartWindow?.bind(this.engine);
    if (!read) return null;
    return (start, length, opts) => read(ref, partId, { start, length, ...opts });
  }

  async fetchPart(ref: MessageRef, partId: string): Promise<FetchedPart | null> {
    const [part] = await this.engine.fetchParts(ref, [partId]);
    return part ? { content: part.data, contentType: part.contentType } : null;
  }

  /**
   * Content-ID (normalized: no angle brackets, lowercase) to part, for the inline images of a message.
   * Read from the body's attachment entries when the engine gives their `contentId`, else from the raw
   * source with the mime parser.
   */
  async contentIds(
    ref: MessageRef,
    attachments: Array<Pick<AttachmentMeta, 'partId' | 'contentId'>>,
  ): Promise<Map<string, { partId: string }>> {
    const norm = (cid: string) => cid.trim().replace(/^<|>$/g, '').toLowerCase();
    const out = new Map<string, { partId: string }>();
    if (attachments.some((a) => typeof a.contentId === 'string')) {
      for (const a of attachments) if (a.contentId) out.set(norm(a.contentId), { partId: a.partId });
      return out;
    }
    const parsed = await parseMessage(await this.fetchRaw(ref));
    for (const a of parsed.attachments) {
      if (a.contentId && a.partId) out.set(norm(a.contentId), { partId: a.partId });
    }
    return out;
  }

  /**
   * Whether a hover prefetch may fetch a body now: 'later' while the engine backs off the account's
   * connections (`health().cooldownUntil` in the future). Plimail has no per-provider "never prefetch"
   * profile, so 'never' is not answered.
   */
  prefetchVerdict(accountId: string): 'yes' | 'later' {
    const until = this.engine.health(accountId).cooldownUntil;
    return until && Date.parse(until) > Date.now() ? 'later' : 'yes';
  }

  /** The header block as the server holds it: decode with `headerText` (mail/body.ts, INV-13). */
  fetchHeaders(ref: MessageRef): Promise<Uint8Array> {
    return this.engine.fetchHeaders(ref);
  }

  /** `\Seen` on the folder's unseen mail up to `uidCeiling` (MailEngine.markAllRead). Throws engine errors. */
  markAllRead(accountId: string, folder: string, options: MarkAllReadOptions): Promise<MarkAllReadResult> {
    return this.engine.markAllRead(accountId, folder, options);
  }

  /**
   * Keywords on every ref, folder by folder. Never throws: a folder whose call failed lands in `failed`.
   * `unsupported` folders are reported so the caller can keep the label in Plimail only.
   */
  async setKeywords(
    refs: MessageRef[],
    keywords: string[],
    mode: 'add' | 'remove',
  ): Promise<{
    stored: MessageRef[];
    unsupported: MessageRef[];
    refused: MessageRef[];
    gone: MessageRef[];
    failed: MessageRef[];
  }> {
    const out = {
      stored: [] as MessageRef[],
      unsupported: [] as MessageRef[],
      refused: [] as MessageRef[],
      gone: [] as MessageRef[],
      failed: [] as MessageRef[],
    };
    if (!this.engine.setKeywords) throw new EngineUnsupportedError('setKeywords');
    for (const group of groupByFolder(refs)) {
      try {
        const r = await this.engine.setKeywords(group, keywords, mode);
        out.stored.push(...r.applied);
        out.unsupported.push(...r.unsupported);
        out.refused.push(...r.refused.map((x) => x.ref));
        out.gone.push(...r.gone);
      } catch (err) {
        this.logFailure('setKeywords', group, err);
        out.failed.push(...group);
      }
    }
    return out;
  }

  /** STORE on every ref; the answer says which ones the server took. Never throws. */
  async setFlag(refs: MessageRef[], flag: FlagName, on: boolean): Promise<FlagReport> {
    if (refs.length === 0) return { done: [], failed: [] };
    try {
      await this.engine.setFlags(refs, [IMAP_FLAG[flag]], on ? 'add' : 'remove');
      return { done: refs, failed: [] };
    } catch (err) {
      this.logFailure('setFlags', refs, err);
      const report: FlagReport = { done: [], failed: [] };
      if (refs.length === 1) return { done: [], failed: refs };
      for (const ref of refs) {
        try {
          await this.engine.setFlags([ref], [IMAP_FLAG[flag]], on ? 'add' : 'remove');
          report.done.push(ref);
        } catch {
          report.failed.push(ref);
        }
      }
      return report;
    }
  }

  /** Moves the refs (any mix of accounts and folders) to `target` in their own account. Never throws. */
  async move(refs: MessageRef[], target: string): Promise<MoveReport> {
    const report: MoveReport = { moved: [], refused: [], failed: [] };
    for (const group of groupByFolder(this.withIdentity(refs, report.failed, true))) {
      try {
        const result = await this.engine.move(group, target);
        const newUids = new Map(result.moved.map((m) => [m.from.uid, m.newUid]));
        const reasons = new Map(result.failed.map((f) => [f.ref.uid, f.reason]));
        // A ref the engine does not answer for is failed, never moved.
        for (const ref of group) {
          if (newUids.has(ref.uid)) report.moved.push({ ref, newUid: newUids.get(ref.uid) ?? null });
          else (REFUSALS.has(reasons.get(ref.uid) ?? '') ? report.refused : report.failed).push(ref);
        }
      } catch (err) {
        this.logFailure('move', group, err);
        report.failed.push(...group);
      }
    }
    return report;
  }

  /**
   * I6: holds `refs` against sync from before `fn` (the move and the row update) until it settles, even
   * when it throws. Moves go through here; `remove` does not need it.
   */
  async guarded<T>(refs: MessageRef[], fn: () => Promise<T>): Promise<T> {
    const guard: MoveGuard = this.engine.guardMove(refs);
    try {
      return await fn();
    } finally {
      guard.release();
    }
  }

  /** Permanent delete, checked by the engine (INV-01). A UID already gone counts as deleted. Never throws. */
  async remove(refs: MessageRef[]): Promise<RemoveReport> {
    const report: RemoveReport = { deleted: [], refused: [], failed: [] };
    for (const group of groupByFolder(this.withIdentity(refs, report.failed))) {
      try {
        const outcomes = new Map((await this.engine.remove(group)).map((r) => [r.ref.uid, r.outcome]));
        // A ref the engine does not answer for is failed, never deleted.
        for (const ref of group) {
          const outcome = outcomes.get(ref.uid) ?? 'failed';
          if (outcome === 'removed' || outcome === 'gone') report.deleted.push(ref);
          else if (REFUSALS.has(outcome)) report.refused.push(ref);
          else report.failed.push(ref);
        }
      } catch (err) {
        this.logFailure('remove', group, err);
        report.failed.push(...group);
      }
    }
    return report;
  }

  /**
   * APPEND once, never retried (a retry could store the message twice). The new UID: from APPENDUID, else from
   * the one message of the folder carrying the Message-ID; null when the server did not say. Throws on failure.
   */
  append(accountId: string, folder: string, raw: Uint8Array, flags: Flag[], internalDate?: Date) {
    return this.engine.append(accountId, folder, raw, flags, internalDate);
  }

  /**
   * Whether the message at `ref` is the one its Message-ID names, read back from the server (a header FETCH under
   * the engine's identity check). False on any doubt: no message there, another one, no Message-ID, a failure.
   */
  async holds(ref: MessageRef): Promise<boolean> {
    if (!hasIdentity(ref)) return false;
    try {
      await this.engine.fetchHeaders(ref);
      return true;
    } catch (err) {
      this.logFailure('fetchHeaders', [ref], err);
      return false;
    }
  }

  /**
   * UIDPLUS on the account's server, so an expunge takes only the chosen UIDs. False when the engine cannot say
   * or asking failed: the caller then takes the path that never expunges.
   */
  async supportsUidExpunge(accountId: string): Promise<boolean> {
    if (!this.engine.supportsUidExpunge) return false;
    try {
      return await this.engine.supportsUidExpunge(accountId);
    } catch (err) {
      this.log?.warn({ err, accountId }, 'could not read the server capabilities; assuming no UIDPLUS');
      return false;
    }
  }

  /** Throws when the engine cannot look (the server is not reached): nothing is filed then. */
  async promotionEvidence(
    accountId: string,
    mails: ReadonlyArray<{ uid: number; reason: FileReason }>,
  ): Promise<PromotionEvidence> {
    if (!this.engine.promotionEvidence) throw new EngineUnsupportedError('promotionEvidence');
    return this.engine.promotionEvidence(accountId, mails);
  }

  /** COPY to `target`; the new UID, or null when the server did not say. Throws on failure. */
  async copy(ref: MessageRef, target: string): Promise<number | null> {
    if (!this.engine.copy) throw new EngineUnsupportedError('copy');
    const [done] = await this.engine.copy([ref], target);
    if (!done) throw new Error('copy not confirmed');
    return done.newUid;
  }

  async createFolder(accountId: string, path: string): Promise<string> {
    if (!this.engine.createFolder) throw new EngineUnsupportedError('createFolder');
    return this.engine.createFolder(accountId, path);
  }

  async renameFolder(accountId: string, oldPath: string, newPath: string): Promise<void> {
    if (!this.engine.renameFolder) throw new EngineUnsupportedError('renameFolder');
    await this.engine.renameFolder(accountId, oldPath, newPath);
  }

  async deleteFolder(accountId: string, path: string): Promise<void> {
    if (!this.engine.deleteFolder) throw new EngineUnsupportedError('deleteFolder');
    await this.engine.deleteFolder(accountId, path);
  }

  /** Tells the engine the account's folder sync choice changed; nothing when the engine has no such choice. */
  async reloadSyncSelection(accountId: string): Promise<void> {
    await this.engine.reloadSyncSelection?.(accountId);
  }

  async emptyFolder(accountId: string, path: string): Promise<void> {
    await this.engine.emptyFolder(accountId, path);
  }

  /** One line per failed engine call: the error and where, never the message content or a credential. */
  private logFailure(call: string, refs: MessageRef[], err: unknown) {
    const first = refs[0];
    this.log?.warn(
      { err, call, accountId: first?.accountId, folder: first?.folder, count: refs.length },
      `engine ${call} threw; the refs count as failed`,
    );
  }

  /** The refs that carry a Message-ID; the others go to `failed`. */
  private withIdentity(refs: MessageRef[], failed: MessageRef[], allowFallback = false): MessageRef[] {
    return refs.filter((r) => {
      if (hasIdentity(r) || (allowFallback && r.fallback !== undefined)) return true;
      failed.push(r);
      return false;
    });
  }
}

/** Engine answers that mean "the server holds another message at that UID" (INV-01, INV-02). */
const REFUSALS: ReadonlySet<string> = new Set(['mismatch', 'unprovable', 'uidvalidity_changed']);

function groupByFolder(refs: MessageRef[]): MessageRef[][] {
  const groups = new Map<string, MessageRef[]>();
  for (const ref of refs) {
    const key = `${ref.accountId}\u0000${ref.folder}`;
    const list = groups.get(key);
    if (list) list.push(ref);
    else groups.set(key, [ref]);
  }
  return [...groups.values()];
}
