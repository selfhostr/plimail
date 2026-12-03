import type { Database } from '@plimail/core';
import { describe, expect, it, vi } from 'vitest';
import type { ConnectionManagerOptions } from '../conn/manager.ts';
import { createMailEngine } from './index.ts';

const managerOptions: ConnectionManagerOptions[] = [];
vi.mock('../conn/manager.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../conn/manager.ts')>();
  class Recorded extends real.ConnectionManager {
    constructor(opts: ConnectionManagerOptions) {
      super(opts);
      managerOptions.push(opts);
    }
  }
  return { ...real, ConnectionManager: Recorded };
});

const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;

/** True when an engine made with this IMAP_READ_ONLY refuses a write before it reaches anything. */
async function refusesWrites(value: string | undefined): Promise<boolean> {
  const engine = createMailEngine({
    db: {} as Database,
    config: { encryptionKey: '0'.repeat(64) },
    log: silent,
    policy: {},
    env: value === undefined ? {} : { IMAP_READ_ONLY: value },
  });
  try {
    await engine.setFlags([], ['\\Seen'], 'add');
    return false;
  } catch (err) {
    return (err as Error).name === 'ReadOnlyError';
  } finally {
    await engine.shutdown();
  }
}

describe('IMAP_READ_ONLY', () => {
  it('fails closed: any value but empty, 0 or false keeps the engine read-only', async () => {
    for (const v of ['1', 'true', 'TRUE', 'yes', 'on', ' 1 ', 'enabled'])
      expect(await refusesWrites(v)).toBe(true);
    for (const v of [undefined, '', '0', 'false', 'FALSE', ' false '])
      expect(await refusesWrites(v)).toBe(false);
  });

  it('reaches the connection manager, so the IDLE session EXAMINEs INBOX', async () => {
    for (const [value, expected] of [
      ['1', true],
      [undefined, false],
    ] as const) {
      managerOptions.length = 0;
      const engine = createMailEngine({
        db: {} as Database,
        config: { encryptionKey: '0'.repeat(64) },
        log: silent,
        policy: {},
        env: value === undefined ? {} : { IMAP_READ_ONLY: value },
      });
      await engine.shutdown();
      expect(managerOptions.map((o) => o.readOnly)).toEqual([expected]);
    }
  });
});
