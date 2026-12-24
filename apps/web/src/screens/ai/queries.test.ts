import { expect, it } from 'vitest';
import { countdown } from './queries.ts';
import { retryAfterOf } from './run.ts';

it('counts down in minutes, then in hours', () => {
  expect(countdown(9)).toBe('0:09');
  expect(countdown(90)).toBe('1:30');
  expect(countdown(3_690)).toBe('1:01:30');
  expect(countdown(86_400)).toBe('24:00:00');
});

it('waits for as long as the daily limit says, in the field of its own', () => {
  expect(retryAfterOf({ retryAfter: null, resetAfter: 50_000 })).toBe(50_000);
  expect(retryAfterOf({ retryAfter: 90 })).toBe(90);
  expect(retryAfterOf({ retryAfter: null })).toBeNull();
});
