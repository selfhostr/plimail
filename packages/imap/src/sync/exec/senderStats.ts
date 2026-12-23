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
  /**
   * Where the Authentication-Results headers sit, one count per header (a mail can have several): `top` with no
   * Received line above it, `second` with one, `lower` with more; then whether its authserv-id names the server
   * the account was judged against (`ours`, `other`, or `unknown` while that server is not known); `none` counts
   * the mails that have no such header at all.
   */
  position: Record<string, number>;
  /** The authserv-id of the headers that sit at `top`, with how many. */
  authservAtTop: Record<string, number>;
  /** The authserv-id of the headers that sit lower. */
  authservLower: Record<string, number>;
  /**
   * Of the mails with no Authentication-Results header at all: how many there are, how many have one Received line
   * only, how many carry the authenticated-sender mention in the strict shape, and how many of those name the address
   * of From. Numbers only.
   */
  noHeader: { mails: number; oneReceived: number; authMention: number; sameAsFrom: number };
  /**
   * Of the mails judged `no_pass` (a header of the right server, at the right place, with no pass that counts): how many,
   * the `method=result` pairs the top headers showed (each counted once per mail, twenty at most), and for `auth=pass`
   * and for `spf=pass` whether the identity (`smtp.auth`, `smtp.mailfrom`) was exactly the From address (`same`), another
   * (`other`) or absent (`none`). Methods and results only: nothing a sender wrote is logged.
   */
  noPass: { mails: number; pairs: Record<string, number>; auth: Who; spf: Who };
  /** The `by` host of the Received line right under the highest header (the one that must be the server's). */
  belowTop: Record<string, number>;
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

const top = (m: Map<string, number>, n = MAX_NAMES): Record<string, number> =>
  Object.fromEntries([...m].sort((a, b) => b[1] - a[1]).slice(0, n));

type Who = { same: number; other: number; none: number };

type Tally = {
  verified: number;
  notVerified: number;
  unknown: number;
  reasons: Partial<Record<SenderReason, number>>;
  receivedBy: Map<string, number>;
  authservId: Map<string, number>;
  noHeader: { mails: number; oneReceived: number; authMention: number; sameAsFrom: number };
  noPass: { mails: number; pairs: Map<string, number>; auth: Who; spf: Who };
  belowTop: Map<string, number>;
  position: Map<string, number>;
  authservAtTop: Map<string, number>;
  authservLower: Map<string, number>;
  trusted: string | null;
};

class SenderStats {
  private readonly accounts = new Map<string, Tally>();

  record(
    accountId: string,
    verified: boolean | null,
    reason: SenderReason,
    seen?: {
      receivedBy: string | null;
      authservId: string | null;
      trusted: string | null;
      /** One per Authentication-Results header of the mail: where it sits and what it is called. */
      noHeader?: { oneReceived: boolean; authMention: boolean; sameAsFrom: boolean } | null;
      belowTop?: string | null;
      noPass?: { pairs: string[]; auth: keyof Who | null; spf: keyof Who | null } | null;
      headers?: { position: 'top' | 'second' | 'lower'; id: string | null; ours: boolean | null }[];
    },
  ): void {
    const c = this.accounts.get(accountId) ?? {
      verified: 0,
      notVerified: 0,
      unknown: 0,
      reasons: {},
      receivedBy: new Map<string, number>(),
      authservId: new Map<string, number>(),
      noHeader: { mails: 0, oneReceived: 0, authMention: 0, sameAsFrom: 0 },
      noPass: {
        mails: 0,
        pairs: new Map<string, number>(),
        auth: { same: 0, other: 0, none: 0 },
        spf: { same: 0, other: 0, none: 0 },
      },
      belowTop: new Map<string, number>(),
      position: new Map<string, number>(),
      authservAtTop: new Map<string, number>(),
      authservLower: new Map<string, number>(),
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
      if (seen.noHeader) {
        c.noHeader.mails++;
        if (seen.noHeader.oneReceived) c.noHeader.oneReceived++;
        if (seen.noHeader.authMention) c.noHeader.authMention++;
        if (seen.noHeader.sameAsFrom) c.noHeader.sameAsFrom++;
      }
      if (seen.noPass) {
        c.noPass.mails++;
        for (const pair of seen.noPass.pairs) {
          if (c.noPass.pairs.has(pair) || c.noPass.pairs.size < 40)
            c.noPass.pairs.set(pair, (c.noPass.pairs.get(pair) ?? 0) + 1);
        }
        if (seen.noPass.auth) c.noPass.auth[seen.noPass.auth]++;
        if (seen.noPass.spf) c.noPass.spf[seen.noPass.spf]++;
      }
      if (seen.belowTop !== undefined && seen.belowTop !== null)
        bump(c.belowTop, nameOf(seen.belowTop, '(none)'));
      if (seen.headers?.length === 0) bump(c.position, 'none');
      for (const h of seen.headers ?? []) {
        bump(c.position, `${h.position}:${h.ours === null ? 'unknown' : h.ours ? 'ours' : 'other'}`);
        bump(h.position === 'top' ? c.authservAtTop : c.authservLower, nameOf(h.id, '(none)'));
      }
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
      noHeader: t.noHeader,
      noPass: { ...t.noPass, pairs: top(t.noPass.pairs, 20) },
      belowTop: top(t.belowTop),
      position: Object.fromEntries(t.position),
      authservAtTop: top(t.authservAtTop),
      authservLower: top(t.authservLower),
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
