// What the check of senders found, counted per account (an id, never an address or a subject), and written once a day
// to the log by the API: how many mails were verified, not verified, or left unknown, and why. It exists so an
// administrator can see, without anyone reading a mail, whether the server of an account gives us what we need.

import type { SenderReason } from '@plimail/mime';

export type SenderCounts = {
  verified: number;
  notVerified: number;
  unknown: number;
  reasons: Partial<Record<SenderReason, number>>;
};

class SenderStats {
  private readonly accounts = new Map<string, SenderCounts>();

  record(accountId: string, verified: boolean | null, reason: SenderReason): void {
    const c = this.accounts.get(accountId) ?? { verified: 0, notVerified: 0, unknown: 0, reasons: {} };
    if (verified === true) c.verified++;
    else if (verified === false) c.notVerified++;
    else c.unknown++;
    c.reasons[reason] = (c.reasons[reason] ?? 0) + 1;
    this.accounts.set(accountId, c);
  }

  /** What was counted since the last call, per account; the counters start again. */
  take(): { accountId: string; counts: SenderCounts }[] {
    const out = [...this.accounts].map(([accountId, counts]) => ({ accountId, counts }));
    this.accounts.clear();
    return out;
  }
}

export const senderStats = new SenderStats();
