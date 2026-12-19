import { describe, expect, it } from 'vitest';
import {
  aggregateHealth,
  DAV_STALE_INTERVALS,
  type DavAccountReport,
  davHealth,
  STALE_SYNC_MS,
} from './health.ts';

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
  it('carries the semantic indexer progress, which never makes the account degraded', () => {
    const semantic = { state: 'unavailable' as const, filled: 3, total: 9 };
    const out = aggregateHealth([{ accountId: 'a', health: good, semantic }], NOW, START);
    expect(out.status).toBe('ok');
    expect(out.accounts[0]?.semantic).toEqual(semantic);
    expect(run(good).accounts[0]).not.toHaveProperty('semantic');
  });

  it('carries the body indexer progress, which never makes the account degraded', () => {
    const bodyIndex = { state: 'backoff' as const, filled: 1, total: 9, skipped: 0 };
    const out = aggregateHealth([{ accountId: 'a', health: good, bodyIndex }], NOW, START);
    expect(out.status).toBe('ok');
    expect(out.accounts[0]?.bodyIndex).toEqual(bodyIndex);
    expect(run(good).accounts[0]).not.toHaveProperty('bodyIndex');
  });

  it('carries the folder STATUS freshness, which never makes the account degraded', () => {
    const statusFreshness = {
      folders: 12,
      stale: 3,
      neverObserved: 0,
      oldestAgeMs: 1_800_000,
      boundMs: 600_000,
    };
    const out = aggregateHealth([{ accountId: 'a', health: good, statusFreshness }], NOW, START);
    expect(out.status).toBe('ok');
    expect(out.accounts[0]?.statusFreshness).toEqual(statusFreshness);
    expect(run(good).accounts[0]).not.toHaveProperty('statusFreshness');
  });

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

describe('davHealth', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  const startedAt = now - 60 * 60_000;
  const interval = 15 * 60_000;
  const at = (agoMs: number) => new Date(now - agoMs).toISOString();
  const one = (lastSyncAt: string | null, lastError: string | null = null) =>
    davHealth(
      [{ accountId: 'a', kind: 'carddav', intervalMs: interval, lastSyncAt, lastError }],
      now,
      startedAt,
    )[0] as DavAccountReport;

  it('is fine within DAV_STALE_INTERVALS intervals of the last successful sync', () => {
    expect(one(at(DAV_STALE_INTERVALS * interval)).problem).toBeUndefined();
    expect(one(at(DAV_STALE_INTERVALS * interval + 1)).problem).toBe('no successful sync recently');
  });

  it('names a stored error first', () => {
    expect(one(at(0), 'Unauthorized').problem).toBe('error: Unauthorized');
  });

  it('counts an account that never synced from the start of the process', () => {
    expect(one(null).problem).toBe('no successful sync recently');
    const late = davHealth(
      [{ accountId: 'a', kind: 'caldav', intervalMs: 2 * 60 * 60_000, lastSyncAt: null, lastError: null }],
      now,
      startedAt,
    )[0] as DavAccountReport;
    expect(late).toEqual({ accountId: 'a', kind: 'caldav', lastSyncAt: null, lastError: null });
  });
});
