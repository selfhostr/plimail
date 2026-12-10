import { describe, expect, it } from 'vitest';
import { HealthBody, systemRoutes, UpdateStatusBody, VersionBody } from './system.ts';

describe('system contract', () => {
  it('has unique route ids, and needs a session only for the diagnostics report', () => {
    expect(new Set(systemRoutes.map((r) => r.id)).size).toBe(systemRoutes.length);
    for (const r of systemRoutes)
      expect(r.auth, r.id).toBe(r.id === 'diagnostics.report' ? 'session' : 'none');
  });

  it('accepts the health and version answers', () => {
    expect(HealthBody.safeParse({ status: 'ok' }).success).toBe(true);
    expect(VersionBody.safeParse({ version: '0.1.0', sha: 'dev' }).success).toBe(true);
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
