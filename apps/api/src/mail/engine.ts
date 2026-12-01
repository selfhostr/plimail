// The mail routes' only door to the engine: every call goes through here, so an interface change stays in
// this file.
//
// What this adapter guarantees to the routes:
// - Destructive calls (move, remove) get a per-message answer: done, refused (the server holds another
//   message at that UID, or the folder was renumbered: INV-01, INV-02) or failed. A call that throws
//   (connection lost) fails its whole batch.
// - A message without a Message-ID is never handed to move or remove: without the engine's fallback
//   evidence (INV-01, date + sender + subject) nothing proves the UID still holds it. It comes back failed.
// - Capabilities MailEngine does not have (headers, copy, folder management) are called when the engine
//   object provides them, and throw EngineUnsupportedError otherwise.
import type { MailEngine, MessageRef } from '@plimail/contract';
import { parseMessage } from '@plimail/mime';

type Flag = Parameters<MailEngine['setFlags']>[1][number];

export type BodyFromEngine = Awaited<ReturnType<MailEngine['fetchBody']>>;

export type MovedRef = { ref: MessageRef; newUid: number | null };

export type MoveReport = { moved: MovedRef[]; refused: MessageRef[]; failed: MessageRef[] };

export type RemoveReport = { deleted: MessageRef[]; refused: MessageRef[]; failed: MessageRef[] };

export type FlagReport = { done: MessageRef[]; failed: MessageRef[] };

export type FetchedPart = { content: Uint8Array; contentType: string | null };

/** The engine lacks this capability (not in MailEngine yet). Routes answer it like a failed fetch. */
export class EngineUnsupportedError extends Error {
  override name = 'EngineUnsupportedError';
}

/** Capabilities MailEngine does not declare. The fake engine has them. */
export type EngineExtras = {
  fetchHeaders?(ref: MessageRef): Promise<string>;
  copy?(refs: MessageRef[], target: string): Promise<Array<{ from: MessageRef; newUid: number | null }>>;
  /** Creates the folder (an existing one is not an error) and returns its real server path. */
  createFolder?(accountId: string, path: string): Promise<string>;
  renameFolder?(accountId: string, oldPath: string, newPath: string): Promise<void>;
  deleteFolder?(accountId: string, path: string): Promise<void>;
};

export type FlagName = 'seen' | 'flagged';

const IMAP_FLAG: Record<FlagName, Flag> = { seen: '\\Seen', flagged: '\\Flagged' };

const hasIdentity = (ref: MessageRef) => typeof ref.messageId === 'string' && ref.messageId.trim() !== '';

export class MailOps {
  private readonly engine: MailEngine & EngineExtras;

  constructor(engine: MailEngine) {
    this.engine = engine as MailEngine & EngineExtras;
  }

  start(accountId: string): Promise<void> {
    return this.engine.start(accountId);
  }

  syncFolder(accountId: string, folder: string): Promise<void> {
    return this.engine.syncFolder(accountId, folder);
  }

  syncFolders(accountId: string): Promise<void> {
    return this.engine.syncFolders(accountId);
  }

  fetchBody(ref: MessageRef): Promise<BodyFromEngine> {
    return this.engine.fetchBody(ref);
  }

  fetchRaw(ref: MessageRef): Promise<Uint8Array> {
    return this.engine.fetchRaw(ref);
  }

  async fetchPart(ref: MessageRef, partId: string): Promise<FetchedPart | null> {
    const [part] = await this.engine.fetchParts(ref, [partId]);
    return part ? { content: part.data, contentType: part.contentType } : null;
  }

  /**
   * Content-ID (normalized: no angle brackets, lowercase) to part, for the inline images of a message.
   * Read from the body's attachment entries when the engine gives their `contentId`, else from the raw
   * source with the mime parser. Throws EngineUnsupportedError when neither is available.
   */
  async contentIds(
    ref: MessageRef,
    attachments: Array<{ partId: string; contentId?: string | null }>,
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
   * connections (`cooldownUntil` in its health, when it reports one). Plimail has no per-provider
   * "never prefetch" profile, so 'never' is not answered.
   */
  prefetchVerdict(accountId: string): 'yes' | 'later' {
    try {
      const health = this.engine.health(accountId) as { cooldownUntil?: string | number | null };
      const until = health.cooldownUntil;
      if (until !== undefined && until !== null && new Date(until).getTime() > Date.now()) return 'later';
    } catch {
      // No health for this account: nothing says to wait.
    }
    return 'yes';
  }

  async fetchHeaders(ref: MessageRef): Promise<string> {
    if (!this.engine.fetchHeaders) throw new EngineUnsupportedError('fetchHeaders');
    return this.engine.fetchHeaders(ref);
  }

  /** STORE on every ref; the answer says which ones the server took. Never throws. */
  async setFlag(refs: MessageRef[], flag: FlagName, on: boolean): Promise<FlagReport> {
    if (refs.length === 0) return { done: [], failed: [] };
    try {
      await this.engine.setFlags(refs, [IMAP_FLAG[flag]], on ? 'add' : 'remove');
      return { done: refs, failed: [] };
    } catch {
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
    for (const group of groupByFolder(this.withIdentity(refs, report.failed))) {
      try {
        const result = await this.engine.move(group, target);
        const newUids = new Map(result.moved.map((m) => [m.from.uid, m.newUid]));
        const reasons = new Map(result.failed.map((f) => [f.ref.uid, f.reason]));
        // A ref the engine does not answer for is failed, never moved.
        for (const ref of group) {
          if (newUids.has(ref.uid)) report.moved.push({ ref, newUid: newUids.get(ref.uid) ?? null });
          else (REFUSALS.has(reasons.get(ref.uid) ?? '') ? report.refused : report.failed).push(ref);
        }
      } catch {
        report.failed.push(...group);
      }
    }
    return report;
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
      } catch {
        report.failed.push(...group);
      }
    }
    return report;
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

  async emptyFolder(accountId: string, path: string): Promise<void> {
    await this.engine.emptyFolder(accountId, path);
  }

  /** The refs that carry a Message-ID; the others go to `failed`. */
  private withIdentity(refs: MessageRef[], failed: MessageRef[]): MessageRef[] {
    return refs.filter((r) => {
      if (hasIdentity(r)) return true;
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
