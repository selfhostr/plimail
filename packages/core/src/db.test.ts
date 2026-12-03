import { describe, expect, it } from 'vitest';
import { CONNECT_TIMEOUT_MS, createPool, poolOptions } from './db.ts';
import { createLogger } from './logger.ts';

describe('createPool', () => {
  it('logs pool errors instead of letting them crash the process', async () => {
    const lines: string[] = [];
    const log = createLogger({ logLevel: 'info' }, { write: (s) => void lines.push(s) });
    const pool = createPool({ databaseUrl: 'postgres://u:p@127.0.0.1:1/d' }, log);
    expect(pool.listenerCount('error')).toBeGreaterThan(0);
    expect(() => pool.emit('error', new Error('idle client died'), {} as never)).not.toThrow();
    expect(lines.join('')).toContain('idle client died');
    await pool.end();
  });
});

describe('poolOptions', () => {
  it('bounds the wait for a connection and sets the statement timeout from the config', () => {
    expect(
      poolOptions({ databaseUrl: 'postgres://h/d', dbPoolMax: 25, dbStatementTimeoutMs: 30_000 }),
    ).toEqual({
      connectionString: 'postgres://h/d',
      max: 25,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      statement_timeout: 30_000,
    });
  });

  it('keeps 10 connections and no statement timeout when the config says nothing or 0', () => {
    expect(poolOptions({ databaseUrl: 'postgres://h/d' })).toEqual({
      connectionString: 'postgres://h/d',
      max: 10,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    });
    expect(poolOptions({ databaseUrl: 'postgres://h/d', dbStatementTimeoutMs: 0 })).not.toHaveProperty(
      'statement_timeout',
    );
  });
});
