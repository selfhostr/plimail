import { describe, expect, it } from 'vitest';
import type { TokenProvider } from './oauth.ts';
import { KEEP_REFRESH_MS, REUSE_REFRESH_MS, TokenGate } from './tokenGate.ts';

type Call = { accountId: string; forceRefresh: boolean };

/** A fake token server: each forced refresh mints `t1`, `t2`, ...; calls stay pending until released. */
function fakeProvider(opts: { failRefresh?: string } = {}) {
  const calls: Call[] = [];
  const pending: Array<() => void> = [];
  let current = 't0';
  let minted = 0;
  const provider: TokenProvider = {
    getAccessToken(accountId, { forceRefresh }) {
      calls.push({ accountId, forceRefresh });
      return new Promise<string>((resolve, reject) => {
        pending.push(() => {
          if (!forceRefresh) return resolve(current);
          if (opts.failRefresh) return reject(new Error(opts.failRefresh));
          minted++;
          current = `t${minted}`;
          resolve(current);
        });
      });
    },
  };
  const flush = async () => {
    for (let i = 0; i < 10; i++) {
      for (const release of pending.splice(0)) release();
      await new Promise((r) => setImmediate(r));
    }
  };
  return { provider, calls, flush };
}

const forced = (calls: Call[]) => calls.filter((c) => c.forceRefresh).length;

describe('TokenGate', () => {
  it('concurrent plain requests of one account make one provider call', async () => {
    const { provider, calls, flush } = fakeProvider();
    const gate = new TokenGate(provider);
    const all = Promise.all([gate.get('a'), gate.get('a'), gate.get('a')]);
    await flush();
    expect(await all).toEqual(['t0', 't0', 't0']);
    expect(calls).toHaveLength(1);
  });

  it('accounts do not share requests', async () => {
    const { provider, calls, flush } = fakeProvider();
    const gate = new TokenGate(provider);
    const all = Promise.all([gate.get('a'), gate.get('b')]);
    await flush();
    await all;
    expect(calls.map((c) => c.accountId)).toEqual(['a', 'b']);
  });

  it('sessions rejected with the same token share one refresh', async () => {
    const { provider, calls, flush } = fakeProvider();
    const gate = new TokenGate(provider);
    const all = Promise.all([gate.refresh('a', 't0'), gate.refresh('a', 't0'), gate.refresh('a', 't0')]);
    await flush();
    expect(await all).toEqual(['t1', 't1', 't1']);
    expect(forced(calls)).toBe(1);
  });

  it('a rejection arriving just after a refresh takes its token instead of refreshing again', async () => {
    const { provider, calls, flush } = fakeProvider();
    const gate = new TokenGate(provider);
    const first = gate.refresh('a', 't0');
    await flush();
    expect(await first).toBe('t1');
    const late = gate.refresh('a', 't0');
    await flush();
    expect(await late).toBe('t1');
    expect(forced(calls)).toBe(1);
  });

  it('the refreshed token itself rejected is refreshed again, not handed back', async () => {
    const { provider, calls, flush } = fakeProvider();
    const gate = new TokenGate(provider);
    const first = gate.refresh('a', 't0');
    await flush();
    await first;
    const again = gate.refresh('a', 't1');
    await flush();
    expect(await again).toBe('t2');
    expect(forced(calls)).toBe(2);
  });

  it('an old refresh is not reused', async () => {
    const { provider, calls, flush } = fakeProvider();
    let now = 1_000_000;
    const gate = new TokenGate(provider, () => now);
    const first = gate.refresh('a', 't0');
    await flush();
    await first;
    now += REUSE_REFRESH_MS;
    const late = gate.refresh('a', 't0');
    await flush();
    expect(await late).toBe('t2');
    expect(forced(calls)).toBe(2);
  });

  it('a refresh waits for a plain request in flight, then refreshes', async () => {
    const { provider, calls, flush } = fakeProvider();
    const gate = new TokenGate(provider);
    const plain = gate.get('a');
    const refreshed = gate.refresh('a', 't0');
    await flush();
    expect(await plain).toBe('t0');
    expect(await refreshed).toBe('t1');
    expect(calls).toEqual([
      { accountId: 'a', forceRefresh: false },
      { accountId: 'a', forceRefresh: true },
    ]);
  });

  it('a failed refresh is shared by its waiters and not remembered', async () => {
    const { provider, calls, flush } = fakeProvider({ failRefresh: 'invalid_grant' });
    const gate = new TokenGate(provider);
    const all = Promise.allSettled([gate.refresh('a', 't0'), gate.refresh('a', 't0')]);
    await flush();
    const results = await all;
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(forced(calls)).toBe(1);
    const next = gate.refresh('a', 't0').catch((e: Error) => e.message);
    await flush();
    expect(await next).toBe('invalid_grant');
    expect(forced(calls)).toBe(2);
  });

  it('drops refreshes older than KEEP_REFRESH_MS as new ones arrive', async () => {
    const { provider, flush } = fakeProvider();
    let now = 1_000_000;
    const gate = new TokenGate(provider, () => now);
    for (const id of ['a', 'b', 'c']) {
      const p = gate.refresh(id, 't0');
      await flush();
      await p;
    }
    expect(gate.refreshesHeld).toBe(3);
    expect(gate.refreshedWithin('a', KEEP_REFRESH_MS)).toBe(true);
    now += KEEP_REFRESH_MS;
    const p = gate.refresh('d', 't0');
    await flush();
    await p;
    expect(gate.refreshesHeld).toBe(1);
    expect(gate.refreshedWithin('a', 15 * 60_000)).toBe(false);
    expect(gate.refreshedWithin('d', 15 * 60_000)).toBe(true);
  });
});
