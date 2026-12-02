import { describe, expect, it } from 'vitest';
import { readDiffEnv, readEnv } from './env.ts';

describe('readEnv', () => {
  it('defaults to the legacy stack and the lab', () => {
    const env = readEnv({});
    expect(env.baseUrl).toBe('http://localhost:13000');
    expect(env.mail).toMatchObject({
      host: 'host.docker.internal',
      imapPort: 1143,
      smtpPort: 1025,
      user: 'u5',
    });
    expect(env.seed).toBe(true);
    expect(env.seedVia).toBe('lmtp');
    expect(env.authProbe).toBe(true);
    expect(env.target).toBe('legacy');
    expect(env.caldav).toMatchObject({
      url: 'http://radicale:5232/',
      hostUrl: 'http://localhost:15232/',
      user: 'u5@lab.test',
    });
  });

  it('reads overrides', () => {
    const env = readEnv({
      CONTRACT_BASE_URL: 'http://x:1/',
      CONTRACT_IMAP_PORT: '11143',
      CONTRACT_SEED: '0',
      CONTRACT_AUTH_PROBE: '0',
    });
    expect(env.baseUrl).toBe('http://x:1');
    expect(env.mail.imapPort).toBe(11143);
    expect(env.seed).toBe(false);
    expect(env.authProbe).toBe(false);
    expect(() => readEnv({ CONTRACT_IMAP_PORT: 'abc' })).toThrow(/whole number/);
    expect(readEnv({ CONTRACT_TARGET: 'new' }).target).toBe('new');
    expect(() => readEnv({ CONTRACT_TARGET: 'old' })).toThrow(/legacy or new/);
  });
});

describe('readDiffEnv', () => {
  it('reads the old backend as usual and the new one from CONTRACT_NEW_*', () => {
    const env = readDiffEnv({
      CONTRACT_NEW_BASE_URL: 'http://localhost:13100/',
      CONTRACT_NEW_MAIL_HOST: '127.0.0.1',
      CONTRACT_NEW_SEED: '0',
      CONTRACT_DOMAINS: 'auth, admin',
      CONTRACT_SKIP: 'mail.setStar, rules.delete [sender rule]',
    });
    expect(env.legacy).toMatchObject({ baseUrl: 'http://localhost:13000', target: 'legacy', seed: true });
    expect(env.new).toMatchObject({ baseUrl: 'http://localhost:13100', target: 'new', seed: false });
    expect(env.new.mail.host).toBe('127.0.0.1');
    expect(env.legacy.mail.host).toBe('host.docker.internal');
    expect(env.new.domains).toEqual(['auth', 'admin']);
    expect(env.new.skip).toEqual(['mail.setStar', 'rules.delete [sender rule]']);
    expect(env.legacy.skip).toEqual(['mail.setStar', 'rules.delete [sender rule]']);
    expect(() => readDiffEnv({})).toThrow(/CONTRACT_NEW_BASE_URL/);
  });
});
