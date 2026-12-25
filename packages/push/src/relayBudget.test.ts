import { describe, expect, it } from 'vitest';
import type { PushDeviceTarget } from './devices.ts';
import { fanOutToDevices } from './mobile.ts';
import { createRelayBudget, type RelayBudget, type RelayRefusal } from './relayBudget.ts';
import type { PushSendOptions } from './sender.ts';

type Urgency = PushSendOptions['urgency'];

/** How many of `tries` sends of this user go out. */
const takeAll = (b: RelayBudget, user: string, tries: number, urgency: Urgency = 'high') => {
  let n = 0;
  for (let i = 0; i < tries; i++) if (!b.take(user, urgency)) n++;
  return n;
};

/** A team in which every message goes to every install of everybody. */
const team = (b: RelayBudget, people: number, installs: number) => {
  let n = 0;
  for (let i = 0; i < people; i++) n += takeAll(b, `user-${i}`, installs);
  return n;
};

describe('createRelayBudget', () => {
  it('a team of 50 with two installs and a message every 4 s has all of it', () => {
    let t = 0;
    const b = createRelayBudget(() => t);
    let sent = 0;
    for (; t < 60_000; t += 4_000) sent += team(b, 50, 2);
    expect(sent).toBe(600);
    // With a relay that says its limit, the reserve of the urgent ones too.
    b.learn('600');
    expect(team(b, 50, 4)).toBe(100 + 60);
  });

  it('an instance of 200 people has all of it, and so do a few who talk a lot', () => {
    let t = 0;
    const many = createRelayBudget(() => t);
    let sent = 0;
    for (; t < 60_000; t += 20_000) sent += team(many, 200, 1);
    expect(sent).toBe(600);
    t = 0;
    const few = createRelayBudget(() => t);
    sent = 0;
    for (; t < 60_000; t += 2_000) sent += team(few, 5, 4);
    expect(sent).toBe(600);
  });

  it('one person who sends without end leaves the others what they need', () => {
    let t = 0;
    const b = createRelayBudget(() => t);
    expect(takeAll(b, 'greedy', 5000)).toBe(300);
    for (let round = 0; round < 3; round++) {
      expect(team(b, 50, 2)).toBe(100);
      expect(takeAll(b, 'greedy', 1000)).toBe(0);
    }
    expect(b.take('greedy', 'high')).toEqual({ reason: 'full', waitMs: 60_000 });
    // Every minute after that too.
    for (t = 60_000; t < 300_000; t += 20_000) {
      takeAll(b, 'greedy', 1000);
      expect(team(b, 50, 2)).toBe(100);
    }
  });

  it('a silent push gives way before a real one', () => {
    const b = createRelayBudget(() => 0);
    for (let i = 0; i < 45; i++) takeAll(b, `user-${i}`, 10, 'normal');
    expect(b.take('someone', 'low')).toEqual({ reason: 'silent' });
    expect(b.take('someone')).toBeNull();
    expect(b.take('someone', 'high')).toBeNull();
  });

  it('takes the limit the relay says, none at all when it has none, and its own when it says nothing', () => {
    const b = createRelayBudget(() => 0);
    b.learn('40');
    expect(team(b, 100, 1)).toBe(44);
    b.learn('0');
    expect(team(b, 1000, 2)).toBe(2000);
    b.learn('2500000'); // seven digits: a limit all the same
    expect(team(b, 1000, 2)).toBe(2000);
    for (const odd of [undefined, '-5', 'many', '1e9', ['40']]) {
      const fresh = createRelayBudget(() => 0);
      fresh.learn(odd);
      expect(team(fresh, 1000, 1)).toBe(600);
    }
  });

  it('counts any minute, not the minutes of a clock', () => {
    let t = 0;
    const b = createRelayBudget(() => t);
    team(b, 300, 1);
    t = 30_000;
    team(b, 300, 1);
    expect(b.take('late', 'high')).toEqual({ reason: 'full', waitMs: 30_000 });
    t = 59_999;
    expect(b.take('late', 'high')).toEqual({ reason: 'full', waitMs: 1 });
    t = 60_000;
    expect(team(b, 400, 1)).toBe(300);
    t = 1_000; // the clock was set back
    expect(b.take('late', 'high')).toBeNull();
  });
});

describe('fanOutToDevices with a budget', () => {
  const target = (id: string): PushDeviceTarget => ({
    id,
    endpoint: `https://relay.test/push/${id}`,
    p256dh: 'k',
    auth: 'a',
    previews: false,
  });
  function setup(answers: Array<RelayRefusal | null>) {
    const sent: string[] = [];
    const warns: string[] = [];
    const slept: number[] = [];
    const removed: string[][] = [];
    const push = (urgency?: Urgency, wanted?: () => Promise<boolean>) =>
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
          retry: { sleep: async (ms) => void slept.push(ms), random: () => 0 },
          budget: { take: () => answers.shift() ?? null, learn: () => {} },
        },
        `user-${Math.random()}`,
        () => '{}',
        { ...(urgency ? { send: { urgency } } : {}), ...(wanted ? { wanted } : {}) },
      );
    return { push, sent, warns, slept, removed };
  }
  const full = (waitMs: number): RelayRefusal => ({ reason: 'full', waitMs });

  it('waits once for the minute to pass, a few seconds at most, then drops', async () => {
    const s = setup([full(4_000), full(50_000), null, full(20_000)]);
    expect(await s.push('high')).toBe(1);
    expect(s.slept).toEqual([4_000, 30_000]);
    expect(s.sent).toHaveLength(1);
    expect(s.warns).toEqual(["push: native app sends dropped, the relay's limit is reached"]);
    expect(s.removed).toEqual([]);
  });

  it('does not wait for a silent push, nor for someone far ahead of the others', async () => {
    const silent = setup([full(1_000), { reason: 'silent' }]);
    expect(await silent.push('low')).toBe(0);
    const greedy = setup([{ reason: 'greedy' }, { reason: 'greedy' }]);
    expect(await greedy.push('high')).toBe(0);
    expect([...silent.slept, ...greedy.slept]).toEqual([]);
  });

  it('gives up after the wait, without a word, when the message was read meanwhile', async () => {
    const s = setup([full(4_000), null]);
    let asked = 0;
    const wanted = async () => {
      asked++;
      return false;
    };
    expect(await s.push('high', wanted)).toBe(1); // the install that did not wait
    expect(asked).toBe(1);
    expect(s.warns).toEqual([]);
    const failing = setup([full(4_000), null, null]);
    expect(await failing.push('high', async () => Promise.reject(new Error('db down')))).toBe(2);
  });
});
