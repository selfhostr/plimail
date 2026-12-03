// Mail another client moved. The server shows a move as an EXPUNGE in the source and a new UID in the
// destination, so a sync cannot tell it from new mail by itself. Two signals do: the Message-ID is still
// cached in another folder (the destination synced first), or the row of that Message-ID was just dropped
// by the source's sync (the source synced first). This ledger keeps the second signal, in memory: a restart
// loses only a window of minutes, and the cost is one alert for mail that was moved.

/** How long a dropped Message-ID still marks a copy filed elsewhere as a move. */
export const GONE_TTL_MS = 10 * 60_000;
export const MAX_GONE = 5000;

export class RecentlyGone {
  private readonly entries = new Map<string, { folder: string; until: number }>();
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  /** Message-IDs of rows the sync of `folder` dropped because the server no longer lists them. */
  remember(accountId: string, folder: string, messageIds: readonly string[]): void {
    const now = this.now();
    for (const id of messageIds) {
      const key = `${accountId}\u0000${id}`;
      this.entries.delete(key); // re-inserted last: the oldest key is the first evicted
      this.entries.set(key, { folder, until: now + GONE_TTL_MS });
    }
    while (this.entries.size > MAX_GONE) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  /** Whether this Message-ID left another folder of the account within the window. */
  leftElsewhere(accountId: string, folder: string, messageId: string): boolean {
    const hit = this.entries.get(`${accountId}\u0000${messageId}`);
    return !!hit && hit.until > this.now() && hit.folder !== folder;
  }
}
