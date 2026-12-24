import { describe, expect, it } from 'vitest';
import type { PushDeviceTarget } from './devices.ts';
import { fanOutToDevices } from './mobile.ts';
import { createRelayBudget, RELAY_SENDS_PER_MINUTE } from './relayBudget.ts';

const takeAll = (b: ReturnType<typeof createRelayBudget>, user: string, tries: number) => {
  let n = 0;
  for (let i = 0; i < tries; i++) if (b.take(user)) n++;
  return n;
};

describe('createRelayBudget', () => {
  it('leaves every other user their notifications while one sends without end', () => {
    const b = createRelayBudget();
    expect(takeAll(b, 'greedy', 5000)).toBe(RELAY_SENDS_PER_MINUTE / 4);
    for (let i = 0; i < 50; i++) expect(takeAll(b, `user-${i}`, 3)).toBe(3);
  });

  it('holds when several accounts do it together, and never passes the limit', () => {
    let t = 0;
    const b = createRelayBudget(540, () => t);
    let total = 0;
    for (let round = 0; round < 500; round++)
      for (const u of ['a', 'b', 'c', 'd', 'e']) total += b.take(u) ? 1 : 0;
    for (let i = 0; i < 30; i++) {
      expect(takeAll(b, `user-${i}`, 2)).toBe(2);
      total += 2;
    }
    expect(total).toBeLessThanOrEqual(540);
    t = 60_000;
    expect(takeAll(b, 'a', 5000)).toBe(135);
  });

  it('counts any minute, not the minutes of a clock', () => {
    let t = 0;
    const b = createRelayBudget(8, () => t);
    expect(takeAll(b, 'a', 9)).toBe(2);
    t = 59_999;
    expect(b.take('a')).toBe(false);
    t = 60_000;
    expect(b.take('a')).toBe(true);
    t = 1_000; // the clock was set back
    expect(b.take('a')).toBe(true);
  });
});

describe('fanOutToDevices with a budget', () => {
  it('drops only the sends over it, and says so once a minute', async () => {
    const target = (id: string): PushDeviceTarget => ({
      id,
      endpoint: `https://relay.test/push/${id}`,
      p256dh: 'k',
      auth: 'a',
      previews: false,
    });
    const sent: string[] = [];
    const warns: string[] = [];
    const removed: string[][] = [];
    let left = 3;
    const push = () =>
      fanOutToDevices(
        {
          devices: {
            any: async () => true,
            targets: async () => [target('1'), target('2')],
            removeIds: async (ids) => void removed.push(ids),
            touch: async () => {},
          },
          send: async (t) => void sent.push(t.endpoint),
          log: { warn: (_o: unknown, msg?: string) => void warns.push(msg ?? ''), error: () => {} } as never,
          budget: { take: () => left-- > 0 },
        },
        'budget-user',
        () => '{}',
      );
    expect(await push()).toBe(2);
    expect(await push()).toBe(1);
    expect(await push()).toBe(0);
    expect(sent).toHaveLength(3);
    expect(warns).toEqual(['push: native app sends of this user over their share, dropped']);
    expect(removed).toEqual([]);
  });
});
