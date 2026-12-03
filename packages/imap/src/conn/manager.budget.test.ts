import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFactory } from './fakeImap.ts';
import { ConnectionManager } from './manager.ts';
import type { ImapCredentials } from './types.ts';

// The scale soak (lab/soak, --profile=scale) found 41 persistent connections for a budget of 40: a start()
// that awaited its own first sync applied its plan to the other accounts afterwards, from a stale view.
describe('IMAP_MAX_PERSISTENT_PER_HOST under concurrent starts', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('50 accounts started at once, three with a first sync of minutes: exactly 40 persistent, the oldest', async () => {
    const ids = Array.from({ length: 50 }, (_, i) => `a${String(i).padStart(2, '0')}`);
    const creds = (i: number): ImapCredentials => ({
      host: 'imap.example.org',
      port: 993,
      secure: true,
      user: 'u',
      pass: 'p',
      createdAt: new Date(i * 1000),
    });
    const f = fakeFactory([]);
    const m = new ConnectionManager({
      // the account row is read from Postgres: each answer takes its own time
      credentials: async (id) => {
        const i = ids.indexOf(id);
        await new Promise((r) => setTimeout(r, (i * 7919) % 50));
        return creds(i);
      },
      createClient: f.factory,
      lookup: async () => [{ address: '203.0.113.10', family: 4 }],
      // the first three fill a big INBOX: their first tick runs to the wall clock
      tick: async ({ accountId }) => {
        await new Promise((r) => setTimeout(r, ids.indexOf(accountId) < 3 ? 400_000 : 2_000));
      },
      maxPersistentPerHost: 40,
    });
    const starts = Promise.all(ids.map((id) => m.start(id)));
    await vi.advanceTimersByTimeAsync(900_000);
    await starts;
    const modes = ids.map((id) => m.health(id).mode);
    expect(modes.slice(0, 40).every((x) => x === 'persistent')).toBe(true);
    expect(modes.slice(40).every((x) => x === 'poll-only')).toBe(true);
    const idleSessions = f.created.filter((c) => c.options.disableAutoIdle === false && !c.closed);
    expect(idleSessions.length).toBeLessThanOrEqual(40);
    await m.shutdown();
  });
});
