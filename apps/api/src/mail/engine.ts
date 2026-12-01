// The mail routes' only door to the engine. MailEngine is still moving (issue #41, discussed in #49:
// uidValidity in MessageRef, reading parts and the raw source, append returning `number | null`, events
// typed as WsServerEvent), so every call goes through here and an interface change stays in this file.
//
// What this adapter guarantees to the routes:
// - Destructive calls (move, remove) get a per-message answer: done, refused (the server holds another
//   message at that UID: INV-01, INV-02) or failed. The current interface throws for a whole batch, so a
//   batch that throws a mismatch is retried one message at a time to tell the refused ones apart. That is
//   safe because the engine checks every UID before acting on any.
// - A message without a Message-ID is never handed to move or remove: without the engine's fallback
//   evidence (INV-01, date + sender + subject) nothing proves the UID still holds it. It comes back failed.
// - Capabilities MailEngine does not have yet (parts, raw source, headers, copy, folder management) are
//   called when the engine object provides them, and throw EngineUnsupportedError otherwise.
import type { MailEngine, MessageRef } from '@plimail/contract';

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

/** Capabilities proposed in #41 that MailEngine does not declare yet. The fake engine has them. */
export type EngineExtras = {
  fetchRaw?(ref: MessageRef): Promise<Uint8Array>;
  fetchPart?(ref: MessageRef, partId: string): Promise<FetchedPart | null>;
  fetchHeaders?(ref: MessageRef): Promise<string>;
  copy?(refs: MessageRef[], target: string): Promise<Array<{ from: MessageRef; newUid: number | null }>>;
  /** Creates the folder (an existing one is not an error) and returns its real server path. */
  createFolder?(accountId: string, path: string): Promise<string>;
  renameFolder?(accountId: string, oldPath: string, newPath: string): Promise<void>;
  deleteFolder?(accountId: string, path: string): Promise<void>;
  /** Deletes every message of the folder (no identity check, by design). */
  emptyFolder?(accountId: string, path: string): Promise<void>;
  syncFolders?(accountId: string): Promise<void>;
};

export type FlagName = 'seen' | 'flagged';

const IMAP_FLAG: Record<FlagName, Flag> = { seen: '\\Seen', flagged: '\\Flagged' };

/** The engine refused because the server copy is another message. */
export function isMismatch(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  return err.name === 'MessageMismatchError' || code === 'mismatch' || code === 'unprovable';
}

/** Nothing at that UID (or no such folder or account) on the server. */
export function isGone(err: unknown): boolean {
  return (
    err instanceof Error && (err.name === 'NotFoundError' || (err as { code?: unknown }).code === 'gone')
  );
}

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

  async syncFolders(accountId: string): Promise<void> {
    if (!this.engine.syncFolders) throw new EngineUnsupportedError('syncFolders');
    await this.engine.syncFolders(accountId);
  }

  fetchBody(ref: MessageRef): Promise<BodyFromEngine> {
    return this.engine.fetchBody(ref);
  }

  async fetchRaw(ref: MessageRef): Promise<Uint8Array> {
    if (!this.engine.fetchRaw) throw new EngineUnsupportedError('fetchRaw');
    return this.engine.fetchRaw(ref);
  }

  async fetchPart(ref: MessageRef, partId: string): Promise<FetchedPart | null> {
    if (!this.engine.fetchPart) throw new EngineUnsupportedError('fetchPart');
    return this.engine.fetchPart(ref, partId);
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
    const ready = refs.filter((r) => {
      if (hasIdentity(r)) return true;
      report.failed.push(r);
      return false;
    });
    for (const group of groupByFolder(ready)) {
      try {
        this.collectMoves(group, await this.engine.move(group, target), report);
      } catch (err) {
        if (!isMismatch(err) || group.length === 1) {
          (isMismatch(err) ? report.refused : report.failed).push(...group);
          continue;
        }
        for (const ref of group) {
          try {
            this.collectMoves([ref], await this.engine.move([ref], target), report);
          } catch (one) {
            (isMismatch(one) ? report.refused : report.failed).push(ref);
          }
        }
      }
    }
    return report;
  }

  /** Permanent delete, checked by the engine (INV-01). A UID already gone counts as deleted. Never throws. */
  async remove(refs: MessageRef[]): Promise<RemoveReport> {
    const report: RemoveReport = { deleted: [], refused: [], failed: [] };
    const ready = refs.filter((r) => {
      if (hasIdentity(r)) return true;
      report.failed.push(r);
      return false;
    });
    for (const group of groupByFolder(ready)) {
      try {
        await this.engine.remove(group);
        report.deleted.push(...group);
      } catch (err) {
        if (group.length === 1 || !(isMismatch(err) || isGone(err))) {
          this.classifyRemove(group, err, report);
          continue;
        }
        for (const ref of group) {
          try {
            await this.engine.remove([ref]);
            report.deleted.push(ref);
          } catch (one) {
            this.classifyRemove([ref], one, report);
          }
        }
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
    if (!this.engine.emptyFolder) throw new EngineUnsupportedError('emptyFolder');
    await this.engine.emptyFolder(accountId, path);
  }

  private collectMoves(
    group: MessageRef[],
    result: Awaited<ReturnType<MailEngine['move']>>,
    report: MoveReport,
  ): void {
    const byUid = new Map(result.moved.map((m) => [m.from.uid, m.newUid]));
    for (const ref of group) {
      if (!byUid.has(ref.uid)) {
        report.failed.push(ref);
        continue;
      }
      report.moved.push({ ref, newUid: byUid.get(ref.uid) ?? null });
    }
  }

  private classifyRemove(group: MessageRef[], err: unknown, report: RemoveReport): void {
    if (isGone(err)) report.deleted.push(...group);
    else if (isMismatch(err)) report.refused.push(...group);
    else report.failed.push(...group);
  }
}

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
