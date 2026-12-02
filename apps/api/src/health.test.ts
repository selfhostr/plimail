import { describe, expect, it } from 'vitest';
import { aggregateHealth, STALE_SYNC_MS } from './health.ts';

const NOW = Date.parse('2026-01-01T12:00:00Z');
const START = NOW - 60 * 60 * 1000;
const iso = (agoMs: number) => new Date(NOW - agoMs).toISOString();
const good = { connected: true, idling: true, mode: 'idle' as const, lastSyncAt: iso(1000), lastError: null };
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

  it('is degraded when an IDLE-capable persistent account is not idling, not when it polls', () => {
    expect(run({ ...good, idling: false, mode: 'idle' }).accounts[0]?.problem).toBe('IDLE is not running');
    expect(run({ ...good, idling: false, mode: 'poll' }).status).toBe('ok');
  });

  it('gives IDLE its start-up grace: connected, not idling yet, the engine still says syncing', () => {
    expect(run({ ...good, idling: false, mode: 'idle', state: 'syncing' }).status).toBe('ok');
    expect(run({ ...good, idling: false, mode: 'idle', state: 'polling' }).accounts[0]?.problem).toBe(
      'IDLE is not running',
    );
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
