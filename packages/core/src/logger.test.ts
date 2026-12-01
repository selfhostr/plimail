import { describe, expect, it } from 'vitest';
import { createLogger } from './logger.ts';

describe('createLogger', () => {
  it('writes JSON lines honouring the level', () => {
    const lines: string[] = [];
    const log = createLogger({ logLevel: 'warn' }, { write: (s) => void lines.push(s) });
    log.info('hidden');
    log.error({ accountId: 'a1' }, 'boom');
    expect(lines).toHaveLength(1);
    const o = JSON.parse(lines[0] as string);
    expect(o).toMatchObject({ level: 'error', msg: 'boom', accountId: 'a1' });
  });
});
