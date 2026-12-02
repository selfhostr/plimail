import { describe, expect, it } from 'vitest';
import { DEFAULT_RATE_LIMITS, isExplainedError, judgeRates } from './checks.ts';

const HOUR = 3_600_000;

describe('judgeRates', () => {
  it('passes a clean run', () => {
    expect(judgeRates({ incompleteInbox: 0, disagree: 0 }, HOUR)).toEqual([]);
  });

  it('fails a single incomplete INBOX sync, the limit being zero', () => {
    const v = judgeRates({ incompleteInbox: 1, disagree: 0 }, HOUR);
    expect(v).toHaveLength(1);
    expect(v[0]).toContain('incomplete INBOX');
  });

  it('allows two disagree warnings an hour and fails the third', () => {
    expect(judgeRates({ incompleteInbox: 0, disagree: 2 }, HOUR)).toEqual([]);
    expect(judgeRates({ incompleteInbox: 0, disagree: 3 }, HOUR)[0]).toContain('disagree');
  });

  it('holds a run shorter than an hour to the absolute hourly count', () => {
    expect(judgeRates({ incompleteInbox: 0, disagree: 2 }, HOUR / 2)).toEqual([]);
    expect(judgeRates({ incompleteInbox: 0, disagree: 3 }, HOUR / 2)).toHaveLength(1);
  });

  it('scales a run longer than an hour down to a rate', () => {
    expect(judgeRates({ incompleteInbox: 0, disagree: 4 }, 2 * HOUR)).toEqual([]);
    expect(judgeRates({ incompleteInbox: 0, disagree: 5 }, 2 * HOUR)).toHaveLength(1);
  });

  it('reports both limits at once and honours custom limits', () => {
    expect(judgeRates({ incompleteInbox: 5, disagree: 9 }, HOUR)).toHaveLength(2);
    expect(
      judgeRates({ incompleteInbox: 1, disagree: 9 }, HOUR, {
        ...DEFAULT_RATE_LIMITS,
        incompletePerHour: 1,
        disagreePerHour: 10,
      }),
    ).toEqual([]);
  });
});

describe('isExplainedError', () => {
  it('explains an error inside the fault or its grace, not after', () => {
    expect(isExplainedError(100, 200)).toBe(true);
    expect(isExplainedError(100, Number.POSITIVE_INFINITY)).toBe(true);
    expect(isExplainedError(200, 200)).toBe(false);
    expect(isExplainedError(300, 0)).toBe(false);
  });
});
