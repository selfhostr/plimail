import { MAX_RULE_CONDITIONS, MAX_RULE_PATTERN_LENGTH } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { conditionProblem } from './validate.ts';

const never = () => false;
const subject = { field: 'subject', operator: 'contains', value: 'x' };

describe('conditionProblem limits', () => {
  it('accepts the maximum number of conditions and refuses one more', () => {
    expect(conditionProblem(Array(MAX_RULE_CONDITIONS).fill(subject), never)).toBeNull();
    expect(conditionProblem(Array(MAX_RULE_CONDITIONS + 1).fill(subject), never)).toBe(
      `A rule may have at most ${MAX_RULE_CONDITIONS} conditions`,
    );
  });

  it('refuses a regex pattern over the length limit before the engine guard runs', () => {
    const regex = (n: number) => [{ field: 'body', operator: 'regex', value: 'a'.repeat(n) }];
    expect(conditionProblem(regex(MAX_RULE_PATTERN_LENGTH), never)).toBeNull();
    expect(conditionProblem(regex(MAX_RULE_PATTERN_LENGTH + 1), never)).toBe(
      `A regex pattern may have at most ${MAX_RULE_PATTERN_LENGTH} characters`,
    );
  });
});
