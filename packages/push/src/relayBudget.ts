/**
 * What the relay lets one instance send in a minute (`pushPerInstancePerMinute` in apps/push-relay), less a margin for
 * the retries, which are not counted here. Past the relay's own limit every user of the instance loses pushes.
 */
export const RELAY_SENDS_PER_MINUTE = 540;
const WINDOW_MS = 60_000;
/** Always allowed to a user, whatever their share, while the instance has sends left. */
const MIN_SHARE = 5;

export type RelayBudget = {
  /** True when one more send of this user may go out (and counts it). */
  take(userId: string): boolean;
};

/**
 * Shares the instance's minute at the relay between its users. A send is one push to one install, so many installs
 * weigh as much as many pushes. No user takes more than a quarter of the whole. Past half of it, a user goes on only
 * below an equal share of the other half (one more user counted, the next to come): what a few send without end is
 * theirs to lose, not the others'.
 */
export function createRelayBudget(
  limit: number = RELAY_SENDS_PER_MINUTE,
  now: () => number = Date.now,
): RelayBudget {
  /** The sends of the last minute, oldest first: at most `limit`. */
  let sends: Array<{ at: number; userId: string }> = [];
  const used = new Map<string, number>();
  const forget = (t: number) => {
    // A clock set back would keep the later ones for ever.
    const kept = sends.filter((s) => s.at > t - WINDOW_MS && s.at <= t);
    if (kept.length === sends.length) return;
    sends = kept;
    used.clear();
    for (const s of kept) used.set(s.userId, (used.get(s.userId) ?? 0) + 1);
  };
  return {
    take(userId) {
      const t = now();
      forget(t);
      if (sends.length >= limit) return false;
      const mine = used.get(userId) ?? 0;
      if (mine >= limit / 4) return false;
      const half = limit / 2;
      if (sends.length >= half && mine >= Math.max(MIN_SHARE, Math.floor(half / (used.size + 1))))
        return false;
      sends.push({ at: t, userId });
      used.set(userId, mine + 1);
      return true;
    },
  };
}

/** The one of this process: new mail, chat, reminders and silent pushes all go through the same relay. */
export const instanceRelayBudget = createRelayBudget();
