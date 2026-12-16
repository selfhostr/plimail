import type { Logger } from '@plimail/core';

/** This many incomplete syncs of a folder in a row, with no complete one between, mark it stuck. */
export const INCOMPLETE_SYNCS_STUCK = 3;

type Streak = { count: number; reason: string; reported: boolean };

/**
 * Folders whose sync keeps ending incomplete (the server's UID set never matches EXISTS, a UID that cannot be
 * fetched, ...). Such a folder records no checkpoint, so its new mail never shows, while the tick itself
 * succeeds. Past `INCOMPLETE_SYNCS_STUCK` runs in a row the folder is stuck: the account's health carries a
 * `problem` (the health route then reports it degraded) and one warning is logged, until a sync completes.
 */
export class IncompleteSyncs {
  private readonly byAccount = new Map<string, Map<string, Streak>>();
  private readonly log: Logger;
  private readonly threshold: number;

  constructor(log: Logger, threshold = INCOMPLETE_SYNCS_STUCK) {
    this.log = log;
    this.threshold = threshold;
  }

  note(
    accountId: string,
    folder: string,
    result: { complete: boolean; incompleteReason: string | null },
  ): void {
    if (result.complete) {
      const folders = this.byAccount.get(accountId);
      const streak = folders?.get(folder);
      if (!folders || !streak) return;
      folders.delete(folder);
      if (folders.size === 0) this.byAccount.delete(accountId);
      if (streak.reported)
        this.log.info({ accountId, folder }, 'sync: folder complete again after being stuck');
      return;
    }
    const reason = result.incompleteReason ?? 'unknown';
    // stopping the account or the engine cut the sync short: it says nothing about the folder
    if (reason === 'aborted') return;
    let folders = this.byAccount.get(accountId);
    if (!folders) {
      folders = new Map();
      this.byAccount.set(accountId, folders);
    }
    const streak = folders.get(folder) ?? { count: 0, reason, reported: false };
    streak.count++;
    streak.reason = reason;
    folders.set(folder, streak);
    if (streak.count >= this.threshold && !streak.reported) {
      streak.reported = true;
      this.log.warn(
        { accountId, folder, reason, runs: streak.count },
        'sync: folder stuck, every sync ends incomplete and its new mail is not shown',
      );
    }
  }

  /**
   * The account's stuck folders in words, or null. Only INBOX is named: other folder names are the user's
   * own and this text reaches the health route.
   */
  problem(accountId: string): string | null {
    const stuck = [...(this.byAccount.get(accountId) ?? new Map<string, Streak>())].filter(
      ([, s]) => s.count >= this.threshold,
    );
    if (stuck.length === 0) return null;
    const inbox = stuck.find(([folder]) => folder === 'INBOX');
    const others = stuck.length - (inbox ? 1 : 0);
    const parts: string[] = [];
    if (inbox) parts.push(`INBOX sync incomplete (${inbox[1].reason})`);
    if (others > 0)
      parts.push(`sync incomplete in ${others} ${inbox ? 'other ' : ''}folder${others > 1 ? 's' : ''}`);
    return parts.join(', ');
  }

  forget(accountId: string): void {
    this.byAccount.delete(accountId);
  }
}
