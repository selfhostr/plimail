import { describe, expect, it } from 'vitest';
import { ConfigError, encryptionKeyring, parseConfig } from './config.ts';

const base = {
  DB_PASSWORD: 'pw',
  SESSION_SECRET: 's'.repeat(32),
  ENCRYPTION_KEY: 'ab'.repeat(32),
};

describe('parseConfig', () => {
  it('applies defaults and builds the URL from the old compose names', () => {
    const c = parseConfig(base);
    expect(c.databaseUrl).toBe('postgres://mailflow:pw@postgres:5432/mailflow');
    expect(c.port).toBe(3000);
    expect(c.logLevel).toBe('info');
  });
  it('prefers DATABASE_URL and does not need DB_PASSWORD then', () => {
    const { DB_PASSWORD: _, ...rest } = base;
    expect(parseConfig({ ...rest, DATABASE_URL: 'postgres://u:p@h/d' }).databaseUrl).toBe(
      'postgres://u:p@h/d',
    );
  });
  it('url-encodes the password', () => {
    expect(parseConfig({ ...base, DB_PASSWORD: 'p@ss/w:rd' }).databaseUrl).toContain('p%40ss%2Fw%3Ard@');
  });
  it('reads DB_* and PORT', () => {
    const c = parseConfig({
      ...base,
      DB_HOST: 'h',
      DB_PORT: '6543',
      DB_USER: 'u',
      DB_NAME: 'n',
      PORT: '8080',
    });
    expect(c.databaseUrl).toBe('postgres://u:pw@h:6543/n');
    expect(c.port).toBe(8080);
  });
  it('sizes the pool and its statement timeout, 10 and 30 s by default', () => {
    expect(parseConfig(base)).toMatchObject({ dbPoolMax: 10, dbStatementTimeoutMs: 30_000 });
    expect(parseConfig({ ...base, PG_POOL_MAX: '40', PG_STATEMENT_TIMEOUT_MS: '0' })).toMatchObject({
      dbPoolMax: 40,
      dbStatementTimeoutMs: 0,
    });
    expect(() => parseConfig({ ...base, PG_POOL_MAX: '0' })).toThrow(/PG_POOL_MAX/);
    expect(() => parseConfig({ ...base, PG_STATEMENT_TIMEOUT_MS: '-1' })).toThrow(/PG_STATEMENT_TIMEOUT_MS/);
  });
  it('requires a password without DATABASE_URL', () => {
    const { DB_PASSWORD: _, ...rest } = base;
    expect(() => parseConfig(rest)).toThrow(/DB_PASSWORD/);
  });
  it('rejects a short SESSION_SECRET', () => {
    expect(() => parseConfig({ ...base, SESSION_SECRET: 'short' })).toThrow(/SESSION_SECRET/);
  });
  it.each(['ab'.repeat(31), 'ab'.repeat(33), 'zz'.repeat(32), ''])('rejects ENCRYPTION_KEY %j', (k) => {
    expect(() => parseConfig({ ...base, ENCRYPTION_KEY: k })).toThrow(/ENCRYPTION_KEY/);
  });
  it('rejects a bad LOG_LEVEL and PORT', () => {
    expect(() => parseConfig({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
    expect(() => parseConfig({ ...base, PORT: '0' })).toThrow(/PORT/);
  });
  it('reports every problem at once with a ConfigError and never echoes secrets', () => {
    try {
      parseConfig({ SESSION_SECRET: 'topsecret', ENCRYPTION_KEY: 'nothex' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const m = (e as Error).message;
      expect(m).toMatch(/SESSION_SECRET/);
      expect(m).toMatch(/ENCRYPTION_KEY/);
      expect(m).not.toContain('topsecret');
    }
  });
});

describe('ENCRYPTION_KEY_PREVIOUS', () => {
  it('is optional, and the keyring then holds the current key alone', () => {
    const c = parseConfig(base);
    expect(c.encryptionKeyPrevious).toBeUndefined();
    expect(encryptionKeyring(c)).toEqual({ current: 'ab'.repeat(32), previous: [] });
  });
  it('joins the keyring as a decrypt-only key, lowercased', () => {
    const c = parseConfig({ ...base, ENCRYPTION_KEY_PREVIOUS: 'CD'.repeat(32) });
    expect(encryptionKeyring(c)).toEqual({ current: 'ab'.repeat(32), previous: ['cd'.repeat(32)] });
  });
  it('is refused when malformed, without echoing it', () => {
    expect(() => parseConfig({ ...base, ENCRYPTION_KEY_PREVIOUS: 'secretish' })).toThrow(
      /ENCRYPTION_KEY_PREVIOUS: must be exactly 64 hexadecimal characters/,
    );
    try {
      parseConfig({ ...base, ENCRYPTION_KEY_PREVIOUS: 'secretish' });
    } catch (err) {
      expect((err as Error).message).not.toContain('secretish');
    }
  });
});
