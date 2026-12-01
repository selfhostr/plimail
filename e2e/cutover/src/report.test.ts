import { describe, expect, it } from 'vitest';
import { loadCutoverConfig } from './config.ts';
import { Checks, renderReport } from './report.ts';
import { messageIds, seedMessages } from './world.ts';

describe('report', () => {
  it('counts outcomes per phase and escapes table cells', async () => {
    const checks = new Checks();
    await checks.run('auth', 'ok', async () => true);
    await checks.run('auth', 'refused', async () => 'a | b');
    checks.phase = 'reverse';
    await checks.run('mail', 'throws', async () => {
      throw new Error('boom\nline');
    });
    checks.add('auth', 'sessions', 'expected', 'sign in again');
    const md = renderReport(checks.list, { date: 'now' });
    expect(md).toContain('## forward\n\n1 passed, 1 failed, 0 expected differences.');
    expect(md).toContain('## reverse\n\n0 passed, 1 failed, 1 expected differences.');
    expect(md).toContain('| auth | refused | fail | a \\| b |');
    expect(md).toContain('| mail | throws | fail | boom line |');
    expect(checks.failed).toHaveLength(2);
  });
});

describe('config', () => {
  it('reads overrides and keeps the defaults otherwise', () => {
    const cfg = loadCutoverConfig({
      CUTOVER_MAIL_HOST: '10.0.0.1',
      CUTOVER_REVERSE: '0',
      LEGACY_HTTP_PORT: 'x',
    });
    expect(cfg.mailHost).toBe('10.0.0.1');
    expect(cfg.reverse).toBe(false);
    expect(cfg.legacyPort).toBe(33000);
    expect(cfg.encryptionKey).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('seed messages', () => {
  it('carry the Message-IDs the checks look for', () => {
    const raw = seedMessages('run1', 'u7@lab.test').join('\n');
    for (const id of Object.values(messageIds('run1'))) expect(raw).toContain(`Message-ID: ${id}`);
  });
});
