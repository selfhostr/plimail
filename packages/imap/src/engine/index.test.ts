import type { Database } from '@plimail/core';
import { describe, expect, it, vi } from 'vitest';
import type { ConnectionManagerOptions } from '../conn/manager.ts';
import { bodyIndexOption, createMailEngine } from './index.ts';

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

const stalenessIntervals: Array<number | undefined> = [];
vi.mock('./staleness.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./staleness.ts')>();
  class Recorded extends real.StalenessWatch {
    constructor(deps: ConstructorParameters<typeof real.StalenessWatch>[0]) {
      super(deps);
      stalenessIntervals.push(deps.intervalMs);
    }
  }
  return { ...real, StalenessWatch: Recorded };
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

describe('IMAP_SYNC_INTERVAL_FLOOR_SECONDS', () => {
  it('spaces the staleness probe, a fresh login each time, at least as far as the floor', async () => {
    const intervals = async (env: Record<string, string>) => {
      stalenessIntervals.length = 0;
      const engine = createMailEngine({
        db: {} as Database,
        config: { encryptionKey: '0'.repeat(64) },
        log: silent,
        policy: {},
        env,
      });
      await engine.shutdown();
      return [...stalenessIntervals];
    };
    expect(await intervals({ IMAP_SYNC_INTERVAL_FLOOR_SECONDS: '300' })).toEqual([300_000]);
    // no floor, or one below the probe's own 180 s: the probe keeps its pace
    expect(await intervals({})).toEqual([180_000]);
    expect(await intervals({ IMAP_SYNC_INTERVAL_FLOOR_SECONDS: '60' })).toEqual([180_000]);
  });
});

describe('bodyIndexOption', () => {
  it('is on by default with the default pace and size cap', () => {
    expect(bodyIndexOption({})).toEqual({
      bodyIndex: { paceMs: 2000, maxBytes: 2 * 1024 * 1024, pollBodies: 10, pollMs: 15_000 },
    });
  });

  it('is off for 0, false, no or off', () => {
    for (const v of ['0', 'false', 'No', ' off '])
      expect(bodyIndexOption({ PLIMAIL_BODY_INDEX: v })).toEqual({});
  });

  it('reads the pace and the cap, keeps a floor, and ignores a value that is not a whole number', () => {
    expect(
      bodyIndexOption({ PLIMAIL_BODY_INDEX_PACE_MS: '500', PLIMAIL_BODY_INDEX_MAX_BYTES: '1048576' }),
    ).toMatchObject({ bodyIndex: { paceMs: 500, maxBytes: 1048576 } });
    expect(
      bodyIndexOption({ PLIMAIL_BODY_INDEX_PACE_MS: '5', PLIMAIL_BODY_INDEX_MAX_BYTES: '10' }),
    ).toMatchObject({
      bodyIndex: { paceMs: 200, maxBytes: 65536 },
    });
    expect(
      bodyIndexOption({ PLIMAIL_BODY_INDEX_PACE_MS: 'fast', PLIMAIL_BODY_INDEX_MAX_BYTES: '1.5' }),
    ).toMatchObject({ bodyIndex: { paceMs: 2000, maxBytes: 2 * 1024 * 1024 } });
  });

  it('reads the per-poll budget of poll-only accounts, kept inside the poll', () => {
    expect(bodyIndexOption({}).bodyIndex).toMatchObject({ pollBodies: 10, pollMs: 15_000 });
    expect(
      bodyIndexOption({ PLIMAIL_BODY_INDEX_POLL_BODIES: '0', PLIMAIL_BODY_INDEX_POLL_MS: '90000' }).bodyIndex,
    ).toMatchObject({ pollBodies: 0, pollMs: 30_000 });
    expect(
      bodyIndexOption({ PLIMAIL_BODY_INDEX_POLL_BODIES: '500', PLIMAIL_BODY_INDEX_POLL_MS: '10' }).bodyIndex,
    ).toMatchObject({ pollBodies: 100, pollMs: 1000 });
  });
});
