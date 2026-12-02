// The IMAP calls of the send side (`@plimail/smtp` ports), on the MailEngine. Plain forwarding, except
// the header block, handed over as bytes ended by a blank line.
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
  addFlag(ref: EngineRef, flag: string): Promise<void>;
  removeFlag(ref: EngineRef, flag: string): Promise<void>;
}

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
      // the server's bytes untouched (8-bit headers included), ended by a blank line
      return { block: Buffer.concat([headers, Buffer.from('\r\n\r\n')]), flags };
    },

    async fetchPart(ref, partId) {
      const [part] = await engine.fetchParts(ref, [partId]);
      return part ? { data: part.data, contentType: part.contentType } : null;
    },

    addFlag: (ref, flag) => engine.setFlags([ref], [flag], 'add'),
    removeFlag: (ref, flag) => engine.setFlags([ref], [flag], 'remove'),
  };
}
