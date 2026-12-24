import { expect, it } from 'vitest';
import { countdown } from './queries.ts';

it('counts down in minutes, then in hours', () => {
  expect(countdown(9)).toBe('0:09');
  expect(countdown(90)).toBe('1:30');
  expect(countdown(3_690)).toBe('1:01:30');
  expect(countdown(86_400)).toBe('24:00:00');
});
