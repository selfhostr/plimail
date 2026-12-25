import { describe, expect, it } from 'vitest';
import { completeClock, parseClock, stepClock } from './clock.ts';

describe('a time as typed', () => {
  it('reads the ways people write it, on both clocks', () => {
    for (const [typed, read] of [
      ['14:30', '14:30'],
      ['9', '09:00'],
      ['9h', '09:00'],
      ['9h30', '09:30'],
      ['930', '09:30'],
      ['2:30 pm', '14:30'],
      ['12 AM', '00:00'],
      ['12:15 p.m.', '12:15'],
    ])
      expect(parseClock(typed as string)).toBe(read);
  });
  it('refuses what is no time of a day', () => {
    for (const bad of ['', '24:00', '12:60', '13 pm', 'midi']) expect(parseClock(bad)).toBeNull();
  });
  it('is only taken while typing once it cannot grow', () => {
    expect(completeClock('13')).toBeNull();
    expect(completeClock('13:0')).toBeNull();
    expect(completeClock('13:00')).toBe('13:00');
  });
  it('steps through the day and around midnight', () => {
    expect(stepClock('09:00', 15)).toBe('09:15');
    expect(stepClock('00:00', -15)).toBe('23:45');
    expect(stepClock('23:45', 15)).toBe('00:00');
  });
});
