// One token request at a time per account. The persistent connection and every pool session log in
// on their own, so a rejected token is usually seen by several of them at once. Microsoft rotates the
// refresh token on each refresh: two refreshes racing would strand one of them and lock the account
// out, and N sessions refreshing for one expiry wastes N-1 calls even with Google.
import type { TokenProvider } from './oauth.ts';

/** A forced refresh this recent is reused by a session whose (older) token was just rejected. */
export const REUSE_REFRESH_MS = 60_000;

/**
 * How long a forced refresh is remembered: the longest window anyone asks about (the connection
 * manager's fresh-token window is 15 minutes). Older ones are dropped, so the map holds neither stale
 * access tokens nor accounts removed long ago.
 */
export const KEEP_REFRESH_MS = 60 * 60_000;

type InFlight = { promise: Promise<string>; forced: boolean };
type Refreshed = { token: string; at: number };

export class TokenGate {
  private readonly provider: TokenProvider;
  private readonly now: () => number;
  private readonly inFlight = new Map<string, InFlight>();
  private readonly refreshed = new Map<string, Refreshed>();

  constructor(provider: TokenProvider, now: () => number = Date.now) {
    this.provider = provider;
    this.now = now;
  }

  /** A usable token; joins whatever request for the account is already running. */
  get(accountId: string): Promise<string> {
    const running = this.inFlight.get(accountId);
    if (running) return running.promise;
    return this.run(accountId, false);
  }

  /**
   * The server rejected `rejected`. Joins a refresh already running; reuses a refresh that finished
   * moments ago with a different token; otherwise asks the provider to refresh now.
   */
  async refresh(accountId: string, rejected: string): Promise<string> {
    for (;;) {
      const running = this.inFlight.get(accountId);
      if (running?.forced) return running.promise;
      if (running) {
        // a plain request may hand back the very token that was rejected: wait, then refresh
        await running.promise.catch(() => undefined);
        continue;
      }
      const last = this.refreshed.get(accountId);
      if (last && last.token !== rejected && this.now() - last.at < REUSE_REFRESH_MS) return last.token;
      return this.run(accountId, true);
    }
  }

  /** A forced refresh of the account succeeded within the last `ms` (at most KEEP_REFRESH_MS). */
  refreshedWithin(accountId: string, ms: number): boolean {
    const last = this.refreshed.get(accountId);
    return last !== undefined && this.now() - last.at < ms;
  }

  /** Records a forced refresh, after dropping the ones past KEEP_REFRESH_MS. */
  #keep(accountId: string, token: string): void {
    const t = this.now();
    this.refreshed.delete(accountId);
    for (const [id, r] of this.refreshed) {
      if (t - r.at < KEEP_REFRESH_MS) break;
      this.refreshed.delete(id);
    }
    this.refreshed.set(accountId, { token, at: t });
  }

  /** Forced refreshes remembered now (tests). */
  get refreshesHeld(): number {
    return this.refreshed.size;
  }

  private run(accountId: string, forced: boolean): Promise<string> {
    const promise = this.provider
      .getAccessToken(accountId, { forceRefresh: forced })
      .then((token) => {
        if (forced) this.#keep(accountId, token);
        return token;
      })
      .finally(() => {
        if (this.inFlight.get(accountId)?.promise === promise) this.inFlight.delete(accountId);
      });
    this.inFlight.set(accountId, { promise, forced });
    return promise;
  }
}
