import { describe, expect, it } from 'vitest';
import { HealthBody, systemRoutes, UpdateStatusBody, VersionBody } from './system.ts';

describe('system contract', () => {
  it('has unique route ids, and needs a session only for the diagnostics report', () => {
    expect(new Set(systemRoutes.map((r) => r.id)).size).toBe(systemRoutes.length);
    for (const r of systemRoutes)
      expect(r.auth, r.id).toBe(r.id === 'diagnostics.report' ? 'session' : 'none');
  });

  it('accepts the health answer with or without what the requests show of https', () => {
    const https = { proxySilent: true, plainHttp: false };
    expect(HealthBody.safeParse({ status: 'ok', accounts: [], https }).success).toBe(true);
    expect(HealthBody.safeParse({ status: 'ok', accounts: [] }).success).toBe(true);
    expect(HealthBody.safeParse({ status: 'ok', https: { proxySilent: true } }).success).toBe(false);
  });

  it('accepts the health and version answers', () => {
    expect(HealthBody.safeParse({ status: 'ok' }).success).toBe(true);
    expect(VersionBody.safeParse({ version: '0.1.0', sha: 'dev' }).success).toBe(true);
  });

  it('accepts an account with or without the body indexer progress, and refuses an unknown state', () => {
    const account = {
      accountId: 'a',
      connected: true,
      idling: true,
      mode: 'idle',
      lastSyncAt: null,
      lastError: null,
    };
    const bodyIndex = { state: 'running', filled: 5175, total: 20215, skipped: 3 };
    expect(HealthBody.safeParse({ status: 'ok', accounts: [account] }).success).toBe(true);
    expect(HealthBody.safeParse({ status: 'ok', accounts: [{ ...account, bodyIndex }] }).success).toBe(true);
    const odd = { ...account, bodyIndex: { ...bodyIndex, state: 'stuck' } };
    expect(HealthBody.safeParse({ status: 'ok', accounts: [odd] }).success).toBe(false);
  });

  it('accepts an account with or without the semantic indexer progress, and refuses an unknown state', () => {
    const account = {
      accountId: 'a',
      connected: true,
      idling: true,
      mode: 'idle',
      lastSyncAt: null,
      lastError: null,
    };
    const semantic = { state: 'running', filled: 120, total: 20215 };
    expect(HealthBody.safeParse({ status: 'ok', accounts: [{ ...account, semantic }] }).success).toBe(true);
    const odd = { ...account, semantic: { ...semantic, state: 'stuck' } };
    expect(HealthBody.safeParse({ status: 'ok', accounts: [odd] }).success).toBe(false);
  });

  it('accepts an account with or without its STATUS freshness, and refuses a negative count', () => {
    const account = {
      accountId: 'a',
      connected: true,
      idling: true,
      mode: 'idle',
      lastSyncAt: null,
      lastError: null,
    };
    const statusFreshness = {
      folders: 24,
      stale: 2,
      neverObserved: 1,
      oldestAgeMs: 912_000,
      boundMs: 600_000,
    };
    expect(HealthBody.safeParse({ status: 'ok', accounts: [{ ...account, statusFreshness }] }).success).toBe(
      true,
    );
    const none = { ...statusFreshness, folders: 0, stale: 0, neverObserved: 0, oldestAgeMs: null };
    expect(
      HealthBody.safeParse({ status: 'ok', accounts: [{ ...account, statusFreshness: none }] }).success,
    ).toBe(true);
    const odd = { ...account, statusFreshness: { ...statusFreshness, stale: -1 } };
    expect(HealthBody.safeParse({ status: 'ok', accounts: [odd] }).success).toBe(false);
  });

  it('accepts the enabled and disabled update answers', () => {
    const enabled = {
      current: '0.1.0',
      latest: '0.2.0',
      url: 'https://example.org/r',
      updateAvailable: true,
      disabled: false,
    };
    const disabled = { current: '0.1.0', latest: null, updateAvailable: false, disabled: true };
    expect(UpdateStatusBody.safeParse(enabled).success).toBe(true);
    expect(UpdateStatusBody.safeParse(disabled).success).toBe(true);
    expect(UpdateStatusBody.safeParse({ current: '0.1.0' }).success).toBe(false);
  });
});
