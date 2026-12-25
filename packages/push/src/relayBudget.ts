import type { PushSendOptions } from './sender.ts';

/** Pushes a relay takes from one instance in a minute when it does not say (`X-Push-Limit`): a relay from before. */
export const DEFAULT_RELAY_LIMIT = 600;
/** The most that is believed of a relay: past it, the limit is this one. */
const MAX_RELAY_LIMIT = 1_000_000;
/** The header in which the relay tells an instance its limit; 0 is none. */
export const RELAY_LIMIT_HEADER = 'x-push-limit';
const WINDOW_MS = 60_000;
/** Below this many sends a user is never taken for greedy. */
const MODEST = 10;

type Urgency = PushSendOptions['urgency'];
/** `full`: the minute is spent, room comes back in `waitMs`. `greedy`, `silent`: this push gives way to the others. */
export type RelayRefusal = { reason: 'full'; waitMs: number } | { reason: 'greedy' | 'silent' };

export type RelayBudget = {
  /** Null when one more send of this user may go out (and counts it). */
  take(userId: string, urgency?: Urgency): RelayRefusal | null;
  /** What the relay said its limit is; undefined when it said nothing. */
  learn(header: unknown): void;
};

/**
 * Shares the instance's minute at the relay between its users. A send is one push to one install. While nobody takes
 * much more than the others, everything is there to use. A user is refused only when the budget runs short and they
 * took far more than the rest:
 * - past half of it, with a quarter of the whole theirs alone;
 * - past three quarters (nine tenths for an urgent push), with four times what the others have on average.
 *
 * A silent push (`low`) gives way from three quarters on. An urgent one (`high`) has the relay's reserve, a tenth
 * above the limit, when the relay is one that says its limit. The same rule as the relay's own (`FairLimiter` in
 * apps/push-relay), which sees devices where this sees people.
 */
export function createRelayBudget(now: () => number = Date.now): RelayBudget {
  let limit = DEFAULT_RELAY_LIMIT;
  let reserve = 0;
  /** The sends of the last minute, oldest first, from `first` on. */
  let sends: Array<{ at: number; userId: string }> = [];
  let first = 0;
  const used = new Map<string, number>();

  function forget(t: number) {
    // The clock was set back: starting over is better than keeping the later ones for ever.
    if ((sends.at(-1)?.at ?? t) > t) {
      sends = [];
      first = 0;
      used.clear();
    }
    for (let s = sends[first]; s && s.at <= t - WINDOW_MS; s = sends[++first]) {
      const left = (used.get(s.userId) ?? 1) - 1;
      if (left > 0) used.set(s.userId, left);
      else used.delete(s.userId);
    }
    if (first > 1000 && first * 2 > sends.length) {
      sends = sends.slice(first);
      first = 0;
    }
  }

  return {
    take(userId, urgency) {
      if (limit === 0) return null;
      const t = now();
      forget(t);
      const total = sends.length - first;
      const urgent = urgency === 'high';
      const over = total - limit - (urgent ? reserve : 0);
      if (over >= 0) return { reason: 'full', waitMs: (sends[first + over]?.at ?? t) + WINDOW_MS - t };
      const mine = used.get(userId) ?? 0;
      if (mine >= Math.max(MODEST, limit / 4) && total >= limit / 2) return { reason: 'greedy' };
      const scarce = total >= (limit * 3) / 4;
      if (scarce && (urgency === 'low' || urgency === 'very-low')) return { reason: 'silent' };
      const others = used.size - (mine > 0 ? 1 : 0);
      const ahead = mine >= MODEST && mine * others >= 4 * (total - mine);
      if (ahead && (urgent ? total >= (limit * 9) / 10 : scarce)) return { reason: 'greedy' };
      sends.push({ at: t, userId });
      used.set(userId, mine + 1);
      return null;
    },
    learn(header) {
      const said =
        typeof header === 'string' && /^\d+$/.test(header) ? Math.min(Number(header), MAX_RELAY_LIMIT) : null;
      limit = said ?? DEFAULT_RELAY_LIMIT;
      reserve = said === null ? 0 : Math.floor(said / 10);
    },
  };
}

/** The one of this process: new mail, chat, reminders and silent pushes all go through the same relay. */
export const instanceRelayBudget = createRelayBudget();
