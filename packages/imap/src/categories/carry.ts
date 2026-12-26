// A move whose new UID the server did not name (no UIDPLUS, an empty COPYUID, a pairing left ambiguous)
// loses its row: the source UID may name another message in the destination, so the row goes and the
// destination's sync files the message again. What only Plimail knew about it (its category, an
// unsubscribe, the Bcc of a sent copy) waits here, keyed by account, destination and Message-ID, until
// that sync inserts the message: the sync puts the state back and does not take it for new mail.
// In memory: the destination is synced right after the move, and a restart in between loses only what
// was always lost before. A row with no Message-ID has nothing to be found by and is not kept.

/** The columns put back on the re-filed row. Everything else the sync reads from the server. */
export type CarriedState = {
  category: string | null;
  unsubscribedAt: Date | null;
  unsubscribeState: string | null;
  /** `messages.bcc_addresses` as read (jsonb, already parsed). */
  bccAddresses: unknown;
};

export type DroppedRow = CarriedState & { accountId: string; messageId: string | null; date: Date | null };

export const CARRY_TTL_MS = 15 * 60_000;
export const MAX_CARRIES = 5000;
/** The re-filed copy has the dropped row's date; a second of slack covers rounding. */
const DATE_SLACK_MS = 1000;

type Entry = { date: number | null; state: CarriedState; until: number };

const keyOf = (accountId: string, folder: string, messageId: string) =>
  `${accountId}\u0000${folder}\u0000${messageId}`;
const timeOf = (d: Date | null): number | null => {
  const t = d === null ? Number.NaN : d.getTime();
  return Number.isFinite(t) ? t : null;
};

export class MovedRowCarry {
  private readonly entries = new Map<string, Entry[]>();
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  /** Rows a move dropped on their way to `folder`. Two copies of one message keep one entry each. */
  remember(folder: string, rows: readonly DroppedRow[]): void {
    const now = this.now();
    this.prune(now);
    for (const row of rows) {
      if (!row.messageId) continue;
      const key = keyOf(row.accountId, folder, row.messageId);
      const kept = (this.entries.get(key) ?? []).filter((e) => e.until > now);
      // Re-inserted last, so the oldest key is the first one evicted.
      this.entries.delete(key);
      const state = {
        category: row.category,
        unsubscribedAt: row.unsubscribedAt,
        unsubscribeState: row.unsubscribeState,
        bccAddresses: row.bccAddresses,
      };
      this.entries.set(key, [...kept, { date: timeOf(row.date), state, until: now + CARRY_TTL_MS }]);
    }
    while (this.entries.size > MAX_CARRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  /** The state of a message the sync just inserted, or null when no move dropped it. Taken once. */
  take(accountId: string, folder: string, messageId: string | null, date: Date | null): CarriedState | null {
    if (!messageId || this.entries.size === 0) return null;
    const now = this.now();
    const key = keyOf(accountId, folder, messageId);
    const live = (this.entries.get(key) ?? []).filter((e) => e.until > now);
    const t = timeOf(date);
    const i = live.findIndex((e) => e.date === null || t === null || Math.abs(e.date - t) <= DATE_SLACK_MS);
    const [hit] = i === -1 ? [] : live.splice(i, 1);
    if (live.length > 0) this.entries.set(key, live);
    else this.entries.delete(key);
    return hit?.state ?? null;
  }

  get size(): number {
    return this.entries.size;
  }

  private prune(now: number): void {
    for (const [key, list] of this.entries) {
      const live = list.filter((e) => e.until > now);
      if (live.length > 0) this.entries.set(key, live);
      else this.entries.delete(key);
    }
  }
}
