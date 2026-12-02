import { describe, expect, it } from 'vitest';
import {
  diffAccount,
  type FolderState,
  faultCutoff,
  faultLoop,
  parseFlags,
  percentile,
  persistentDiff,
  slope,
  stripPsqlMeta,
  tallyHealth,
} from './checks.ts';

const f = (uids: number[], seen: number[] = [], flagged: number[] = []): FolderState => ({
  uids,
  seen,
  flagged,
});

describe('diffAccount', () => {
  it('is empty when the database matches the server', () => {
    const s = new Map([['INBOX', f([1, 2, 3], [1], [2])]]);
    expect(diffAccount(s, new Map([['INBOX', f([3, 2, 1], [1], [2])]]))).toEqual([]);
  });

  it('lists missing, extra, seen and flagged differences per folder', () => {
    const server = new Map([
      ['INBOX', f([1, 2, 3], [1, 2], [])],
      ['Archive', f([7])],
    ]);
    const db = new Map([
      ['INBOX', f([2, 3, 4], [3], [2])],
      ['Old', f([9])],
    ]);
    expect(diffAccount(server, db)).toEqual([
      { folder: 'Archive', missingInDb: [7], extraInDb: [], seenDiff: [], flaggedDiff: [] },
      { folder: 'INBOX', missingInDb: [1], extraInDb: [4], seenDiff: [2, 3], flaggedDiff: [2] },
      { folder: 'Old', missingInDb: [], extraInDb: [9], seenDiff: [], flaggedDiff: [] },
    ]);
  });
});

describe('persistentDiff', () => {
  it('keeps only what is still wrong the second time', () => {
    const a = [{ folder: 'INBOX', missingInDb: [5, 6], extraInDb: [1], seenDiff: [], flaggedDiff: [] }];
    const b = [{ folder: 'INBOX', missingInDb: [6, 7], extraInDb: [], seenDiff: [3], flaggedDiff: [] }];
    expect(persistentDiff(a, b)).toEqual([
      { folder: 'INBOX', missingInDb: [6], extraInDb: [], seenDiff: [], flaggedDiff: [] },
    ]);
    expect(persistentDiff(a, [])).toEqual([]);
  });
});

describe('slope and percentile', () => {
  it('fits a line', () => {
    expect(
      slope([
        [0, 1],
        [1, 3],
        [2, 5],
      ]),
    ).toBeCloseTo(2);
    expect(slope([[1, 1]])).toBeNull();
    expect(
      slope([
        [1, 1],
        [1, 2],
      ]),
    ).toBeNull();
  });

  it('takes the nearest rank', () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
    expect(percentile([], 50)).toBeNull();
  });
});

describe('tallyHealth', () => {
  it('counts idling samples and problems, skipping accounts under a fault', () => {
    const t = new Map();
    const acc = (id: string, idling: boolean, problem?: string) => ({
      accountId: id,
      connected: true,
      idling,
      mode: 'idle' as const,
      lastError: null,
      ...(problem ? { problem } : {}),
    });
    tallyHealth(t, [acc('a', true), acc('b', false, 'IDLE is not running')]);
    tallyHealth(t, [acc('a', false, 'not connected'), acc('b', false)], new Set(['a']));
    expect(t.get('a')).toMatchObject({ samples: 1, idling: 1 });
    expect(t.get('b')).toMatchObject({ samples: 2, idling: 0 });
    expect(t.get('b').problems.get('IDLE is not running')).toBe(1);
  });
});

describe('flags and schema', () => {
  it('parses --name=value and bare flags', () => {
    const m = parseFlags(['--minutes=5', '--no-faults', 'x']);
    expect(m.get('minutes')).toBe('5');
    expect(m.get('no-faults')).toBe('true');
    expect(m.size).toBe(2);
  });

  it('drops psql meta-commands of a pg_dump', () => {
    expect(stripPsqlMeta('\\restrict abc\nCREATE TABLE t ();\n\\unrestrict abc')).toBe('CREATE TABLE t ();');
  });
});

describe('faultLoop', () => {
  const MIN = 60_000;
  const run = async (minutes: number, everyMin: number, firstMin: number) => {
    let t = 0;
    const calls: number[] = [];
    const env = {
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
      stopping: () => false,
      started: 0,
      deadline: minutes * MIN,
      firstAfterMs: firstMin * MIN,
      everyMs: everyMin * MIN,
    };
    await faultLoop(env, async () => {
      calls.push(t / MIN);
      t += 2 * MIN;
    });
    return { calls, end: t };
  };

  it('terminates when the next fault falls after the end of the run', async () => {
    // Faults at 12, 74, ..., 446; the next would be 508, after the 480 min run.
    const { calls, end } = await run(480, 60, 12);
    expect(calls.at(-1)).toBe(446);
    expect(end).toBeLessThanOrEqual(480 * MIN);
  });

  it('starts no fault after the cutoff', async () => {
    const { calls } = await run(480, 60, 12);
    expect(Math.max(...calls) * MIN).toBeLessThan(faultCutoff(0, 480 * MIN));
  });

  it('terminates when no fault fits at all', async () => {
    const { calls, end } = await run(10, 60, 12);
    expect(calls).toEqual([]);
    expect(end).toBeLessThanOrEqual(10 * MIN);
  });

  it('stops on request', async () => {
    let t = 0;
    let stop = false;
    await faultLoop(
      {
        now: () => t,
        sleep: async (ms) => {
          t += ms;
          if (t > 5 * MIN) stop = true;
        },
        stopping: () => stop,
        started: 0,
        deadline: 480 * MIN,
        firstAfterMs: 60 * MIN,
        everyMs: 60 * MIN,
      },
      async () => {
        throw new Error('should not run');
      },
    );
    expect(t).toBeLessThan(7 * MIN);
  });
});
