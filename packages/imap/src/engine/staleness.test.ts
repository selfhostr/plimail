import type { ImapFlow } from 'imapflow';
import { describe, expect, it, vi } from 'vitest';
import type { ConnHealth } from '../conn/types.ts';
import { StalenessWatch } from './staleness.ts';

/** An account whose server holds uid 11 in INBOX while the cache stops at 10: one missed message. */
function setup(lastSyncAt: string | null) {
  const connection = {};
  const client = {
    getMailboxLock: async () => ({ release: () => {} }),
    search: async () => [11],
    async *fetch() {
      yield { uid: 11 };
    },
  } as unknown as ImapFlow;
  const logins = vi.fn();
  const recycleStale = vi.fn(() => true);
  const watch = new StalenessWatch({
    conn: {
      health: () => ({ mode: 'persistent', connected: true, lastSyncAt }) as ConnHealth,
      probeState: () => ({ connection, syncRunningMs: null }),
      recycleStale,
    },
    reader: { maxUid: async () => 10, cachedUids: async () => new Set() },
    log: { warn: () => {} },
    fresh: async (_id, fn) => {
      logins();
      return fn(client);
    },
    pooled: async (_id, fn) => fn(client),
    accounts: () => ['a1'],
    profile: () => undefined,
  });
  return { watch, logins, recycleStale };
}

describe('StalenessWatch', () => {
  it('leaves an account alone until its first sync succeeded: the cache is behind by design until then', async () => {
    const t = setup(null);
    await t.watch.checkAll();
    expect(t.logins).not.toHaveBeenCalled();
    expect(t.recycleStale).not.toHaveBeenCalled();
    expect(t.watch.health('a1').lastProbeAt).toBeNull();
  });

  it('recycles the connection once the account synced and mail is still missing', async () => {
    const t = setup(new Date(0).toISOString());
    await t.watch.checkAll();
    expect(t.logins).toHaveBeenCalledOnce();
    expect(t.recycleStale).toHaveBeenCalledOnce();
    expect(t.watch.health('a1')).toMatchObject({ lastMissed: 1, recycled: 1 });
  });
});
