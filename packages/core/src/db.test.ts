import { describe, expect, it } from 'vitest';
import { createPool } from './db.ts';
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
