import { describe, expect, it } from 'vitest';
import { aggregateHealth, STALE_SYNC_MS } from './health.ts';

const NOW = Date.parse('2026-01-01T12:00:00Z');
const START = NOW - 60 * 60 * 1000;
const iso = (agoMs: number) => new Date(NOW - agoMs).toISOString();
const good = {
  connected: true,
  idling: true,
  mode: 'idle' as const,
  lastSyncAt: iso(1000),
  lastError: null,
  state: 'idle' as const,
  problem: null,
  lastSyncAgeMs: 1000,
};
const run = (health: Parameters<typeof aggregateHealth>[0][number]['health']) =>
  aggregateHealth([{ accountId: 'a', health }], NOW, START);

describe('aggregateHealth', () => {
  it('is ok with no account and with a healthy one', () => {
    expect(aggregateHealth([], NOW, START)).toEqual({ status: 'ok', accounts: [] });
    expect(run(good).status).toBe('ok');
  });

  it('is degraded when the account errors, is disconnected or has not synced for too long', () => {
    expect(run({ ...good, lastError: 'AUTHENTICATIONFAILED' }).accounts[0]?.problem).toContain(
      'AUTHENTICATIONFAILED',
    );
    expect(run({ ...good, connected: false }).accounts[0]?.problem).toBe('not connected');
    expect(run({ ...good, lastSyncAt: iso(STALE_SYNC_MS + 1) }).status).toBe('degraded');
  });

  it("reports the engine's problem, not a momentary idling: false", () => {
    // A command in flight drops IDLE for a moment: the engine counts missed checks before it says so.
    expect(run({ ...good, idling: false, state: 'syncing' }).status).toBe('ok');
    const missed = 'IDLE-capable account not idling for 3 health checks';
    expect(run({ ...good, idling: false, state: 'polling', problem: missed }).accounts[0]?.problem).toBe(
      missed,
    );
    const failing = 'reconnects keep failing: 6 attempts without a stable session';
    expect(run({ ...good, state: 'failed', problem: failing }).status).toBe('degraded');
  });

  it('accepts a polled account (mode poll) as healthy', () => {
    const polled = run({ ...good, idling: false, mode: 'poll', state: 'polling' });
    expect(polled).toEqual({
      status: 'ok',
      accounts: [
        {
          accountId: 'a',
          connected: true,
          idling: false,
          mode: 'poll',
          lastSyncAt: iso(1000),
          lastError: null,
        },
      ],
    });
  });

  it('counts an account that never synced from the start of the process', () => {
    expect(run({ ...good, lastSyncAt: null }).status).toBe('degraded');
    const fresh = aggregateHealth(
      [{ accountId: 'a', health: { ...good, lastSyncAt: null } }],
      NOW,
      NOW - 1000,
    );
    expect(fresh.status).toBe('ok');
  });
});
