// What the check of senders found, counted per account (an id, never an address or a subject), and written once a day
// to the log by the API: how many mails were verified, not verified, or left unknown, and why. It exists so an
// administrator can see, without anyone reading a mail, whether the server of an account gives us what we need.

import type { SenderReason } from '@plimail/mime';

export type SenderCounts = {
  verified: number;
  notVerified: number;
  unknown: number;
  reasons: Partial<Record<SenderReason, number>>;
  /** The `by` host of the topmost Received line, with how many mails showed it: at most ten, most frequent first. */
  receivedBy: Record<string, number>;
  /** The authserv-id of the first Authentication-Results header ('(none)' when the mail has none). */
  authservId: Record<string, number>;
  /** The server name the account was judged against when the last mail was judged. */
  trusted: string | null;
};

const MAX_NAMES = 10;
const MAX_TRACKED = 40;
const NAME = /^[a-z0-9][a-z0-9.-]{0,98}$/;

/** A name worth logging: a host-looking word (this comes from a header, so never anything else). */
const nameOf = (v: string | null | undefined, none: string): string =>
  !v ? none : NAME.test(v) ? v : '(other)';

function bump(into: Map<string, number>, key: string): void {
  if (into.has(key) || into.size < MAX_TRACKED) into.set(key, (into.get(key) ?? 0) + 1);
}

const top = (m: Map<string, number>): Record<string, number> =>
  Object.fromEntries([...m].sort((a, b) => b[1] - a[1]).slice(0, MAX_NAMES));

type Tally = {
  verified: number;
  notVerified: number;
  unknown: number;
  reasons: Partial<Record<SenderReason, number>>;
  receivedBy: Map<string, number>;
  authservId: Map<string, number>;
  trusted: string | null;
};

class SenderStats {
  private readonly accounts = new Map<string, Tally>();

  record(
    accountId: string,
    verified: boolean | null,
    reason: SenderReason,
    seen?: { receivedBy: string | null; authservId: string | null; trusted: string | null },
  ): void {
    const c = this.accounts.get(accountId) ?? {
      verified: 0,
      notVerified: 0,
      unknown: 0,
      reasons: {},
      receivedBy: new Map<string, number>(),
      authservId: new Map<string, number>(),
      trusted: null,
    };
    if (verified === true) c.verified++;
    else if (verified === false) c.notVerified++;
    else c.unknown++;
    c.reasons[reason] = (c.reasons[reason] ?? 0) + 1;
    if (seen) {
      bump(c.receivedBy, nameOf(seen.receivedBy, '(none)'));
      bump(c.authservId, nameOf(seen.authservId, '(none)'));
      c.trusted = nameOf(seen.trusted, '(none)');
    }
    this.accounts.set(accountId, c);
  }

  private static counts(t: Tally): SenderCounts {
    return {
      verified: t.verified,
      notVerified: t.notVerified,
      unknown: t.unknown,
      reasons: t.reasons,
      receivedBy: top(t.receivedBy),
      authservId: top(t.authservId),
      trusted: t.trusted,
    };
  }

  /** What was counted since the last call, per account; the counters start again. */
  take(): { accountId: string; counts: SenderCounts }[] {
    const out = [...this.accounts].map(([accountId, t]) => ({ accountId, counts: SenderStats.counts(t) }));
    this.accounts.clear();
    return out;
  }

  /** The same for one account (the end of a backfill pass); null when nothing was judged. */
  takeOne(accountId: string): SenderCounts | null {
    const t = this.accounts.get(accountId);
    this.accounts.delete(accountId);
    return t ? SenderStats.counts(t) : null;
  }
}

export const senderStats = new SenderStats();
