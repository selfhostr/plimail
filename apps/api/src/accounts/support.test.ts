import { describe, expect, it } from 'vitest';
import { classifyAccountError } from './errorCodes.ts';
import { ConnectionPolicy, createKeyedSerializer, RateLimiter } from './support.ts';

describe('RateLimiter', () => {
  it('limits after max hits and resets with the window', () => {
    let t = 0;
    const rl = new RateLimiter(() => t);
    for (let i = 0; i < 3; i++) expect(rl.consume('k', 3, 1000).limited).toBe(false);
    expect(rl.consume('k', 3, 1000)).toEqual({ limited: true, resetMs: 1000 });
    expect(rl.consume('other', 3, 1000).limited).toBe(false);
    t = 400;
    expect(rl.consume('k', 3, 1000).resetMs).toBe(600);
    t = 1000;
    expect(rl.consume('k', 3, 1000).limited).toBe(false);
  });
});

describe('ConnectionPolicy', () => {
  it('caches for 30 s and reloads after invalidate', async () => {
    let t = 0;
    let n = 0;
    const p = new ConnectionPolicy(
      async () => ({ allowPrivateHosts: ++n > 1, allowInsecureTls: false, allowNonstandardPorts: false }),
      () => t,
    );
    expect((await p.get()).allowPrivateHosts).toBe(false);
    t = 29_999;
    expect((await p.get()).allowPrivateHosts).toBe(false);
    t = 30_000;
    expect((await p.get()).allowPrivateHosts).toBe(true);
    p.invalidate();
    await p.get();
    expect(n).toBe(3);
  });
});

describe('createKeyedSerializer', () => {
  it('runs one key at a time in order, other keys in parallel, and survives a failure', async () => {
    const run = createKeyedSerializer();
    const log: string[] = [];
    const slow =
      (name: string, ms: number, fail = false) =>
      async () => {
        log.push(`${name}:start`);
        await new Promise((r) => setTimeout(r, ms));
        log.push(`${name}:end`);
        if (fail) throw new Error(name);
      };
    const a = run('x', slow('a', 20, true));
    const b = run('x', slow('b', 1));
    const c = run('y', slow('c', 1));
    await expect(a).rejects.toThrow('a');
    await Promise.all([b, c]);
    expect(log.indexOf('a:end')).toBeLessThan(log.indexOf('b:start'));
    expect(log.indexOf('c:start')).toBeLessThan(log.indexOf('a:end'));
  });
});

describe('classifyAccountError', () => {
  const pw = { oauth_provider: null, email_address: 'a@example.org' };
  it('password accounts: auth failure or a plain connection error', () => {
    expect(classifyAccountError(pw, 'bad', { authFailure: true })).toBe('auth_failed');
    expect(classifyAccountError(pw, 'ECONNREFUSED')).toBe('connection');
  });
  it('Microsoft with IMAP off, personal or work, before any auth rule', () => {
    const detail = 'User is authenticated but not connected.';
    const ms = (email: string, tenant?: string) => ({
      oauth_provider: 'microsoft',
      email_address: email,
      oauth_tenant_id: tenant,
    });
    expect(classifyAccountError(ms('a@hotmail.co.uk'), detail, { authFailure: true })).toBe(
      'ms_imap_disabled_personal',
    );
    expect(classifyAccountError(ms('a@outlook.com.br'), detail)).toBe('ms_imap_disabled_personal');
    expect(classifyAccountError(ms('a@corp.example', 'consumers'), detail)).toBe('ms_imap_disabled_personal');
    expect(classifyAccountError(ms('a@corp.example', 'tenant-1'), detail)).toBe('ms_imap_disabled_work');
  });
  it('OAuth: recorded refresh failure, else a fresh token means connection, else reauth', () => {
    const g = { oauth_provider: 'google', email_address: 'a@gmail.com' };
    expect(
      classifyAccountError(g, 'x', { authFailure: true, oauth: { refreshFailure: 'oauth_app_config' } }),
    ).toBe('oauth_app_config');
    expect(classifyAccountError(g, 'x', { authFailure: true, oauth: { freshToken: true } })).toBe(
      'connection',
    );
    expect(classifyAccountError(g, 'AUTHENTICATE failed')).toBe('oauth_reauth');
    expect(classifyAccountError(g, 'timeout')).toBe('connection');
  });
});
