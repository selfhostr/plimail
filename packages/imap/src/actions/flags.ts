import type { MessageRef } from '@plimail/contract';
import type { ImapFlow } from 'imapflow';
import { uidValidityChanged, verifyIdentity } from './identity.ts';
import {
  ActionError,
  fetchIdentities,
  groupBy,
  KeyedMutex,
  sleep,
  uidSet,
  type WithClient,
} from './types.ts';

const accountLock = new KeyedMutex();

export type SetFlagsOptions = {
  attempts?: number;
  retryDelayMs?: number;
  /**
   * Runs on the same leased session right after a STORE the server took, once the folder's lock is
   * released (the engine re-reads the folder's server counts there). Its failure is not the STORE's.
   */
  afterStore?: (client: ImapFlow, accountId: string, folder: string) => Promise<void>;
  /**
   * Asked once the folder is selected: `false` leaves the folder's refs untouched and reports them in
   * `skipped` (labels: a folder whose PERMANENTFLAGS cannot keep a keyword).
   */
  accepts?: (client: ImapFlow) => boolean;
};

export type FlagRefusal = 'mismatch' | 'unprovable' | 'uidvalidity_changed';

export type SetFlagsReport = {
  /** The server took the STORE for these. */
  applied: MessageRef[];
  /** No message at that UID any more: nothing was stored. */
  gone: MessageRef[];
  /** The UID may name another message: never touched. */
  refused: Array<{ ref: MessageRef; reason: FlagRefusal }>;
  /** `accepts` said no for their folder: nothing was stored. */
  skipped: MessageRef[];
};

const emptyReport = (): SetFlagsReport => ({ applied: [], gone: [], refused: [], skipped: [] });

/**
 * Checks each ref of one folder against the selected mailbox: UIDVALIDITY, then Message-ID. A message
 * neither side has a Message-ID for is accepted only when the ref's UIDVALIDITY was checked: UID plus
 * UIDVALIDITY then names it (RFC 3501), and a flag is not an expunge.
 */
async function checkRefs(
  client: ImapFlow,
  group: readonly MessageRef[],
  report: SetFlagsReport,
): Promise<MessageRef[]> {
  const ok: MessageRef[] = [];
  const candidates: MessageRef[] = [];
  for (const ref of group) {
    if (uidValidityChanged(client, ref)) report.refused.push({ ref, reason: 'uidvalidity_changed' });
    else candidates.push(ref);
  }
  const ids = await fetchIdentities(
    client,
    candidates.map((r) => r.uid),
  );
  const serverUidValidity = client.mailbox ? client.mailbox.uidValidity : undefined;
  for (const ref of candidates) {
    const verdict = await verifyIdentity(client, ref.uid, ids.get(ref.uid), ref.messageId);
    if (verdict === 'match') ok.push(ref);
    else if (verdict === 'absent') report.gone.push(ref);
    else if (verdict === 'unprovable' && ref.uidValidity !== undefined && serverUidValidity != null)
      ok.push(ref);
    else report.refused.push({ ref, reason: verdict });
  }
  return ok;
}

/**
 * UID STORE on every ref, grouped by folder, serialised per account. Every ref is checked against the
 * server under the folder's lock first (see checkRefs); one that does not check out is reported and never
 * touched. Each group gets `attempts` tries; an unconfirmed store (`false`) is a failure, never a success.
 * Throws after the last attempt so the caller can queue a durable push.
 */
export async function setFlags(
  withClient: WithClient,
  refs: readonly MessageRef[],
  flags: readonly string[],
  mode: 'add' | 'remove',
  { attempts = 2, retryDelayMs = 400, afterStore, accepts }: SetFlagsOptions = {},
): Promise<SetFlagsReport> {
  const report = emptyReport();
  for (const [accountId, forAccount] of groupBy(refs, (r) => r.accountId)) {
    await accountLock.run(accountId, async () => {
      for (const group of groupBy(forAccount, (r) => r.folder).values()) {
        const [first] = group;
        if (!first) continue;
        let lastError: unknown;
        let outcome: SetFlagsReport | undefined;
        for (let attempt = 1; attempt <= attempts; attempt++) {
          try {
            outcome = await withClient(accountId, async (client) => {
              const part = emptyReport();
              const lock = await client.getMailboxLock(first.folder);
              try {
                if (accepts && !accepts(client)) {
                  part.skipped.push(...group);
                  return part;
                }
                const ok = await checkRefs(client, group, part);
                if (ok.length === 0) return part;
                const apply = mode === 'add' ? client.messageFlagsAdd : client.messageFlagsRemove;
                const uids = ok.map((r) => r.uid);
                if (!(await apply.call(client, uidSet(uids), [...flags], { uid: true }))) {
                  throw new ActionError('flags_not_applied', `no matching message in ${first.folder}`);
                }
                part.applied.push(...ok);
              } finally {
                lock.release();
              }
              await afterStore?.(client, accountId, first.folder).catch(() => {});
              return part;
            });
            lastError = undefined;
            break;
          } catch (error) {
            lastError = error;
            if (attempt < attempts) await sleep(retryDelayMs);
          }
        }
        if (lastError || !outcome) throw lastError;
        report.applied.push(...outcome.applied);
        report.gone.push(...outcome.gone);
        report.refused.push(...outcome.refused);
        report.skipped.push(...outcome.skipped);
      }
    });
  }
  return report;
}
