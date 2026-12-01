// The mail routes' only door to the engine: every call goes through here, so an interface change stays in
// this file.
//
// What this adapter guarantees to the routes:
// - Destructive calls (move, remove) get a per-message answer: done, refused (the server holds another
//   message at that UID, or the folder was renumbered: INV-01, INV-02) or failed. A call that throws
//   (connection lost) fails its whole batch.
// - A message without a Message-ID is never handed to move or remove: without the engine's fallback
//   evidence (INV-01, date + sender + subject) nothing proves the UID still holds it. It comes back failed.
import type { AttachmentMeta, MailEngine, MessageRef } from '@plimail/contract';
import { parseMessage } from '@plimail/mime';

type Flag = Parameters<MailEngine['setFlags']>[1][number];

export type BodyFromEngine = Awaited<ReturnType<MailEngine['fetchBody']>>;

export type MovedRef = { ref: MessageRef; newUid: number | null };

export type MoveReport = { moved: MovedRef[]; refused: MessageRef[]; failed: MessageRef[] };

export type RemoveReport = { deleted: MessageRef[]; refused: MessageRef[]; failed: MessageRef[] };

export type FlagReport = { done: MessageRef[]; failed: MessageRef[] };

export type FetchedPart = { content: Uint8Array; contentType: string | null };

export type FlagName = 'seen' | 'flagged';

const IMAP_FLAG: Record<FlagName, Flag> = { seen: '\\Seen', flagged: '\\Flagged' };

const hasIdentity = (ref: MessageRef) => typeof ref.messageId === 'string' && ref.messageId.trim() !== '';

export class MailOps {
  private readonly engine: MailEngine;

  constructor(engine: MailEngine) {
    this.engine = engine;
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

  fetchHeaders(ref: MessageRef): Promise<Uint8Array> {
    return this.engine.fetchHeaders(ref);
  }

  /**
   * One STORE for the whole batch. When it throws, every ref is reported failed, which can overcount:
   * - on a transport error the engine has already queued the batch and keeps pushing it until it sticks,
   *   so a ref-by-ref retry here would only duplicate the queue entries;
   * - when only some refs were refused (after #85), the others were stored and the folder is resynced.
   * The caller only logs the count; `setFlagsReport` in the contract (after #85) will give the exact split.
   * Never throws.
   */
  async setFlag(refs: MessageRef[], flag: FlagName, on: boolean): Promise<FlagReport> {
    if (refs.length === 0) return { done: [], failed: [] };
    try {
      await this.engine.setFlags(refs, [IMAP_FLAG[flag]], on ? 'add' : 'remove');
      return { done: refs, failed: [] };
    } catch {
      return { done: [], failed: refs };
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
    const [done] = await this.engine.copy([ref], target);
    if (!done) throw new Error('copy not confirmed');
    return done.newUid;
  }

  createFolder(accountId: string, path: string): Promise<string> {
    return this.engine.createFolder(accountId, path);
  }

  renameFolder(accountId: string, oldPath: string, newPath: string): Promise<void> {
    return this.engine.renameFolder(accountId, oldPath, newPath);
  }

  deleteFolder(accountId: string, path: string): Promise<void> {
    return this.engine.deleteFolder(accountId, path);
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
