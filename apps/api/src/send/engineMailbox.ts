// The IMAP calls of the send side (`@plimail/smtp` ports), on the MailEngine. The interface is being
// reworked (issue #41): the calls it does not have yet are used when the engine has them, and degrade
// as noted otherwise, so this file shrinks to plain forwarding once #41 lands.
import type { MailEngine, MessageRef } from '@plimail/contract';
import type { DraftMailbox, GuardedRemoval, MailboxRef } from '@plimail/smtp';

/** The #41 additions, optional until they are in the interface. */
type Planned = {
  fetchRaw?(ref: MessageRef): Promise<Uint8Array>;
  fetchHeaders?(ref: MessageRef): Promise<string>;
  /** The shape of the fake engine and of apps/api/src/mail/engine.ts (#62). */
  fetchPart?(
    ref: MessageRef,
    partId: string,
  ): Promise<{ content: Uint8Array; contentType: string | null } | null>;
  /** The shape proposed in #54. */
  fetchParts?(
    ref: MessageRef,
    partIds: string[],
  ): Promise<Array<{ contentType?: string | null; data?: Uint8Array; content?: Uint8Array }>>;
  findUidByMessageId?(accountId: string, folder: string, messageId: string): Promise<number | null>;
  removeDraft?(accountId: string, folder: string, uid: number): Promise<string>;
};

/** A message as the engine names it; `uidValidity` rides along for the #41 MessageRef. */
export type EngineRef = MessageRef & { uidValidity?: number | null };

export class EngineUnavailable extends Error {
  override name = 'EngineUnavailable';
}

/** What the routes need beyond the smtp ports. */
export interface SendMailbox extends DraftMailbox {
  fetchRaw(ref: EngineRef): Promise<Uint8Array>;
  /** The header block (headers alone when the engine can, else the whole message). */
  fetchHeaderBlock(ref: EngineRef): Promise<Uint8Array>;
  fetchPart(ref: EngineRef, partId: string): Promise<{ data: Uint8Array; contentType: string } | null>;
  addFlag(ref: EngineRef, flag: string): Promise<void>;
  removeFlag(ref: EngineRef, flag: string): Promise<void>;
}

const isNamed = (err: unknown, re: RegExp) =>
  err instanceof Error && (re.test(err.name) || re.test((err as { code?: string }).code ?? ''));

/** Reads what an expunge refused as the smtp port wants it (INV-01). */
function removal(outcome: unknown): GuardedRemoval {
  if (outcome === 'removed' || outcome === 'gone') return outcome;
  return 'mismatch';
}

export function engineMailbox(engine: MailEngine): SendMailbox {
  const e = engine as MailEngine & Planned;
  return {
    append: async (accountId, folder, raw, flags) => engine.append(accountId, folder, raw, flags),
    // Without the search the uid stays unknown: the next sync of the folder writes the row.
    findUidByMessageId: async (accountId, folder, messageId) =>
      e.findUidByMessageId ? e.findUidByMessageId(accountId, folder, messageId) : null,
    syncFolder: (accountId, folder) => engine.syncFolder(accountId, folder),

    async removeIfMessageId(ref: MailboxRef): Promise<GuardedRemoval> {
      try {
        const result: unknown = await engine.remove([ref]);
        // #41: one outcome per ref. Today: resolves when removed, throws when refused.
        return Array.isArray(result) ? removal((result[0] as { outcome?: unknown })?.outcome) : 'removed';
      } catch (err) {
        if (isNamed(err, /mismatch/i)) return 'mismatch';
        if (isNamed(err, /notfound|gone/i)) return 'gone';
        throw err;
      }
    },

    async removeUnchecked(accountId, folder, uid) {
      if (e.removeDraft) {
        await e.removeDraft(accountId, folder, uid);
        return;
      }
      await engine.remove([{ accountId, folder, uid, messageId: null }]);
    },

    async fetchRaw(ref) {
      if (!e.fetchRaw) throw new EngineUnavailable('the engine cannot read raw messages yet');
      return e.fetchRaw(ref);
    },

    async fetchHeaderBlock(ref) {
      if (e.fetchHeaders) return Buffer.from(`${await e.fetchHeaders(ref)}\r\n\r\n`, 'latin1');
      if (!e.fetchRaw) throw new EngineUnavailable('the engine cannot read headers yet');
      return e.fetchRaw(ref);
    },

    async fetchPart(ref, partId) {
      if (e.fetchPart) {
        const part = await e.fetchPart(ref, partId);
        return part ? { data: part.content, contentType: part.contentType ?? '' } : null;
      }
      if (!e.fetchParts) throw new EngineUnavailable('the engine cannot read message parts yet');
      const [part] = await e.fetchParts(ref, [partId]);
      const data = part?.data ?? part?.content;
      return part && data ? { data, contentType: part.contentType ?? '' } : null;
    },

    addFlag: (ref, flag) => engine.setFlags([ref], [flag], 'add'),
    removeFlag: (ref, flag) => engine.setFlags([ref], [flag], 'remove'),
  };
}
