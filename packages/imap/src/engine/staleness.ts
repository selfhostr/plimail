// Wires the INBOX staleness probe (SPEC rule 37, conn/staleness.ts) to the engine: every 180 s each
// persistent account's INBOX is compared, over an independent login, with the cached rows. Missed mail
// means the live connection's view is frozen: it is recycled and the miss is recorded where health() shows it.
import type { Logger } from '@plimail/core';
import type { ConnectionManager } from '../conn/manager.ts';
import type { ProviderProfile } from '../conn/profiles.ts';
import {
  type InboxReader,
  probeInboxStaleness,
  STALENESS_CHECK_MS,
  stalenessAction,
} from '../conn/staleness.ts';
import type { WithClient } from '../status/index.ts';

export type StalenessHealth = {
  /** Last probe that ran to the end, ISO; null before the first. */
  lastProbeAt: string | null;
  /** Last time the probe found mail the live connection missed (`staleness_missed_mail`), ISO. */
  lastMissedAt: string | null;
  /** Messages missed at that time. */
  lastMissed: number;
  /** Persistent connections recycled because of a miss, since start. */
  recycled: number;
  /** The last probe failure (`staleness_error`), cleared by a probe that ran. */
  lastError: string | null;
};

export type StalenessWatchDeps = {
  conn: Pick<ConnectionManager, 'health' | 'probeState' | 'recycleStale'>;
  reader: InboxReader;
  log: Pick<Logger, 'warn'>;
  /** A brand-new login, closed afterwards (rule 37: connect within the probe's 25 s). */
  fresh: WithClient;
  /** The account's pool, for providers that refuse extra logins (`secondaryOverPool`). */
  pooled: WithClient;
  accounts: () => Iterable<string>;
  profile: (accountId: string) => ProviderProfile | undefined;
  intervalMs?: number;
};

const empty = (): StalenessHealth => ({
  lastProbeAt: null,
  lastMissedAt: null,
  lastMissed: 0,
  recycled: 0,
  lastError: null,
});

export class StalenessWatch {
  private readonly deps: StalenessWatchDeps;
  private readonly state = new Map<string, StalenessHealth>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;

  constructor(deps: StalenessWatchDeps) {
    this.deps = deps;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.checkAll(), this.deps.intervalMs ?? STALENESS_CHECK_MS);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  health(accountId: string): StalenessHealth {
    return { ...(this.state.get(accountId) ?? empty()) };
  }

  forget(accountId: string): void {
    this.state.delete(accountId);
  }

  /** One pass over every persistent account; a pass still running is joined, never doubled. */
  checkAll(): Promise<void> {
    if (this.running) return this.running;
    this.running = (async () => {
      for (const accountId of [...this.deps.accounts()]) await this.check(accountId);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async check(accountId: string): Promise<void> {
    const { conn, log } = this.deps;
    const h = conn.health(accountId);
    if (h.mode !== 'persistent' || !h.connected) return;
    // Before the account's first good sync the cached rows are behind by design (mail that came while the
    // process was down, a new account's first fill): the probe would call that missed mail and recycle a
    // connection that is busy catching up.
    if (h.lastSyncAt === null) return;
    const observed = conn.probeState(accountId).connection;
    if (!observed) return;
    const overPool = this.deps.profile(accountId)?.secondaryOverPool === true;
    // a refusing provider with no idle pooled session would only be asked for one more login
    if (overPool && h.cooldownUntil && h.pool.idle === 0) return;
    const record = this.record(accountId);
    let missed: number;
    try {
      const probe = await probeInboxStaleness(
        {
          reader: this.deps.reader,
          withClient: overPool ? this.deps.pooled : this.deps.fresh,
        },
        accountId,
      );
      record.lastError = null;
      if (probe.skipped) return;
      record.lastProbeAt = new Date().toISOString();
      missed = probe.missed;
    } catch (err) {
      // stopped or deleted while the probe ran: its login failing says nothing about the account
      if (!new Set(this.deps.accounts()).has(accountId)) return;
      record.lastError = err instanceof Error ? err.message : String(err);
      log.warn({ accountId, err, signal: 'staleness_error' }, 'staleness probe failed');
      return;
    }
    const now = conn.probeState(accountId);
    const action = stalenessAction({
      missed,
      sameConnection: now.connection === observed,
      syncRunningMs: now.syncRunningMs,
    });
    if (missed > 0) {
      record.lastMissedAt = new Date().toISOString();
      record.lastMissed = missed;
    }
    if (!action.act) return;
    if (!conn.recycleStale(accountId, observed, action.tickAfterMs)) return;
    record.recycled += 1;
    log.warn(
      { accountId, missed, signal: 'staleness_missed_mail' },
      'INBOX staleness probe found mail the live connection missed: connection recycled',
    );
  }

  private record(accountId: string): StalenessHealth {
    let r = this.state.get(accountId);
    if (!r) {
      r = empty();
      this.state.set(accountId, r);
    }
    return r;
  }
}
