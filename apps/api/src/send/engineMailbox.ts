// The IMAP calls of the send side (`@plimail/smtp` ports), on the MailEngine. Plain forwarding, except
// the header block, handed over as the server's bytes ended by a blank line.
import type { MailEngine, MessageRef, RemoveOutcome } from '@plimail/contract';
import type { DraftMailbox, GuardedRemoval, MailboxRef } from '@plimail/smtp';

/** A message as the engine names it. */
export type EngineRef = MessageRef;

/** What the routes need beyond the smtp ports. */
export interface SendMailbox extends DraftMailbox {
  fetchRaw(ref: EngineRef): Promise<Uint8Array>;
  /**
   * The header block and the flags the mail server holds now, from one FETCH: read receipts never trust the
   * synced row (`$MDNSent` may have been set since, here or by another client).
   */
  fetchHeadersAndFlags(ref: EngineRef): Promise<{ block: Uint8Array; flags: string[] }>;
  fetchPart(ref: EngineRef, partId: string): Promise<{ data: Uint8Array; contentType: string } | null>;
  /**
   * Stores a flag and says whether the server took it: false when the message is gone from its UID, so
   * nothing was stored. Throws when the ref was refused (UIDVALIDITY changed, another message at the UID)
   * or on a failure.
   */
  addFlag(ref: EngineRef, flag: string): Promise<boolean>;
  removeFlag(ref: EngineRef, flag: string): Promise<void>;
  /**
   * Adds an IMAP keyword (`$Forwarded`, `$ReplyAll`) and says whether the server kept it: false when the
   * folder's PERMANENTFLAGS cannot hold it or the ref no longer names its message. Throws on a failure.
   */
  addKeyword(ref: EngineRef, keyword: string): Promise<boolean>;
}

/** The per-ref flag report of the IMAP engine (`setFlagsReport`), when it has one. */
type FlagReportEngine = MailEngine & {
  setFlagsReport?(
    refs: MessageRef[],
    flags: string[],
    mode: 'add',
  ): Promise<{ applied: MessageRef[]; refused: Array<{ reason: string }> }>;
};

/** The keyword extra of the engine (mail/engine.ts EngineExtras), when it has one. */
type KeywordEngine = MailEngine & {
  setKeywords?(refs: MessageRef[], keywords: string[], mode: 'add'): Promise<{ applied: MessageRef[] }>;
};

/** The engine's outcome as the smtp port wants it (INV-01). An unconfirmed expunge is an error. */
function removal(outcome: RemoveOutcome | undefined): GuardedRemoval {
  if (outcome === 'removed' || outcome === 'gone') return outcome;
  if (outcome === 'failed' || outcome === undefined) throw new Error('expunge not confirmed');
  return 'mismatch';
}

export function engineMailbox(engine: MailEngine): SendMailbox {
  return {
    append: (accountId, folder, raw, flags) => engine.append(accountId, folder, raw, flags),
    findUidByMessageId: (accountId, folder, messageId) =>
      engine.findUidByMessageId(accountId, folder, messageId),
    syncFolder: (accountId, folder) => engine.syncFolder(accountId, folder),

    async removeIfMessageId(ref: MailboxRef): Promise<GuardedRemoval> {
      const [result] = await engine.remove([ref]);
      return removal(result?.outcome);
    },

    /** A UID the composer saved itself: the engine expunges it only when it carries `\Draft`. */
    async removeUnchecked(accountId, folder, uid) {
      await engine.removeDraft(accountId, folder, uid);
    },

    fetchRaw: (ref) => engine.fetchRaw(ref),

    async fetchHeadersAndFlags(ref) {
      const { headers, flags } = await engine.fetchHeaders(ref, { withFlags: true });
      return { block: Buffer.concat([headers, Buffer.from('\r\n\r\n')]), flags };
    },

    async fetchPart(ref, partId) {
      const [part] = await engine.fetchParts(ref, [partId]);
      return part ? { data: part.data, contentType: part.contentType } : null;
    },

    async addFlag(ref, flag) {
      const { setFlagsReport } = engine as FlagReportEngine;
      // Without the extra, setFlags throws on a refused ref and answers nothing more: a plain STORE.
      if (typeof setFlagsReport !== 'function') {
        await engine.setFlags([ref], [flag], 'add');
        return true;
      }
      const report = await setFlagsReport.call(engine, [ref], [flag], 'add');
      const [refused] = report.refused;
      if (refused) throw new Error(`flag not stored: the ref was refused (${refused.reason})`);
      return report.applied.length > 0;
    },
    removeFlag: (ref, flag) => engine.setFlags([ref], [flag], 'remove'),

    async addKeyword(ref, keyword) {
      const { setKeywords } = engine as KeywordEngine;
      // Without the extra there is no PERMANENTFLAGS check to ask for: a plain STORE, as before.
      if (typeof setKeywords !== 'function') {
        await engine.setFlags([ref], [keyword], 'add');
        return true;
      }
      const report = await setKeywords.call(engine, [ref], [keyword], 'add');
      return report.applied.length > 0;
    },
  };
}
